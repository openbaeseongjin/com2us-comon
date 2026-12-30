"""Fit the option distribution to high-return branches from actual play."""

import argparse
import hashlib
import json
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F


class Strategy(nn.Module):
    def __init__(self, context, row, spans):
        super().__init__()
        self.encoder = nn.Linear(context, 96)
        self.query = nn.Linear(96, 96)
        self.key = nn.Linear(row, 96)
        self.joint = nn.Linear(96, 64)
        self.head = nn.Linear(64, spans)

    def forward(self, states, actions, indices):
        query = self.query(F.leaky_relu(self.encoder(states), 0.05))
        fused = F.leaky_relu(self.key(actions) + query[indices], 0.05)
        return self.head(F.leaky_relu(self.joint(fused), 0.05))


def train(args):
    torch.manual_seed(args.seed)
    torch.set_num_threads(2)
    data = json.loads(args.samples.read_bytes())
    base = args.base.read_bytes()
    if hashlib.sha256(base).hexdigest() != data["sha256"]:
        raise ValueError("Frozen policy mismatch")
    examples = data["examples"]
    spans = data["spans"]
    states = torch.tensor([x["context"] for x in examples], dtype=torch.float32)
    rows = torch.tensor([r for x in examples for r in x["rows"]], dtype=torch.float32)
    sizes = [len(x["rows"]) for x in examples]
    idx = torch.repeat_interleave(torch.arange(len(sizes)), torch.tensor(sizes))
    valid = torch.tensor([v for x in examples for v in x["valid"]])[
        :, None
    ] > torch.arange(len(spans))
    target = [x["index"] * len(spans) + x["span"] for x in examples]
    net = Strategy(states.size(1), rows.size(1), len(spans))
    if args.warm:
        prior = json.loads(args.warm.read_bytes())
        if (
            prior["version"] != data["version"]
            or prior["spans"] != spans
            or prior["base"] != json.loads(base)
        ):
            raise ValueError("Incompatible strategy or frozen policy")
        net.load_state_dict(
            {
                f"{name}.{field}": torch.tensor(arrays[key])
                for name, arrays in prior["weights"].items()
                for key, field in (("w", "weight"), ("b", "bias"))
            }
        )
    opt = torch.optim.AdamW(net.parameters(), lr=0.004)
    for epoch in range(400):
        logits = net(states, rows, idx).masked_fill(~valid, -torch.inf)
        chunks = torch.split(logits, sizes)
        losses = torch.stack(
            [
                -chunk.flatten().log_softmax(0)[y]
                for chunk, y in zip(chunks, target, strict=True)
            ]
        )
        loss = losses.mean()
        if epoch % 50 == 0 or losses.max().item() < 0.02:
            print(
                epoch,
                loss.item(),
                sum(int(z.argmax()) == y for z, y in zip(chunks, target, strict=True)),
                len(examples),
            )
        if losses.max().item() < 0.02:
            break
        opt.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(net.parameters(), 1, error_if_nonfinite=True)
        opt.step()
    weights = {
        name: {"w": layer.weight.detach().tolist(), "b": layer.bias.detach().tolist()}
        for name, layer in net.named_children()
    }
    args.output.write_text(
        json.dumps(
            {
                "version": data["version"],
                "spans": spans,
                "weights": weights,
                "base": json.loads(base),
            },
            allow_nan=False,
            separators=(",", ":"),
        )
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("base", type=Path)
    p.add_argument("samples", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--warm", type=Path)
    p.add_argument("--seed", type=int, default=73)
    train(p.parse_args())
