"""Exercise the engine-to-PPO boundary, sparse credit and optimizer restart."""

import copy
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

import league_ppo as ppo
import torch


class LeagueTests(unittest.TestCase):
    def test_long_credit(self):
        held = dict(actor=False, reward=0.0, value=0, hidden=[0], nextHidden=[0])
        rows = [dict(held, actor=True)] + [held] * 5200 + [dict(held, reward=1)]
        ep = dict(terminal=True, bootstrap=0, steps=rows)
        targets, count = ppo._trajectory(ep)
        self.assertEqual((targets[0], count), (1, 1))
        ep["bootstrap"] = 0.5
        with self.assertRaises(ValueError):
            ppo._trajectory(ep)
        ep["terminal"] = False
        self.assertEqual(ppo._trajectory(ep)[0][0], 1.5)

    @staticmethod
    def rollout(model):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "policy.json"
            fixture = Path(tmp) / "fixture.json"
            path.write_text(json.dumps(ppo.export(model)), encoding="utf8")
            subprocess.run(
                ["node", "tools/content-fixture.mjs", fixture, path],
                check=True, cwd=ppo.SOURCE,
            )
            episodes = json.loads(fixture.read_bytes())["sequences"]
        for seat, ep in enumerate(episodes):
            ep.update(terminal=True, bootstrap=0, seat=seat)
            for step in ep["steps"]:
                step["reward"] = 0.0
            ep["steps"][-1]["reward"] = 1 if seat == 0 else -1 / 3
        return episodes

    def test_js_and_restart(self):
        model, opt = ppo.init(78, "cpu")
        episodes = self.rollout(model)
        before = model.weights.detach().clone()
        result = ppo.update(model, opt, episodes, 2, 5)
        self.assertLess(result["maxDrift"], 3e-5)
        self.assertFalse(torch.equal(model.weights, before))
        restored, resumed = ppo.init(78, "cpu", longTravel=False)
        self.assertNotIn("longTravel", ppo.export(restored))
        restored.load_state_dict(model.state_dict())
        self.assertIs(ppo.export(restored)["longTravel"], True)
        resumed.load_state_dict(copy.deepcopy(opt.state_dict()))
        next_batch = self.rollout(model)
        ppo.update(model, opt, next_batch, 1, 6)
        ppo.update(restored, resumed, next_batch, 1, 6)
        torch.testing.assert_close(model.weights, restored.weights, rtol=0, atol=0)
        next_batch[0]["steps"][0]["logProb"] += 1
        with self.assertRaisesRegex(ValueError, "drift"):
            ppo.update(model, opt, next_batch, 1, 6)


if __name__ == "__main__":
    unittest.main()
