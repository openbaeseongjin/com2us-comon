"""Matched-capacity, non-recurrent PyTorch V3.1 MLP policy baseline.

Same masks, factor order and target pointer contract as recurrent backend, with
an intentionally flattened observation and no recurrent state.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

# Import the shared backend first to set deterministic CUDA workspace config.
from policy_torch import TorchRecurrentPolicy, check_fixture
import torch
from torch import Tensor, nn


class TorchMLPPolicy(TorchRecurrentPolicy):
    VERSION = 3
    ARCHITECTURE = "mlp3"

    def __init__(self, manifest: dict[str, Any], device: torch.device | str = "cpu"):
        nn.Module.__init__(self)
        if manifest.get("version") != self.VERSION or manifest.get("architecture") != self.ARCHITECTURE:
            raise ValueError("Unsupported MLP policy schema")
        self.schema = {name: manifest[name] for name in (
            "selfDim", "entityDim", "maxEntities", "factorSizes", "layers", "criticWidth"
        )}
        self.factor_sizes = tuple(self.schema["factorSizes"])
        layers = tuple(self.schema["layers"])
        s, e, k, cw = (self.schema[name] for name in ("selfDim", "entityDim", "maxEntities", "criticWidth"))
        if len(self.factor_sizes) != 6 or len(layers) != 3 or not all(
            isinstance(n, int) and 1 <= n <= 1024 for n in (s, e, k, cw, *layers, *self.factor_sizes)
        ):
            raise ValueError("Invalid MLP policy dimensions")
        self.hidden_size = 0
        self.parameter_count = 0
        self.layers = {}
        self.prefix = []

        def dense(name: str, n: int, m: int) -> None:
            offset = self.parameter_count
            bias = offset + n * m
            self.layers[name] = (n, m, offset, bias)
            self.parameter_count = bias + m

        width = layers[-1]
        dense("mlp0", s + k * (e + 1), layers[0])
        dense("mlp1", layers[0], layers[1])
        dense("mlp2", layers[1], width)
        for i, count in enumerate(self.factor_sizes):
            dense(f"head{i}", width, count)
        for count in self.factor_sizes[:-1]:
            self.prefix.append((self.parameter_count, count, width))
            self.parameter_count += count * width
        dense("pointer", width, e)
        dense("critic1", width, cw)
        dense("critic2", cw, 1)

        weights = torch.as_tensor(manifest["weights"], dtype=torch.float32, device=device)
        if weights.shape != (self.parameter_count,) or not torch.isfinite(weights).all().item():
            raise ValueError("Invalid MLP policy weights")
        self.weights = nn.Parameter(weights.clone())

    def export(self) -> dict[str, Any]:
        return {"version": self.VERSION, "architecture": self.ARCHITECTURE,
                **self.schema, "weights": self.weights.detach().cpu().tolist()}

    def encode(self, self_obs: Tensor, entities: Tensor, entity_mask: Tensor) -> tuple[Tensor, Tensor]:
        rows = torch.where(entity_mask.unsqueeze(-1), entities, torch.zeros_like(entities))
        data = torch.cat((self_obs, rows.flatten(-2), entity_mask.to(self_obs.dtype)), dim=-1)
        for i in range(3):
            data = self.softsign(self.dense(f"mlp{i}", data))
        return data, rows

    def recurrence(self, fusion: Tensor, initial: Tensor, step_mask: Tensor, reset_mask: Tensor) -> tuple[Tensor, Tensor]:
        # Deliberately independent observations: no hidden temporal context.
        return fusion, initial

    def forward(self, batch: dict[str, Tensor], initial_hidden: Tensor | None = None, *, strict: bool = False) -> dict[str, Tensor]:
        result = super().forward(batch, initial_hidden, strict=strict)
        # Don't expose the feed-forward encoder as a carried hidden state.
        result["hidden"] = result["hidden"][..., :0]
        return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Test Torch MLP against JS non-recurrent policy fixture")
    parser.add_argument("--fixture", required=True)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    report = check_fixture(args.fixture, args.device, policy_class=TorchMLPPolicy)
    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))
