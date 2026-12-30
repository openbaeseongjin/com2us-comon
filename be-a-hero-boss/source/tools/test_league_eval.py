"""Deterministic counterexamples for the promotion criteria. No training needed."""

import json
import tempfile
import unittest
from pathlib import Path

from league_eval import evaluate, validate_verdict
from policy_training.evaluation import EvaluationSchedule, PairedRotation, PromotionGate


class EvaluationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name)
        self.new, self.old, self.frozen = [self.out / f"{i}.json" for i in range(3)]
        for path in (self.new, self.old, self.frozen):
            path.write_text(path.stem)
        self.calls = []
        self.panels = [[None] * 3, [self.frozen, None, self.frozen]]

    def game(self, request):
        self.calls.append(request)
        table = request["models"]
        new = str(self.new) in table
        seat = table.index(str(self.new if new else self.old))
        game = {
            "initialHash": request["matchId"],
            "winner": seat if new else (seat + 1) % 4,
            "ticks": request["ticks"],
            "metrics": [
                dict(illegal=0, kills=0, pickups=0, weaponForges=0,
                     bossDamage=0, falls=0, enteredField=False, enteredCastle=True)
                for _ in range(4)
            ],
            "episodes": [],
        }
        if self.modify:
            self.modify(game, request, new, seat)
        return game

    def gate(self, modify=None, seeds=range(8), **kwargs):
        self.modify = modify
        return evaluate(
            self.game, self.new, self.old, self.panels, seeds, 5200, self.out, **kwargs
        )

    def test_paired_identity_and_rotation(self):
        report = self.gate()
        json.dumps(report, allow_nan=False)
        self.assertTrue(report["passed"])
        self.assertEqual(report["candidate"]["wins"], 64)
        self.assertEqual(report["bySeat"], [16] * 4)
        self.assertEqual(report["byOpponent"], [32] * 2)
        self.assertEqual(report["pValue"], 1 / 256)
        self.assertEqual(len({r["output"] for r in self.calls}), 128)
        for a, b in zip(self.calls[::2], self.calls[1::2]):
            self.assertEqual(a["learn"], [])
            self.assertEqual(b["learn"], [])
            self.assertEqual((a["seed"], a["matchId"]), (b["seed"], b["matchId"]))
            self.assertEqual(
                [(x, y) for x, y in zip(a["models"], b["models"]) if x != y],
                [(str(self.old), str(self.new))],
            )

    def test_schedule_never_runs_out_of_power_for_perfect_gain(self):
        last = 2**31 - 1
        for look in range(1, 501):
            seeds, alpha = EvaluationSchedule.seeds(look, 12)
            self.assertEqual(seeds[0], last + 1)
            self.assertLessEqual(2 ** -(len(seeds) - 4), alpha)
            last = seeds[-1]
        self.assertEqual(EvaluationSchedule.seeds(14, 1)[0], [2**31 + 13])
        for args in ((0, 12), (1, 0), (2**31, 12)):
            with self.assertRaises(ValueError):
                EvaluationSchedule.seeds(*args)

    def test_variable_seats_and_no_early_promotion(self):
        for opponents in (1, 2, 5):
            panel = list(range(opponents))
            plan = PairedRotation(range(8), [panel])
            gate = PromotionGate(plan, 0.05)
            for _, _, seat, row in plan.pairs():
                self.assertFalse(gate.verdict()["passed"])
                self.assertFalse(gate.futile())
                self.assertEqual(plan.lineup("new", row, seat)[seat], "new")
                gate.record(1)
            self.assertTrue(gate.verdict()["passed"])
            self.assertEqual(gate.verdict()["bySeat"], [8] * (opponents + 1))
        self.assertEqual(PromotionGate.sign_test(iter([1, -1, 0])), (1, 1, 0.75))

    def test_futility_preserves_every_possible_promotion(self):
        def ties_before(seed):
            def modify(game, r, new, seat):
                if r["seed"] < seed:
                    game["winner"] = (seat + 1) % 4
            return modify

        # Five positive clusters out of five informative seeds can still pass.
        possible = self.gate(ties_before(3), early_reject=True)
        self.assertTrue(possible["passed"])
        self.assertFalse(possible["stoppedEarly"])
        # Four remaining seeds cannot reach p <= .05, even with perfect wins.
        impossible = self.gate(ties_before(4), early_reject=True)
        self.assertFalse(impossible["passed"])
        self.assertIn("unreachable", impossible["reasons"])
        self.assertEqual(impossible["pairs"], 32)
        self.assertEqual(impossible["plannedPairs"], 64)
        self.assertFalse(self.gate(ties_before(4))["passed"])

    def test_timeout_rejection_replays_only_complete_pairs(self):
        def save(request):
            path = Path(request["output"])
            game = self.game(request)
            game["winner"] = None
            path.with_suffix(".request.json").write_text(json.dumps(request))
            path.write_text(json.dumps(game))
            return game

        self.modify = None
        args = (self.new, self.old, self.panels, range(8), 5200)
        report = evaluate(save, *args, self.out, early_reject=True)
        self.assertEqual(report["pairs"], 1)
        self.assertEqual(report["bySeed"], [])
        self.assertIn("timeout", report["reasons"])
        self.assertTrue(report["stoppedEarly"])
        self.assertFalse(report["passed"])
        self.assertEqual(len(self.calls), 2)
        validate_verdict(report, *args, 0.05, self.out, early_reject=True)
        with self.assertRaises(ValueError):
            validate_verdict(dict(report, passed=True), *args, 0.05, self.out)
        with self.assertRaises(ValueError):
            validate_verdict(report, *args, 0.05, self.out, early_reject=False)

    def test_validate_saved_evidence_after_relocation(self):
        old_root = self.out / "original"
        for i in (0, 1):
            folder = old_root / f"g{i:06}"
            folder.mkdir(parents=True)
            (folder / "model.json").write_text(str(i))
        self.old = old_root / "g000000/model.json"
        self.new = old_root / "g000001/model.json"
        pairs = self.new.parent / "pairs"
        panels = [[None] * 3]
        self.modify = None

        def save(request):
            path = Path(request["output"])
            game = self.game(request)
            path.with_suffix(".request.json").write_text(json.dumps(request))
            path.write_text(json.dumps(game))
            return game

        report = evaluate(save, self.new, self.old, panels, [1], 80, pairs)
        report["reasons"].append("shortDiagnostic")
        report["previousChampion"] = 0
        root = old_root.rename(self.out / "relocated")
        pairs = root / "g000001/pairs"
        args = (root / "g000001/model.json", root / "g000000/model.json",
                panels, [1], 80, 0.05, pairs)
        validate_verdict(report, *args)
        with self.assertRaises(ValueError):
            validate_verdict(dict(report, passed=True), *args)
        with self.assertRaises(ValueError):
            validate_verdict(dict(report, previousChampion=2), *args)
        game = pairs / "1-0-0-candidate.json"
        request = game.with_suffix(".request.json")
        original = request.read_bytes()
        request.write_text(json.dumps(dict(json.loads(original), seed=99)))
        with self.assertRaisesRegex(ValueError, "Wrong paired request"):
            validate_verdict(report, *args)
        request.write_bytes(original)
        # Changing the other seats' stats doesn't affect wins, but is still detected.
        data = json.loads(game.read_bytes())
        data["metrics"][2]["kills"] = 1234
        game.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, "Evaluation differs"):
            validate_verdict(report, *args)
        game.unlink()
        with self.assertRaisesRegex(ValueError, "Missing"):
            validate_verdict(report, *args)
        self.assertFalse(game.exists())

    def test_no_pseudoreplication_or_adaptive_threshold(self):
        self.assertIn("tooFewSeeds", self.gate(seeds=range(7))["reasons"])
        self.assertFalse(self.gate(alpha=0.001)["passed"])
        with self.assertRaises(ValueError):
            self.gate(seeds=[1, 1])

        def mostly_tied(game, r, new, seat):
            if new and r["seed"] >= 3:
                game["winner"] = (seat + 1) % 4

        result = self.gate(mostly_tied)
        self.assertEqual(result["candidate"]["wins"], 24)
        self.assertEqual(result["pValue"], 1 / 8)
        self.assertFalse(result["passed"])

    def test_timeout_illegal_and_regression_are_vetoes(self):
        def regress(game, r, new, seat):
            if seat == 3:
                game["winner"] = 0 if new else seat
            if seat == 0 and r["seed"] == 0:
                game["winner"] = None
                game["metrics"][2]["illegal"] = 1

        report = self.gate(regress)
        self.assertLess(report["pValue"], 0.05)
        self.assertEqual(set(report["reasons"]), {"timeout", "illegal", "seatRegression"})

        def lose_to_frozen(game, r, new, seat):
            if str(self.frozen) in r["models"]:
                game["winner"] = (seat + 1) % 4 if new or seat else seat

        self.assertIn("opponentRegression", self.gate(lose_to_frozen)["reasons"])

    def test_diagnostics_cannot_buy_a_win(self):
        def farm(game, r, new, seat):
            game["winner"] = (seat + 1) % 4
            if new:
                game["metrics"][seat].update(kills=999, pickups=999, bossDamage=7000)

        report = self.gate(farm)
        self.assertGreater(report["candidate"]["kills"], 0)
        self.assertIn("noWinGain", report["reasons"])
        self.assertEqual(report["pValue"], 1)

    def test_integrity(self):
        def checkpoint(game, r, new, seat):
            game["startTick"] = 42

        with self.assertRaisesRegex(ValueError, "tick zero"):
            self.gate(checkpoint)

        def mismatch(game, r, new, seat):
            if new:
                game["initialHash"] = "changed"

        with self.assertRaisesRegex(ValueError, "Mismatched"):
            self.gate(mismatch)

        def mutate(game, r, new, seat):
            self.frozen.write_text("different")

        with self.assertRaisesRegex(ValueError, "Model changed"):
            self.gate(mutate, seeds=[8])


if __name__ == "__main__":
    unittest.main()
