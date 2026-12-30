"""Exercise the engine-to-PPO boundary, sparse credit and optimizer restart."""

import copy
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

import league_ppo as ppo
from policy_training.ppo import RecurrentPPO
import torch


class LeagueTests(unittest.TestCase):
    def test_long_credit(self):
        held = dict(actor=False, reward=0.0, value=0, hidden=[0], nextHidden=[0])
        rows = [dict(held, actor=True)] + [held] * 5200 + [dict(held, reward=1)]
        ep = dict(terminal=True, bootstrap=0, steps=rows)
        targets, count = RecurrentPPO._trajectory(ep)
        self.assertEqual((targets[0], count), (1, 1))
        ep["bootstrap"] = 0.5
        with self.assertRaises(ValueError):
            RecurrentPPO._trajectory(ep)
        ep["terminal"] = False
        self.assertEqual(RecurrentPPO._trajectory(ep)[0][0], 1.5)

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

    def test_packed_windows(self):
        model, optimizer = ppo.init(78, "cpu")
        trainer = RecurrentPPO(model, optimizer)
        a, b = (e["steps"] for e in self.rollout(model))
        # Full-length window, a shorter sequence, and a single final tick.
        # Use real legal rows. Earlier sampled JS scores need not remain
        # on-policy after repeating the compact fixture.
        group = [
            ((a * 3)[:16], [1.0] * 16, 0.5),
            (b[1:], [-1 / 3] * 5, 2.0),
            (a[3:4], [0.75], 1.0),
        ]
        h = model.weights.new_tensor([s[0]["hidden"] for s, _, _ in group])
        reference = []
        loss = 0
        flat, sizes = [], []
        for t in range(16):
            rows = [s[t] for s, _, _ in group if t < len(s)]
            active = len(rows)
            flat.extend(rows)
            sizes.append(active)
            out = model(rows, h[:active])
            h = out["hidden"]
            reference.append(out)
            old = h.new_tensor([r["logProb"] for r in rows])
            mask = h.new_tensor([r["actor"] for r in rows])
            weights = h.new_tensor([w for _, _, w in group[:active]])
            goals = h.new_tensor([r[t] for _, r, _ in group[:active]])
            adv = goals - h.new_tensor([r["value"] for r in rows])
            ratio = (out["logProb"] - old).exp()
            gain = torch.minimum(ratio * adv, ratio.clamp(0.8, 1.2) * adv)
            loss -= ((gain + 0.003 * out["entropy"]) * mask * weights).sum() / 13
            loss += 0.5 * ((out["value"] - goals).square() * weights).sum() / 19
        loss.backward()
        expected = model.weights.grad.clone()
        model.zero_grad()
        packed, _ = trainer._loss(group, 13, 19, False)
        packed.backward()
        torch.testing.assert_close(packed, loss, atol=1e-6, rtol=1e-5)
        torch.testing.assert_close(model.weights.grad, expected, atol=1e-6, rtol=1e-5)
        with torch.no_grad():
            initial = h.new_tensor([s[0]["hidden"] for s, _, _ in group])
            output = model(flat, initial, batch_sizes=sizes)
            for name in ("hidden", "value", "logProb", "entropy"):
                torch.testing.assert_close(
                    output[name], torch.cat([tick[name] for tick in reference]),
                    atol=2e-6, rtol=1e-5,
                )
            with self.assertRaisesRegex(ValueError, "packed"):
                model(flat, initial, batch_sizes=[1, len(flat) - 1])

    def test_sample_weights(self):
        model, optimizer = ppo.init(78, "cpu")
        trainer = RecurrentPPO(model, optimizer)
        a, b = self.rollout(model)
        b = dict(b, steps=b["steps"][:-1])
        weighted = [dict(a, weight=3), b]
        replicated = [a, b, a, a]

        def gradient(episodes):
            windows, _, _, am, tm = trainer._windows(episodes)
            groups = [(s[i:i+len(r)], r, w) for s, i, r, w in windows]
            loss, _ = trainer._loss(groups, am, tm, True)
            model.zero_grad()
            loss.backward()
            return loss.detach(), model.weights.grad.clone(), am, tm

        x, dx, actors, ticks = gradient(weighted)
        y, dy, _, _ = gradient(replicated)
        self.assertEqual(ticks, sum(len(e["steps"]) for e in replicated))
        self.assertEqual(actors, sum(s["actor"] for e in replicated for s in e["steps"]))
        torch.testing.assert_close(x, y)
        torch.testing.assert_close(dx, dy, atol=1e-6, rtol=1e-5)
        for bad in (0, -1, float("nan"), True):
            with self.assertRaisesRegex(ValueError, "sample weight"):
                trainer._windows([dict(a, weight=bad)])

    def test_js_and_restart(self):
        model, opt = ppo.init(78, "cpu")
        episodes = self.rollout(model)
        before = model.weights.detach().clone()
        result = RecurrentPPO(model, opt).update(episodes, 2, 5)
        self.assertLess(result["maxDrift"], 3e-5)
        self.assertFalse(torch.equal(model.weights, before))
        restored, resumed = ppo.init(78, "cpu", longTravel=False)
        self.assertNotIn("longTravel", ppo.export(restored))
        restored.load_state_dict(model.state_dict())
        self.assertIs(ppo.export(restored)["longTravel"], True)
        resumed.load_state_dict(copy.deepcopy(opt.state_dict()))
        next_batch = self.rollout(model)
        RecurrentPPO(model, opt).update(next_batch, 1, 6)
        RecurrentPPO(restored, resumed).update(next_batch, 1, 6)
        torch.testing.assert_close(model.weights, restored.weights, rtol=0, atol=0)
        next_batch[0]["steps"][0]["logProb"] += 1
        with self.assertRaisesRegex(ValueError, "drift"):
            RecurrentPPO(model, opt).update(next_batch, 1, 6)


if __name__ == "__main__":
    unittest.main()
