"""Distil counterfactual policy improvement from verified complete battles."""

import argparse
import hashlib
import itertools
import json
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F


def train(args):
    torch.manual_seed(args.seed)
    torch.set_num_threads(2)
    base = args.model.read_bytes()
    checksum = hashlib.sha256(base).hexdigest()
    if "arena" in json.loads(base):
        raise ValueError("Use the frozen base model and supply --warm separately")
    if args.epochs < 1 or args.lr <= 0:
        raise ValueError("Positive learning rate and epochs required")
    samples = []
    ranges = []
    for path in args.samples:
        data = json.loads(path.read_bytes())
        if data["sha256"] != checksum or data["schema"] != "challenger-1":
            raise ValueError("Strategy or feature mismatch")
        lo = len(samples)
        samples.extend(data["samples"])
        ranges.extend([(lo, len(samples) - 1)] * (len(samples) - lo))
    dev = args.device
    x = torch.tensor([s["x"] for s in samples], device=dev, dtype=torch.float32)
    y = torch.tensor([s["control"] for s in samples], device=dev)
    target = torch.tensor([s["pointer"] for s in samples], device=dev)
    selected = target >= 0
    if not bool(selected.any()):
        raise ValueError("No target decisions in sample batch")
    bounds = torch.tensor(ranges, device=dev)
    positions = torch.arange(len(samples), device=dev)
    decisions = int(selected.sum())
    counts = torch.tensor(
        [len(s["targets"]) for s in samples if s["pointer"] >= 0], device=dev
    )
    ptrs = torch.nn.utils.rnn.pad_sequence(
        [
            torch.tensor(s["targets"], dtype=torch.float32)
            for s in samples
            if s["pointer"] >= 0
        ],
        batch_first=True,
    ).to(dev)
    mask = torch.arange(ptrs.size(1), device=dev)[None, :] >= counts[:, None]
    if x.size(1) != 158 or ptrs.size(2) != 40:
        raise ValueError("Incompatible observation width")
    layers = [x.size(1), 160, 160, 128, 67 + ptrs.size(2)]
    model = nn.Sequential(
        *[
            layer
            for i, (n, m) in enumerate(itertools.pairwise(layers))
            for layer in (
                [nn.Linear(n, m), nn.LeakyReLU(0.05)]
                if i < len(layers) - 2
                else [nn.Linear(n, m)]
            )
        ]
    ).to(dev)
    if args.warm:
        previous = json.loads(args.warm.read_bytes())
        if previous["arena"]["schema"] != data["schema"] or {
            k: v for k, v in previous.items() if k != "arena"
        } != json.loads(base):
            raise ValueError(
                "Warm start requires the same frozen model and challenger schema"
            )
        with torch.no_grad():
            for layer, saved in zip(
                model[::2], previous["arena"]["layers"], strict=True
            ):
                layer.weight.copy_(torch.tensor(saved["w"]))
                layer.bias.copy_(torch.tensor(saved["b"]))
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr)
    if args.decay:
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
            opt, T_max=args.epochs, eta_min=args.lr / 25
        )
    best = float("inf")
    candidate = None
    for epoch in range(args.epochs):
        scores = model(x)
        control = scores[:, :67]
        logits = (
            (scores[selected, None, 67:] * ptrs).sum(-1).masked_fill(mask, -torch.inf)
        )
        cls = F.cross_entropy(control, y, reduction="none")
        aim = F.cross_entropy(logits, target[selected], reduction="none")
        loss = cls.mean() + cls[y != 66].mean() + aim.mean() * 0.5
        if args.jitter:
            # The pooled shadow observation varies as other players join.
            # Regularize only the control classifier. Preserve the actual
            # actors, legal pointers, elapsed choice, boss and player state.
            adjacent = (
                positions + torch.randint(-8, 9, positions.shape, device=dev)
            ).clamp(bounds[:, 0], bounds[:, 1])
            altered = x.clone()
            mix = torch.rand((len(x), 1), device=dev)
            altered[:, 94:134] = torch.lerp(x[:, 94:134], x[adjacent, 94:134], mix)
            shifted = F.cross_entropy(model(altered)[:, :67], y, reduction="none")
            loss = loss + shifted.mean() + shifted[y != 66].mean()
        wrong = int(
            (control.argmax(1) != y).sum()
            + (logits.argmax(1) != target[selected]).sum()
        )
        if epoch % 50 == 0 or (not wrong and not args.jitter):
            print(epoch, len(x), decisions, loss.item(), wrong, flush=True)
        if wrong <= best and (not args.jitter or epoch >= args.epochs // 2):
            best = wrong
            candidate = [
                (layer.weight.detach().clone(), layer.bias.detach().clone())
                for layer in model[::2]
            ]
            if not wrong and not args.jitter:
                break
        opt.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1, error_if_nonfinite=True)
        opt.step()
        if args.decay:
            scheduler.step()
    if candidate is None:
        raise ValueError("No fitted policy")
    policy = json.loads(base)
    policy["arena"] = {
        "schema": "challenger-1",
        "layers": [
            {"w": w.cpu().tolist(), "b": b.cpu().tolist()} for w, b in candidate
        ],
    }
    args.output.write_text(json.dumps(policy, separators=(",", ":"), allow_nan=False))
    print("best", best, flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("model", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("samples", nargs="+", type=Path)
    p.add_argument("--seed", type=int, default=41)
    p.add_argument("--warm", type=Path)
    p.add_argument("--epochs", type=int, default=800)
    p.add_argument("--lr", type=float, default=0.003)
    p.add_argument("--jitter", action="store_true")
    p.add_argument("--decay", action="store_true")
    p.add_argument("--device", choices=["cpu", "cuda"], default="cpu")
    train(p.parse_args())
