"""Interrupt a comparison mid-panel and reconstruct it on a second mount."""
from pathlib import Path
import runpy
import shutil
import tempfile
import unittest
from unittest.mock import patch

from encounter_evidence import Evidence
from league import play, read, write
from policy_training.checkpoint import GenerationStore

scripts = Path(__file__).parent
transfer = runpy.run_path(str(scripts / "encounter-transfer.py"))["transfer"]
control = runpy.run_path(str(scripts / "reproduce-study.py"))["Control"]


class Resume(unittest.TestCase):
    def test_matching_real_world(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            q = dict(matchId="resume-test", models=[None] * 4, seed=101, learn=[],
                     ticks=40, output=str(root / "out.json"))
            cache = Evidence(root / "completed", {}, "test")
            first = cache.run("match", q, play)
            self.assertIsNone(first["winner"])
            self.assertEqual(cache.run("match", q, None), first)
            for bad in [dict(q, seed=102), dict(q, ticks=41), dict(q, learn=[0])]:
                with self.assertRaises(ValueError):
                    cache.run("match", bad, None)
            with self.assertRaises(ValueError):
                Evidence(root / "completed", {}, "other").run("match", q, None)
            file = root / "completed/match.json"
            saved = read(file)
            saved["game"]["metrics"][0]["kills"] = 42
            write(file, saved)
            with self.assertRaisesRegex(ValueError, "damaged"):
                cache.run("match", q, None)

    def test_resume_after_three_games(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            first = root / "runtime-a"
            store = GenerationStore(first)
            models = {}
            parent = None
            for n, name in enumerate(("options", "trained")):
                folder = store.folder(n)
                folder.mkdir()
                write(folder / "model.json", dict(policy=name))
                models[name] = store.digest(folder / "model.json")
                write(folder / "record.json", dict(generation=n, sha256=models[name], parent=parent))
                parent = models[name]
            write(first / "base.json", dict(policy="prior"))
            models["prior"] = store.digest(first / "base.json")
            write(first / "comparison.json", dict(models=models))
            calls = set()
            stop = True

            def simulate(q):
                if stop and len(calls) == 3:
                    raise InterruptedError("Runtime lost")
                name = Path(q["output"]).name
                self.assertNotIn(name, calls)
                calls.add(name)
                self.assertEqual(q["learn"], [])
                self.assertEqual(q["models"].count(None), 3)
                metrics = [dict(won=i == 0, illegal=0, huntHits=0, sameTargetHit=False,
                                kills=0, pickups=0, weaponForges=0, enteredCastle=False,
                                enteredField=False, bossDamage=0, falls=0) for i in range(4)]
                return dict(matchId=q["matchId"], episodes=[], startTick=0, ticks=2000,
                            winner=0, initialHash=q["matchId"], metrics=metrics)

            with patch.dict(transfer.__globals__, play=simulate):
                with self.assertRaises(InterruptedError):
                    transfer(first / "base.json", first)
                self.assertFalse(read(first / "transfer.json")["complete"])
                stop = False
                second = root / "runtime-b"
                shutil.copytree(first, second)
                transfer(second / "base.json", second)
                result = read(second / "transfer.json")
                self.assertTrue(result["complete"])
                self.assertEqual(len(calls), 48)
                self.assertEqual(len(result["rows"]), 16)
                self.assertFalse(result["promotionEligible"])
                self.assertEqual([x["won"]
                                  for x in result["totals"].values()], [4]*3)
                write(second / "base.json", {"policy": "changed"})
                with self.assertRaisesRegex(ValueError, "model changed"):
                    transfer(second / "base.json", second)

    def test_incompatible_control(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = GenerationStore(tmp)
            last = store.folder(8)
            last.mkdir()
            write(last / "model.json", {"unrelated": True})
            write(last / "record.json", {"sha256": store.digest(last / "model.json")})
            with self.assertRaisesRegex(ValueError, "Not the original control"):
                control.recover(tmp)


if __name__ == "__main__":
    unittest.main()
