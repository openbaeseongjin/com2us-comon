"""Deterministic counterexamples for the promotion criteria. No training needed."""

import json
import tempfile
import unittest
from pathlib import Path

from league_eval import evaluate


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
