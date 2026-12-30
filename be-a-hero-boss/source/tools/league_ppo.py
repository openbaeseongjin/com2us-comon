"""Recurrent PPO for real matches. The actor samples in JS, not in Python."""

import json
import math
import os
import random
import subprocess
import tempfile
from pathlib import Path

os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")
import torch

from content_train import load, manifest

SOURCE = Path(__file__).resolve().parents[1]
WINDOW = 16
BATCH = 16


def init(seed, device, longTravel=True):
    """Create the engine's own randomly initialized, structured V4 policy."""
    if type(longTravel) is not bool:
        raise ValueError("longTravel must be a boolean")
    torch.set_num_threads(1)
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    with tempfile.TemporaryDirectory() as tmp:
        file = Path(tmp) / "model.json"
        subprocess.run(
            ["node", "tools/content-skills.mjs", "--init", "--seed", str(seed),
             "--output", file], cwd=SOURCE, check=True, stdout=subprocess.DEVNULL,
        )
        model = load(json.loads(file.read_bytes()), device)
    model.register_buffer("long_travel", torch.tensor(longTravel, device=device))
    return model, torch.optim.Adam(model.parameters(), lr=0.0003, eps=1e-5)


def export(model):
    data = manifest(model)
    if model.long_travel.item():
        data["longTravel"] = True
    return data


def _trajectory(episode):
    """Undiscounted episodic objective. Bootstrap only on a time cut.

    With 20 ticks/s, applying conventional per-tick GAE decay to sparse
    terminal rewards would erase the outcome from the early decisions.
    Compute returns before dividing the game into recurrent windows.
    """
    future = episode["bootstrap"]
    steps = episode["steps"]
    if not steps or type(episode["terminal"]) is not bool:
        raise ValueError("Expected nonempty trajectory and terminal flag")
    if not math.isfinite(future) or (episode["terminal"] and future != 0):
        raise ValueError("Invalid bootstrap")
    targets = []
    previous = None
    actors = 0
    for row in steps:
        if previous is not None and previous != row["hidden"]:
            raise ValueError("Discontinuous recurrent state")
        previous = row["nextHidden"]
        actors += int(row["actor"])
        if not math.isfinite(row["reward"]) or not math.isfinite(row["value"]):
            raise ValueError("Nonfinite reward or value")
        targets.append(row["reward"])
    for i in range(len(targets) - 1, -1, -1):
        future += targets[i]
        targets[i] = future
    return targets, actors


def _windows(episodes):
    windows = []
    actors = ticks = 0
    for ep in episodes:
        steps = ep["steps"]
        targets, decisions = _trajectory(ep)
        ticks += len(steps)
        actors += decisions
        for start in range(0, len(steps), WINDOW):
            end = min(start + WINDOW, len(steps))
            windows.append((steps, start, targets[start:end]))
    if not actors:
        raise ValueError("No sampled decisions")
    return windows, actors, ticks


def _loss(model, group, actors, ticks, check):
    # Initial states are snapshots from the behavior policy. Never connect
    # gradients between windows, seats or games. Sort so tails can drop out
    # without padding fictitious actions or joining unrelated streams.
    group.sort(key=lambda w: -len(w[0]))
    hidden = model.weights.new_tensor([s[0]["hidden"] for s, _ in group])
    total = 0
    drift = hidden.new_zeros(())
    for t in range(len(group[0][0])):
        batch = [s[t] for s, _ in group if t < len(s)]
        out = model(batch, hidden[:len(batch)])
        hidden = out["hidden"]
        old = hidden.new_tensor([s["logProb"] for s in batch])
        values = hidden.new_tensor([s["value"] for s in batch])
        if check:
            for name, ref in (
                ("logProb", old),
                ("value", values),
                ("entropy", hidden.new_tensor([s["entropy"] for s in batch])),
                ("hidden", hidden.new_tensor([s["nextHidden"] for s in batch])),
            ):
                if ref.shape != out[name].shape:
                    raise ValueError("Invalid rollout shape")
                drift = torch.maximum(drift, (out[name].detach() - ref).abs().amax())
        target = hidden.new_tensor([r[t] for _, r in group[:len(batch)]])
        # Keep the sign of the advantage even for a single winner or loser.
        adv = target - values
        ratio = (out["logProb"] - old).exp()
        surrogate = torch.minimum(ratio * adv, ratio.clamp(0.8, 1.2) * adv)
        actor = hidden.new_tensor([s["actor"] for s in batch])
        total = total - ((surrogate + 0.003 * out["entropy"]) * actor).sum() / actors
        total = total + 0.5 * (out["value"] - target).square().sum() / ticks
    return total, drift


def update(model, optimizer, episodes, epochs, seed):
    """A bounded graph per BPTT batch, one full on-policy gradient per epoch."""
    if type(epochs) is not int or epochs < 1:
        raise ValueError("Invalid epoch count")
    windows, actors, ticks = _windows(episodes)
    rng = random.Random(seed)
    max_drift = model.weights.new_zeros(())
    for epoch in range(epochs):
        rng.shuffle(windows)
        optimizer.zero_grad(set_to_none=True)
        objective = model.weights.new_zeros(())
        for i in range(0, len(windows), BATCH):
            batch = [(steps[start:start + len(r)], r)
                     for steps, start, r in windows[i:i+BATCH]]
            loss, drift = _loss(model, batch, actors, ticks, epoch == 0)
            max_drift = torch.maximum(max_drift, drift)
            objective += loss.detach()
            loss.backward()
        if not max_drift.item() <= 3e-5:
            raise ValueError(f"JS trajectory drift {max_drift.item()}")
        if not torch.isfinite(objective):
            raise ValueError("Nonfinite PPO objective")
        norm = torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5, error_if_nonfinite=True)
        optimizer.step()
    return {
        "decisions": actors, "ticks": ticks, "maxDrift": max_drift.item(),
        "loss": objective.item(), "gradNorm": norm.item(),
    }
