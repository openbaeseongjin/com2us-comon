"""PyTorch V3 recurrent policy training boundary.

Consumes/emits the exact JSON weight layout of src/sim/policy/recurrent.js.
Only tensor math lives here: legal candidates/observations come from the real JS
game, and the JS worker remains the authoritative inference/runtime.
"""

from __future__ import annotations

import math
import os
import random
from pathlib import Path
from typing import Any

# Required by deterministic CUDA matmul when launching this file as a process.
os.environ.setdefault('CUBLAS_WORKSPACE_CONFIG', ':4096:8')

import torch
from torch import Tensor, nn
from torch.nn import functional as F


class TorchRecurrentPolicy(nn.Module):
    """Batched encoder, explicit JS-style GRU and six masked conditional heads."""

    VERSION = 3

    def __init__(self, manifest: dict[str, Any], device: torch.device | str = "cpu"):
        super().__init__()
        if manifest.get("version") != self.VERSION:
            raise ValueError("Unsupported recurrent policy version")
        names = (
            "selfDim", "entityDim", "maxEntities", "factorSizes",
            "selfWidth", "entityWidth", "fusionWidth", "hidden",
        )
        self.schema = {name: manifest[name] for name in names}
        self.factor_sizes = tuple(self.schema["factorSizes"])
        s, e, k, sw, ew, fw, h = (
            self.schema[name] for name in
            ("selfDim", "entityDim", "maxEntities", "selfWidth",
             "entityWidth", "fusionWidth", "hidden")
        )
        if len(self.factor_sizes) != 6 or not all(
            isinstance(x, int) and 1 <= x <= 1024
            for x in (s, e, k, sw, ew, fw, h, *self.factor_sizes)
        ):
            raise ValueError("Invalid recurrent policy dimensions")
        self.hidden_size = h
        self.parameter_count = 0
        self.layers: dict[str, tuple[int, int, int, int]] = {}
        self.prefix: list[tuple[int, int, int]] = []

        def dense(name: str, input_dim: int, output_dim: int) -> None:
            offset = self.parameter_count
            bias = offset + input_dim * output_dim
            self.layers[name] = (input_dim, output_dim, offset, bias)
            self.parameter_count = bias + output_dim

        def embedding(count: int, width: int) -> None:
            offset = self.parameter_count
            self.prefix.append((offset, count, width))
            self.parameter_count += count * width

        # Keep this order exactly aligned with JS constructor.
        dense("self1", s, sw)
        dense("self2", sw, sw)
        dense("entity1", e, ew)
        dense("entity2", ew, ew)
        dense("attention", sw, ew)
        dense("fusion1", sw + ew, fw)
        dense("fusion2", fw, h)
        for name in ("zInput", "zHidden", "rInput", "rHidden", "nInput", "nHidden"):
            dense(name, h, h)
        for i, count in enumerate(self.factor_sizes):
            dense(f"head{i}", h, count)
        for count in self.factor_sizes[:-1]:
            embedding(count, h)
        dense("pointer", h, ew)
        dense("critic1", h, ew)
        dense("critic2", ew, 1)

        weights = torch.as_tensor(manifest["weights"], dtype=torch.float32, device=device)
        if weights.shape != (self.parameter_count,) or not torch.isfinite(weights).all().item():
            raise ValueError("Invalid recurrent policy weights")
        # A single parameter keeps the optimizer state and JSON codec unambiguous.
        self.weights = nn.Parameter(weights.clone())

    @property
    def device(self) -> torch.device:
        return self.weights.device

    def export(self) -> dict[str, Any]:
        return {
            "version": self.VERSION,
            **self.schema,
            "weights": self.weights.detach().cpu().tolist(),
        }

    def initial_hidden(self, batch_size: int) -> Tensor:
        return self.weights.new_zeros((batch_size, self.hidden_size))

    def dense(self, name: str, x: Tensor) -> Tensor:
        n, m, offset, bias = self.layers[name]
        return F.linear(
            x, self.weights[offset:bias].view(m, n),
            self.weights[bias:bias + m],
        )

    def embedding(self, factor: int, chosen: Tensor) -> Tensor:
        offset, count, width = self.prefix[factor]
        return F.embedding(chosen, self.weights[offset:offset + count * width].view(count, width))

    @staticmethod
    def softsign(x: Tensor) -> Tensor:
        return x / (1 + x.abs())

    @staticmethod
    def sigmoid(x: Tensor) -> Tensor:
        # JS clips to +/-40 before exp.
        return 1 / (1 + (-x.clamp(-40, 40)).exp())

    def encode(self, self_obs: Tensor, entities: Tensor, entity_mask: Tensor) -> tuple[Tensor, Tensor]:
        """Encode all B×T×K rows at once, sharing entity weights across K."""
        self_embed = self.softsign(self.dense("self2", self.softsign(self.dense("self1", self_obs))))
        # Hidden/masked padding may contain non-finite values; erase it before MLP.
        entity_input = torch.where(entity_mask.unsqueeze(-1), entities, torch.zeros_like(entities))
        rows = self.softsign(self.dense("entity2", self.softsign(self.dense("entity1", entity_input))))
        rows = torch.where(entity_mask.unsqueeze(-1), rows, torch.zeros_like(rows))
        query = self.dense("attention", self_embed)
        scores = (query.unsqueeze(-2) * rows).sum(-1) / math.sqrt(rows.shape[-1])
        # Reproduce GameKit distribution's min-shift clipping and explicit all-masked behavior.
        maximum = scores.masked_fill(~entity_mask, -torch.inf).amax(-1, keepdim=True)
        maximum = torch.where(entity_mask.any(-1, keepdim=True), maximum, torch.zeros_like(maximum))
        unnormalized = (scores - maximum).clamp(min=-80, max=0).exp() * entity_mask
        probabilities = unnormalized / unnormalized.sum(-1, keepdim=True).clamp_min(1e-30)
        pooled = (probabilities.unsqueeze(-1) * rows).sum(-2)
        fusion = self.softsign(
            self.dense("fusion2", self.softsign(self.dense("fusion1", torch.cat((self_embed, pooled), dim=-1))))
        )
        return fusion, rows

    def recurrence(self, fusion: Tensor, initial: Tensor, step_mask: Tensor, reset_mask: Tensor) -> tuple[Tensor, Tensor]:
        # Projection of the non-recurrent input is batched over all sequence steps.
        zi = self.dense("zInput", fusion)
        ri = self.dense("rInput", fusion)
        ni = self.dense("nInput", fusion)
        hidden = initial
        outputs = []
        for t in range(fusion.shape[1]):
            previous = hidden
            h = torch.where(reset_mask[:, t, None], torch.zeros_like(hidden), hidden)
            z = self.sigmoid(zi[:, t] + self.dense("zHidden", h))
            r = self.sigmoid(ri[:, t] + self.dense("rHidden", h))
            # Not nn.GRU: reset acts on hidden input, and z updates toward n.
            proposal = torch.tanh(ni[:, t] + self.dense("nHidden", r * h))
            updated = h + z * (proposal - h)
            hidden = torch.where(step_mask[:, t, None], updated, previous)
            outputs.append(hidden)
        return torch.stack(outputs, dim=1), hidden

    @staticmethod
    def masked_distribution(logits: Tensor, legal: Tensor) -> tuple[Tensor, Tensor]:
        maximum = logits.masked_fill(~legal, -torch.inf).amax(-1, keepdim=True)
        # The caller guarantees a dummy legal action for padded timesteps.
        shifted = (logits - maximum).clamp(min=-80, max=0)
        weights = shifted.exp() * legal
        log_probs = shifted - weights.sum(-1, keepdim=True).clamp_min(1e-30).log()
        return log_probs, weights / weights.sum(-1, keepdim=True).clamp_min(1e-30)

    def prefix_masks(
        self, candidate_factors: Tensor, candidate_mask: Tensor, candidate_entities: Tensor,
        factors: Tensor, step_mask: Tensor, entity_mask: Tensor, strict: bool = False,
    ) -> tuple[list[Tensor], Tensor]:
        """Derive legal masks from full tuples once for storage/strict validation."""
        legal = candidate_mask.clone()
        masks = []
        mapping = None
        for k, size in enumerate(self.factor_sizes):
            ids = candidate_factors[..., k].long()
            # Pad candidate ids before scatter; padded rows may carry -1.
            safe_ids = torch.where(legal, ids, torch.zeros_like(ids))
            if strict and torch.any(legal & ((ids < 0) | (ids >= size))).item():
                raise ValueError(f"Illegal candidate id at factor {k}")
            counts = torch.zeros((*ids.shape[:-1], size), dtype=torch.int32, device=ids.device)
            counts.scatter_add_(-1, safe_ids, legal.to(torch.int32))
            legal_ids = counts > 0
            legal_ids[..., 0] |= ~step_mask
            masks.append(legal_ids)
            if k == 1:
                pointer_valid = legal & (candidate_entities >= 0)
                pointer_index = torch.where(pointer_valid, candidate_entities, torch.full_like(candidate_entities, -1))
                mapping = torch.full_like(counts, -1, dtype=torch.long)
                mapping.scatter_reduce_(-1, safe_ids, pointer_index, reduce="amax", include_self=True)
                if strict:
                    expected = mapping.gather(-1, safe_ids)
                    if torch.any(pointer_valid & (expected != pointer_index)).item():
                        raise ValueError("Conflicting pointer mapping for a legal factor")
                    if torch.any(pointer_valid & (candidate_entities >= entity_mask.shape[-1])).item():
                        raise ValueError("Entity pointer exceeds available rows")
                    pointer_active = entity_mask.gather(-1, pointer_index.clamp(0, entity_mask.shape[-1] - 1))
                    if torch.any(pointer_valid & ~pointer_active).item():
                        raise ValueError("Entity pointer references a masked row")
            chosen = torch.where(step_mask, factors[..., k].long(), torch.zeros_like(factors[..., k], dtype=torch.long))
            if strict and torch.any(step_mask & ((chosen < 0) | (chosen >= size))).item():
                raise ValueError(f"Chosen factor {k} out of range")
            if strict and torch.any(step_mask & ~legal_ids.gather(-1, chosen.unsqueeze(-1)).squeeze(-1)).item():
                raise ValueError(f"Chosen factor {k} is not legal")
            legal = legal & (ids == chosen.unsqueeze(-1))
        if strict and torch.any(step_mask & (legal.sum(-1) != 1)).item():
            raise ValueError("Candidate factor tuples must select exactly one command")
        return masks, mapping

    def evaluate_factors(
        self, hidden: Tensor, rows: Tensor, masks: list[Tensor], mapping: Tensor,
        factors: Tensor, step_mask: Tensor, entity_mask: Tensor, strict: bool = False,
    ) -> tuple[Tensor, Tensor, Tensor]:
        """Autoregressive logits over compact recorded legal masks, vectorized B×T."""
        prefix = hidden
        terms = []
        entropies = []
        if len(masks) != 6 or mapping.shape != (*step_mask.shape, self.factor_sizes[1]):
            raise ValueError("Invalid compact prefix masks")
        if strict and (
            torch.any((mapping >= rows.shape[-2]) | (mapping < -1)).item()
            or torch.any((mapping >= 0) & ~masks[1].bool()).item()
            or torch.any((mapping >= 0) & ~entity_mask.gather(-1, mapping.clamp(0, rows.shape[-2] - 1))).item()
        ):
            raise ValueError("Invalid compact pointer map")
        for k, size in enumerate(self.factor_sizes):
            legal_ids = masks[k].bool()
            if legal_ids.shape != (*step_mask.shape, size):
                raise ValueError("Invalid compact factor mask shape")
            # Padding must not advance the recurrent state or contribute a loss.
            # Give it one dummy factor irrespective of stored mask contents.
            legal_ids = legal_ids & step_mask.unsqueeze(-1)
            legal_ids[..., 0] |= ~step_mask
            logits = self.dense(f"head{k}", prefix)
            if k == 1:
                query = self.dense("pointer", prefix)
                scores = (query.unsqueeze(-2) * rows).sum(-1) / math.sqrt(rows.shape[-1])
                pointer_scores = scores.gather(-1, mapping.clamp(0, rows.shape[-2] - 1))
                logits = logits + pointer_scores * (mapping >= 0)
            chosen = torch.where(step_mask, factors[..., k].long(), torch.zeros_like(factors[..., k], dtype=torch.long))
            if strict and torch.any(step_mask & ((chosen < 0) | (chosen >= size))).item():
                raise ValueError(f"Chosen factor {k} out of range")
            if strict and torch.any(step_mask & ~legal_ids.gather(-1, chosen.unsqueeze(-1)).squeeze(-1)).item():
                raise ValueError(f"Chosen factor {k} is not legal")
            lp, probabilities = self.masked_distribution(logits, legal_ids)
            terms.append(lp.gather(-1, chosen.unsqueeze(-1)).squeeze(-1))
            entropies.append(-(probabilities * lp).sum(-1))
            if k < len(self.prefix):
                prefix = prefix + self.embedding(k, chosen)
        factor_logp = torch.stack(terms, dim=-1) * step_mask.unsqueeze(-1)
        return factor_logp.sum(-1), torch.stack(entropies, dim=-1).sum(-1) * step_mask, factor_logp

    def forward(self, batch: dict[str, Tensor], initial_hidden: Tensor | None = None, *, strict: bool = False) -> dict[str, Tensor]:
        """Evaluate selected factors on padded sequences, all tensors on the model's device.

        self [B,T,S], entities [B,T,K,E], entity_mask [B,T,K] (bool)
        candidate_factors [B,T,C,6] (long), candidate_entities [B,T,C]
        (-1 for nonpointer), candidate_mask [B,T,C] (bool), factors [B,T,6].
        Alternatively legal_factor_masks: six [B,T,F_k] bool tensors and
        pointer_map [B,T,F_target] long; full candidate tensors then omitted.
        Use the compact path for rollout storage/large GPU minibatches.
        Optional step_mask/reset_mask [B,T]. Padding does not advance RNN state.
        Carries differentiable state across T; initial_hidden may be detached
        explicitly at truncated BPTT boundaries.
        """
        x = batch["self"]
        if x.ndim != 3 or x.shape[-1] != self.schema["selfDim"] or x.shape[1] < 1:
            raise ValueError("Invalid self tensor shape")
        b, t, _ = x.shape
        k, e = self.schema["maxEntities"], self.schema["entityDim"]
        entities, entity_mask = batch["entities"], batch["entity_mask"].bool()
        factors = batch["factors"]
        step_mask = batch.get("step_mask", torch.ones((b, t), dtype=torch.bool, device=x.device)).bool()
        reset_mask = batch.get("reset_mask", torch.zeros_like(step_mask)).bool()
        initial = self.initial_hidden(b) if initial_hidden is None else initial_hidden
        if (
            entities.shape != (b, t, k, e) or entity_mask.shape != (b, t, k)
            or factors.shape != (b, t, 6)
            or step_mask.shape != (b, t) or reset_mask.shape != (b, t)
            or initial.shape != (b, self.hidden_size)
        ):
            raise ValueError("Invalid recurrent policy batch shapes")
        if strict and (
            not torch.isfinite(x).all().item() or not torch.isfinite(initial).all().item()
            or not torch.isfinite(entities.masked_fill(~entity_mask.unsqueeze(-1), 0)).all().item()
        ):
            raise ValueError("Invalid recurrent policy visible data")
        if "legal_factor_masks" in batch:
            masks, mapping = batch["legal_factor_masks"], batch["pointer_map"].long()
        else:
            candidates = batch["candidate_factors"]
            candidate_mask = batch["candidate_mask"].bool()
            pointers = batch["candidate_entities"].long()
            if (
                candidates.ndim != 4 or candidates.shape[:2] != (b, t) or candidates.shape[-1] != 6
                or candidates.shape[-2] < 1 or candidate_mask.shape != candidates.shape[:-1]
                or pointers.shape != candidate_mask.shape
            ):
                raise ValueError("Invalid full candidate tensor shapes")
            if strict and (
                torch.any(step_mask & ~candidate_mask.any(-1)).item()
                or torch.any(candidate_mask & ~step_mask.unsqueeze(-1)).item()
            ):
                raise ValueError("Invalid full candidate mask")
            masks, mapping = self.prefix_masks(candidates, candidate_mask, pointers, factors, step_mask, entity_mask, strict)
        fusion, rows = self.encode(x, entities, entity_mask)
        hidden, final = self.recurrence(fusion, initial, step_mask, reset_mask)
        value = self.dense("critic2", self.softsign(self.dense("critic1", hidden))).squeeze(-1)
        lp, entropy, factor_lp = self.evaluate_factors(
            hidden, rows, masks, mapping, factors, step_mask, entity_mask, strict
        )
        return {
            "log_prob": lp, "entropy": entropy, "factor_log_prob": factor_lp,
            "value": value * step_mask, "hidden": hidden, "next_hidden": final,
        }


def ppo_loss(
    result: dict[str, Tensor], old_log_prob: Tensor, advantage: Tensor, returns: Tensor,
    mask: Tensor, *, clip: float = 0.2, value_coefficient: float = 0.5,
    entropy_coefficient: float = 0.01, normalize_advantage: bool = True,
) -> tuple[Tensor, dict[str, Tensor]]:
    """Clipped PPO over complete recorded joint factor decisions, not per-factor ratios."""
    mask = mask.bool()
    count = mask.sum().clamp_min(1)

    def mean(x: Tensor) -> Tensor:
        return x.masked_fill(~mask, 0).sum() / count

    if normalize_advantage:
        center = mean(advantage)
        advantage = (advantage - center) / (mean((advantage - center).square()) + 1e-8).sqrt()
    log_ratio = (result["log_prob"] - old_log_prob).clamp(-40, 40)
    ratio = log_ratio.exp()
    actor = -mean(torch.minimum(ratio * advantage, ratio.clamp(1 - clip, 1 + clip) * advantage))
    value = 0.5 * mean((result["value"] - returns).square())
    entropy = mean(result["entropy"])
    loss = actor + value_coefficient * value - entropy_coefficient * entropy
    return loss, {
        "actor_loss": actor.detach(), "value_loss": value.detach(), "entropy": entropy.detach(),
        "approx_kl": mean(ratio - 1 - log_ratio).detach(),
        "clip_fraction": mean((ratio.sub(1).abs() > clip).float()).detach(),
    }


def seed_training(seed: int) -> None:
    random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def save_checkpoint(
    path: str | Path, model: TorchRecurrentPolicy, optimizer: torch.optim.Optimizer,
    metadata: dict[str, Any],
) -> None:
    """Save a trusted local training checkpoint. Deployment uses model.export(), never pickle."""
    torch.save({
        "schema": model.schema, "weights": model.weights.detach().cpu(),
        "optimizer": optimizer.state_dict(), "metadata": metadata,
        "python_random": random.getstate(), "torch_rng": torch.get_rng_state(),
        "cuda_rng": torch.cuda.get_rng_state_all() if torch.cuda.is_available() else [],
    }, path)


def load_checkpoint(
    path: str | Path, model: TorchRecurrentPolicy, optimizer: torch.optim.Optimizer,
) -> dict[str, Any]:
    """Resume only from a checkpoint created by our trusted training run."""
    data = torch.load(path, map_location="cpu", weights_only=False)
    if data["schema"] != model.schema or data["weights"].shape != model.weights.shape:
        raise ValueError("Checkpoint schema mismatch")
    if not torch.isfinite(data["weights"]).all().item():
        raise ValueError("Non-finite checkpoint")
    with torch.no_grad():
        model.weights.copy_(data["weights"].to(model.device))
    optimizer.load_state_dict(data["optimizer"])
    random.setstate(data["python_random"])
    torch.set_rng_state(data["torch_rng"])
    if torch.cuda.is_available() and data["cuda_rng"]:
        torch.cuda.set_rng_state_all(data["cuda_rng"])
    return data["metadata"]


def check_fixture(path: str, device: str, policy_class=TorchRecurrentPolicy) -> dict[str, Any]:
    """Run actual backend preflight; throws on parity, gradient or resume failure."""
    import json
    import tempfile
    import time

    torch.set_float32_matmul_precision("highest")
    torch.use_deterministic_algorithms(True)
    if device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA device unavailable")
    if torch.cuda.is_available():
        torch.backends.cuda.matmul.allow_tf32 = False
    seed_training(173)
    fixture = json.loads(Path(path).read_text(encoding="utf-8"))
    model = policy_class(fixture["model"], device=device)
    sequences = fixture["sequences"]
    b = len(sequences)
    t = max(len(s["steps"]) for s in sequences)
    c = max(len(step["candidates"]) for s in sequences for step in s["steps"])
    k, e, h, s = (
        model.schema["maxEntities"], model.schema["entityDim"],
        model.hidden_size, model.schema["selfDim"],
    )
    # Only fixture serialization uses Python loops. Training forward/backward
    # operates on padded batched tensors without Python per-row dispatch.
    batch = {
        "self": torch.zeros((b, t, s), dtype=torch.float32),
        "entities": torch.zeros((b, t, k, e), dtype=torch.float32),
        "entity_mask": torch.zeros((b, t, k), dtype=torch.bool),
        "candidate_factors": torch.full((b, t, c, 6), -1, dtype=torch.long),
        "candidate_mask": torch.zeros((b, t, c), dtype=torch.bool),
        "candidate_entities": torch.full((b, t, c), -1, dtype=torch.long),
        "factors": torch.zeros((b, t, 6), dtype=torch.long),
        "step_mask": torch.zeros((b, t), dtype=torch.bool),
    }
    expected = {
        "log_prob": torch.zeros((b, t), dtype=torch.float32),
        "entropy": torch.zeros((b, t), dtype=torch.float32),
        "value": torch.zeros((b, t), dtype=torch.float32),
        "hidden": torch.zeros((b, t, h), dtype=torch.float32),
    }
    coefficient = {name: torch.zeros((b, t), dtype=torch.float32) for name in ("log_prob", "entropy", "value")}
    initial = torch.tensor([seq["initial"] for seq in sequences], dtype=torch.float32)
    initial_expected = torch.tensor([seq["initialGradient"] for seq in sequences], dtype=torch.float32)
    for i, sequence in enumerate(sequences):
        previous = initial[i]
        for j, step in enumerate(sequence["steps"]):
            obs, ref = step["observation"], sequence["expected"][j]
            rows = step["candidates"]
            n = len(rows)
            batch["self"][i, j] = torch.tensor(obs["self"])
            batch["entities"][i, j] = torch.tensor(obs["entities"]).view(k, e)
            batch["entity_mask"][i, j] = torch.tensor(obs["mask"], dtype=torch.bool)
            batch["candidate_factors"][i, j, :n] = torch.tensor([row["factors"] for row in rows])
            batch["candidate_entities"][i, j, :n] = torch.tensor([row.get("entity", -1) for row in rows])
            batch["candidate_mask"][i, j, :n] = True
            batch["factors"][i, j] = torch.tensor(step["factors"])
            batch["step_mask"][i, j] = True
            expected["log_prob"][i, j] = ref["logProb"]
            expected["entropy"][i, j] = ref["entropy"]
            expected["value"][i, j] = ref["value"]
            previous = expected["hidden"][i, j] = torch.tensor(ref["hidden"])
            coefficient["log_prob"][i, j] = step["logProbGradient"]
            coefficient["entropy"][i, j] = step["entropyGradient"]
            coefficient["value"][i, j] = step["valueGradient"]
        expected["hidden"][i, len(sequence["steps"]):] = previous
    batch = {name: tensor.to(device) for name, tensor in batch.items()}
    expected = {name: tensor.to(device) for name, tensor in expected.items()}
    coefficient = {name: tensor.to(device) for name, tensor in coefficient.items()}
    initial = initial.to(device).requires_grad_(True)
    initial_expected = initial_expected.to(device)
    mask = batch["step_mask"]

    if device == "cuda":
        torch.cuda.synchronize()
    begin = time.perf_counter()
    result = model(batch, initial, strict=True)
    compact_masks, compact_pointer = model.prefix_masks(
        batch["candidate_factors"], batch["candidate_mask"], batch["candidate_entities"],
        batch["factors"], mask, batch["entity_mask"], strict=True
    )
    compact = {
        name: value for name, value in batch.items()
        if name not in ("candidate_factors", "candidate_mask", "candidate_entities")
    }
    compact["legal_factor_masks"] = compact_masks
    compact["pointer_map"] = compact_pointer
    with torch.no_grad():
        compact_result = model(compact, initial, strict=True)
        compact_error = max((result[name] - compact_result[name]).abs().max().item() for name in result if result[name].numel())
        if compact_error > 1e-7:
            raise AssertionError(f"Compact legal masks mismatch {compact_error}")
    objective = sum((result[name] * weight).sum() for name, weight in coefficient.items())
    objective.backward()
    if device == "cuda":
        torch.cuda.synchronize()
    elapsed = (time.perf_counter() - begin) * 1000

    errors = {}
    for key, reference in expected.items():
        errors[f"{key}_max_abs"] = (result[key] - reference).abs().max().item() if reference.numel() else 0.0
    errors["next_hidden_max_abs"] = (result["next_hidden"] - expected["hidden"][:, -1]).abs().max().item() if h else 0.0
    reference_grad = torch.tensor(fixture["gradient"], dtype=torch.float32, device=device)
    errors["weight_gradient_max_abs"] = (model.weights.grad - reference_grad).abs().max().item()
    errors["weight_gradient_relative_l2"] = (
        (model.weights.grad - reference_grad).norm() / reference_grad.norm().clamp_min(1e-10)
    ).item()
    errors["initial_gradient_max_abs"] = (initial.grad - initial_expected).abs().max().item() if h else 0.0
    for name, error in errors.items():
        tolerance = 3e-3 if name == "weight_gradient_relative_l2" else 3e-4
        if not math.isfinite(error) or error > tolerance:
            raise AssertionError(f"{name} {error} exceeds {tolerance}")

    ratio = (result["log_prob"].detach() - expected["log_prob"]).exp()[mask]
    ratio_error = (ratio - 1).abs().max().item()
    if ratio_error > 3e-4:
        raise AssertionError(f"Joint action PPO ratio mismatch: {ratio_error}")

    optimizer = torch.optim.Adam(model.parameters(), lr=3e-4)
    original = model.weights.detach().clone()
    optimizer.step()
    changed = (model.weights.detach() - original).abs().max().item()
    if not 0 < changed < 1:
        raise AssertionError("Optimizer did not update weights")
    advantages = torch.linspace(-1, 1, b * t, device=device).view(b, t) * mask
    returns = expected["value"] + advantages

    def update(net: TorchRecurrentPolicy, opt: torch.optim.Optimizer) -> dict[str, float]:
        opt.zero_grad(set_to_none=True)
        current = net(compact, initial.detach(), strict=True)
        loss, metrics = ppo_loss(current, expected["log_prob"], advantages, returns, mask)
        loss.backward()
        norm = torch.nn.utils.clip_grad_norm_(net.parameters(), max_norm=0.5)
        if not torch.isfinite(norm).item():
            raise AssertionError("Non-finite PPO gradient")
        opt.step()
        return {"loss": loss.item(), "gradient_norm": norm.item(), **{name: v.item() for name, v in metrics.items()}}

    with tempfile.TemporaryDirectory() as temp:
        checkpoint = Path(temp) / "trusted-checkpoint.pt"
        save_checkpoint(checkpoint, model, optimizer, {"update": 1, "seed": 173})
        first_random = random.random(), torch.rand(4).tolist(), torch.rand(4, device=device).cpu().tolist()
        first_metrics = update(model, optimizer)
        resumed = policy_class(fixture["model"], device=device)
        resumed_optimizer = torch.optim.Adam(resumed.parameters(), lr=3e-4)
        metadata = load_checkpoint(checkpoint, resumed, resumed_optimizer)
        second_random = random.random(), torch.rand(4).tolist(), torch.rand(4, device=device).cpu().tolist()
        if first_random != second_random or metadata != {"update": 1, "seed": 173}:
            raise AssertionError("Checkpoint random state or metadata mismatch")
        second_metrics = update(resumed, resumed_optimizer)
        resume_error = (resumed.weights.detach() - model.weights.detach()).abs().max().item()
        metrics_error = max(abs(first_metrics[key] - second_metrics[key]) for key in first_metrics)
        if resume_error > 1e-7 or metrics_error > 1e-7:
            raise AssertionError(f"Optimizer resume mismatch {resume_error} {metrics_error}")

    exported = policy_class(model.export(), device=device)
    if not torch.equal(exported.weights, model.weights):
        raise AssertionError("JSON weight layout round-trip mismatch")
    return {
        "device": device,
        "device_name": torch.cuda.get_device_name() if device == "cuda" else "CPU",
        "torch_version": torch.__version__,
        "architecture": fixture["model"].get("architecture", "entity-gru"),
        "model_parameters": model.parameter_count,
        "batch": b, "max_sequence": t, "candidate_capacity": c,
        "decisions": int(mask.sum().item()),
        "forward_backward_ms": elapsed,
        "errors": errors,
        "compact_mask_max_abs": compact_error,
        "ppo_ratio_max_error": ratio_error,
        "optimizer_update_max_abs": changed,
        "optimizer_resume_max_abs": resume_error,
        "optimizer_resume_metrics_max_abs": metrics_error,
        "ppo_metrics": first_metrics,
        "status": "passed",
    }


if __name__ == "__main__":
    import argparse
    import json

    parser = argparse.ArgumentParser(description="Test the PyTorch training boundary against the JS recurrent-policy fixture")
    parser.add_argument("--fixture", required=True)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    report = check_fixture(args.fixture, args.device)
    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))
