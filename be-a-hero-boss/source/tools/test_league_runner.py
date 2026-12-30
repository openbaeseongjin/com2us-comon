"""Fast integration checks for the research run directory."""
import gzip
import json
import runpy
import tempfile
import unittest
from pathlib import Path

import league
from league_data import Steps

review = runpy.run_path(str(Path(__file__).with_name("review-league.py")))["review"]


class RunTests(unittest.TestCase):
    def test_stream(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "trace.gz"
            rows = [{"n": i} for i in range(37)]
            for group in (rows[:32], rows[32:]):
                with gzip.open(file, "at") as out:
                    for row in group:
                        print(json.dumps(row), file=out)
            def load(count):
                return Steps({"count": count, "file": str(file)})
            indexed = load(37)
            self.assertEqual(list(indexed), rows)
            for key in (slice(15, 33), slice(32, 37), -1, slice(None, None, -2)):
                self.assertEqual(indexed[key], rows[key])
            for wrong in (36, 38):
                with self.assertRaises(ValueError):
                    load(wrong)

    def test_on_policy_resume(self):
        config = dict(seed=42, ticks=40, practice=False, epochs=1, device="cpu",
                      rules=league.rules(), evaluate_every=8, seeds=12)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            a = league.run(root, config, 1)
            b = league.run(root, config, 1)
            self.assertEqual(a["sha256"], b["parent"])
            self.assertEqual(b["champion"], 0)
            self.assertEqual(b["race"]["learn"], [0, 1, 2, 3])
            self.assertNotEqual(a["sha256"], b["sha256"])
            result = review(root)
            self.assertEqual(result["learnerOutcomes"], {"win":0, "loss":0, "truncated":6})
            self.assertIn("no_winning_trajectory_from_tick_zero", result["findings"])
            with self.assertRaisesRegex(ValueError, "settings"):
                league.run(root, dict(config, seed=43), 1)
            (root / "g000002" / "state.pt").write_bytes(b"truncated")
            with self.assertRaisesRegex(ValueError, "Modified training checkpoint"):
                league.run(root, config, 1)

    def test_exclusive_promotion_inputs(self):
        self.assertEqual(league.practice(3, "failure")["curriculum"], "recovery")
        self.assertEqual(league.practice(2, None)["curriculum"], "encounter")
        self.assertEqual(league.next_level(2, [[1,1,1],[0,0,0]]), 2)
        self.assertEqual(league.next_level(2, [[1,1,1],[1,1,0]]), 3)
        self.assertEqual(league.next_level(2, [[1,1,1],[]]), 2)
        self.assertEqual(league.next_level(2, [[0,0,0],[0,0,0]]), 1)

    def test_review_ignores_drill_win_and_checks_the_raw_pairs(self):
        config = dict(seed=42, ticks=12, practice=False, epochs=1, device="cpu",
                      rules=league.rules(), evaluate_every=1, seeds=12)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            league.run(root, config, 1)
            directory = root / "g000001"
            record = league.read(directory / "record.json")
            record.update(task="finish", practice={"game":{"winner":1, "curriculumSeat":1}})
            league.write(directory / "record.json", record)
            result = review(root)
            self.assertEqual(result["practiceOnly"]["finish"]["winsByFocusSeat"], 1)
            self.assertEqual(result["learnerOutcomes"]["win"], 0)
            self.assertTrue(result["evaluations"][0]["finishedEarly"])
            self.assertEqual(result["champion"], 0)
            verdict = directory / "evaluation.json"
            league.write(verdict, dict(league.read(verdict), passed=True))
            with self.assertRaisesRegex(ValueError, "differs"):
                review(root)

    def test_new_game_fresh_baseline(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            cfg = dict(seed=12, device="cpu", evaluate_every=8, rules="game-a")
            model, optimizer = league.init(12, "cpu")
            first, warm = league.select_run(home, cfg)
            self.assertIsNone(warm)
            old = league.restore(first, model, optimizer, cfg)
            league.write(home/"active.json", {"run": first.name})
            self.assertEqual(league.select_run(home, cfg), (first, None))
            new = dict(cfg, rules="game-b")
            second, warm = league.select_run(home, new)
            self.assertNotEqual(first, second)
            model, optimizer = league.init(83, "cpu")
            start = league.restore(second, model, optimizer, new, warm)
            self.assertEqual(start["sourceModel"], old["sha256"])
            self.assertEqual(start["sha256"], old["sha256"])
            self.assertEqual((start["champion"], len(optimizer.state)), (0, 0))
            bad = league.read(warm)
            bad["policy"]["selfFeatureIds"].reverse()
            league.write(home/"shift.json", bad)
            with self.assertRaisesRegex(ValueError, "schema"):
                league.warm_start(model, home/"shift.json")


if __name__ == "__main__":
    unittest.main()
