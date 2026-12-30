"""Differentiable FP32 counterpart of ContentPolicy and SpatialEncoder.

Each call processes one tick per game or a time-major packed BPTT window.
Variable-length games may drop out of a batch only at the tail. The game supplies conditional
legal sets *after* each recorded prefix, never inferred from the learner.
"""

import base64
import math
from copy import deepcopy

import torch
from torch import nn
from torch.nn import functional as F


def _weights(manifest, size):
    values = torch.tensor(manifest["weights"], dtype=torch.float32)
    if values.shape != (size,) or not torch.isfinite(values).all():
        raise ValueError("Invalid FP32 model weights")
    return nn.Parameter(values)


def _schema(manifest, field, architecture):
    if manifest.get("version") != 1 or manifest.get(field) != architecture:
        raise ValueError(f"Expected V1 {architecture}")
    for key, ids in manifest.items():
        if key.endswith("Ids") and (
            not isinstance(ids, list)
            or not all(isinstance(i, str) and i for i in ids)
            or len(set(ids)) != len(ids)
        ):
            raise ValueError(f"Invalid feature manifest {key}")
    return deepcopy({k: v for k, v in manifest.items() if k != "weights"})


def _export(module):
    if module is None:
        return None
    weights = module.weights.detach().cpu()
    if not torch.isfinite(weights).all():
        raise ValueError("Cannot export non-finite weights")
    return {**deepcopy(module.schema), "weights": weights.tolist()}


class SpatialEncoder(nn.Module):
    """Stride-two masked convolutions, mean/max and nine disjoint spatial bins."""

    def __init__(self, manifest):
        super().__init__()
        self.schema = _schema(manifest, "kind", "semantic-depthwise-stride2")
        self.height, self.width = manifest["height"], manifest["width"]
        self.channels = len(manifest["channelIds"])
        self.layers = []
        offset, channels = 0, self.channels
        for out in (manifest["hiddenChannels"], manifest["featureChannels"]):
            point = offset + 9 * channels
            bias = point + channels * out
            self.layers.append((channels, out, offset, point, bias))
            offset, channels = bias + out, out
        self.weights = _weights(manifest, offset)
        self.bin_channels = min(8, channels)
        self.context_size = channels * 2 + self.bin_channels * 9
        height, width = (self.height + 3) // 4, (self.width + 3) // 4
        y = torch.arange(height) * 3 // height
        x = torch.arange(width) * 3 // width
        bins = (3 * y[:, None] + x).flatten()
        self.register_buffer("bins", F.one_hot(bins, 9).float().T, persistent=False)

    def forward(self, rasters):
        b = len(rasters)
        if any(len(r["mask"]) != self.height * self.width for r in rasters):
            raise ValueError("Invalid raster mask shape")
        if "quarters" in rasters[0]:
            packed = bytearray()
            for raster in rasters:
                raw = base64.b64decode(raster["quarters"], validate=True)
                if len(raw) != self.height * self.width * self.channels:
                    raise ValueError("Invalid raster size")
                packed.extend(raw)
            data = torch.frombuffer(packed, dtype=torch.uint8).to(self.weights) * 0.25
        else:
            data = self.weights.new_tensor([r["cells"] for r in rasters])
        support = self.weights.new_tensor([r["mask"] for r in rasters])
        data = data.view(b, self.height, self.width, self.channels).permute(0, 3, 1, 2)
        support = support.view(b, 1, self.height, self.width)
        data = data.masked_fill(support == 0, 0)
        for channels, out, start, point, bias in self.layers:
            kernel = self.weights[start:point].view(3, 3, channels).permute(2, 0, 1)
            depth = F.conv2d(
                data, kernel[:, None], stride=2, padding=1, groups=channels
            )
            projection = self.weights[point:bias].view(out, channels, 1, 1)
            support = F.max_pool2d(support, 3, stride=2, padding=1)
            data = (
                F.softsign(F.conv2d(depth, projection, self.weights[bias : bias + out]))
                * support
            )

        cells, visible = data.flatten(2), support.flatten(2)
        count = visible.sum(2)
        mean = cells.sum(2) / count.clamp_min(1)
        maximum = cells.masked_fill(visible == 0, -torch.inf).max(2).values
        maximum = maximum.masked_fill(count == 0, 0)
        bin_counts = (self.bins * visible).sum(2, keepdim=True)
        bin_sums = self.bins @ cells[:, : self.bin_channels].transpose(1, 2)
        bins = bin_sums / bin_counts.clamp_min(1)
        return torch.cat((mean, maximum, bins.flatten(1)), dim=1)


def _log_distribution(scores, valid):
    # JS bounds relative logits at -80, but its categorical backward uses
    # the ordinary softmax derivative even for a clipped score.
    masked = scores.masked_fill(~valid, -torch.inf)
    floor = masked.detach().amax(1, keepdim=True) - 80
    bounded = scores + (floor - scores.detach()).clamp_min(0)
    return F.log_softmax(bounded.masked_fill(~valid, -torch.inf), dim=1)


def _gather(rows, indices):
    return rows.gather(1, indices.unsqueeze(-1).expand(-1, -1, rows.size(-1)))


class ContentModel(nn.Module):
    HEADS = ("intent", "target", "direction", "ability", "duration", "variant")

    def __init__(self, policy, global_encoder=None, local_encoder=None):
        super().__init__()
        self.schema = _schema(policy, "architecture", "ragged-content-gru")
        s, e, f, h = (
            policy[k] for k in ("selfWidth", "entityWidth", "fusionWidth", "hidden")
        )
        self.hidden_size = h
        self.token_width = len(policy["descriptorFeatureIds"])
        self.spatial_width = len(policy["spatialFeatureIds"])
        self.scale = 1 / math.sqrt(e)
        self.layers = {}
        offset = 0

        def layer(name, width, count, bias=True):
            nonlocal offset
            end = offset + width * count
            self.layers[name] = (offset, end, count, width)
            offset = end + (count if bias else 0)

        # Preserve the exact JS serialized order, including unused spatial
        # columns in structured-only checkpoints.
        layer("self1", len(policy["selfFeatureIds"]), s)
        layer("self2", s, s)
        layer("entity1", self.token_width, e)
        layer("entity2", e, e)
        layer("relation", 3 * e, e)
        layer("attention", s, e)
        layer("fusion1", s + e + self.spatial_width, f)
        layer("fusion2", f, h)
        for name in ("zi", "zh", "ri", "rh", "ni", "nh"):
            layer(name, h, h)
        sizes = {"intent": 16, "direction": 9, "duration": 3, "variant": 4}
        for name, size in sizes.items():
            layer(name, h, size)
        for name in ("intent", "direction", "duration"):
            layer(name + "Prefix", h, sizes[name], bias=False)
        for name in ("target", "ability"):
            layer(name + "Query", h, e)
            layer(name + "Prefix", e, h)
            layer(name + "None", e, 1, bias=False)
        layer("critic1", h, e)
        layer("critic2", e, 1)
        self.weights = _weights(policy, offset)
        if (global_encoder is None) != (local_encoder is None):
            raise ValueError("Expected both spatial encoders or neither")
        self.global_encoder = self.local_encoder = None
        if global_encoder is not None:
            self.global_encoder = SpatialEncoder(global_encoder)
            self.local_encoder = SpatialEncoder(local_encoder)
            if (
                self.global_encoder.context_size + self.local_encoder.context_size
                != self.spatial_width
            ):
                raise ValueError("Spatial encoder context mismatch")

    def export(self):
        return _export(self), _export(self.global_encoder), _export(self.local_encoder)

    def initial_hidden(self, batch_size):
        return self.weights.new_zeros(batch_size, self.hidden_size)

    def matrix(self, name):
        start, end, count, width = self.layers[name]
        return self.weights[start:end].view(count, width)

    def dense(self, name, x):
        _, end, count, _ = self.layers[name]
        return F.linear(x, self.matrix(name), self.weights[end : end + count])

    def _encode_pair(self, name, x):
        return F.softsign(self.dense(name + "2", F.softsign(self.dense(name + "1", x))))

    def _descriptors(self, observations, own):
        # Index 0 is a masked zero sentinel for absent relations. Preserve the
        # original storage indices for gathers and remap only attention order.
        batch = len(observations)
        length = 1 + max(len(o["mask"]) for o in observations)
        tokens = torch.zeros(batch, length, self.token_width, dtype=torch.float32)
        order = torch.zeros(batch, length, dtype=torch.long)
        links = torch.zeros(batch, length, 2, dtype=torch.long)
        indices = []
        for i, obs in enumerate(observations):
            n = len(obs["mask"])
            if len(obs["keys"]) != n or len(obs["links"]) != 2 * n:
                raise ValueError("Invalid descriptor layout")
            tokens[i, 1 : n + 1] = torch.as_tensor(
                obs["tokens"], dtype=torch.float32
            ).view(n, self.token_width)
            visible = {}
            for j, flag in enumerate(obs["mask"]):
                if flag == 0:
                    continue
                key = obs["keys"][j]
                if flag != 1 or not isinstance(key, str) or not key or key in visible:
                    raise ValueError("Invalid visible descriptor")
                visible[key] = j + 1
            ordered = sorted(visible, key=lambda key: key.encode("utf-16-be"))
            order[i, : len(ordered)] = torch.tensor(
                [visible[k] for k in ordered], dtype=torch.long
            )
            indices.append({None: 0, **visible})
            refs = []
            for k, ref in enumerate(obs["links"]):
                if not obs["mask"][k // 2]:
                    refs.append(0)
                    continue
                if not isinstance(ref, int) or not -1 <= ref < n:
                    raise ValueError("Invalid relation index")
                refs.append(ref + 1 if ref >= 0 and obs["mask"][ref] else 0)
            links[i, 1 : n + 1] = torch.tensor(refs, dtype=torch.long).view(n, 2)

        device = own.device
        order, links = order.to(device), links.to(device)
        mask = torch.tensor(
            [
                [0, *o["mask"], *([0] * (length - len(o["mask"]) - 1))]
                for o in observations
            ],
            device=device,
            dtype=torch.bool,
        )
        raw = tokens.to(device).masked_fill(~mask[:, :, None], 0)
        base = self._encode_pair("entity", raw).masked_fill(~mask[:, :, None], 0)
        linked = torch.cat(
            (base, _gather(base, links[:, :, 0]), _gather(base, links[:, :, 1])), dim=2
        )
        rows = base + F.softsign(self.dense("relation", linked))
        sorted_rows = _gather(rows, order).masked_fill((order == 0)[:, :, None], 0)
        query = self.dense("attention", own)
        scores = (query[:, None] * sorted_rows).sum(2) * self.scale
        valid = order != 0
        # A completely empty observation pools to zero without softmax(-inf).
        valid[:, 0] = True
        probabilities = _log_distribution(scores, valid).exp()
        pooled = (probabilities[:, :, None] * sorted_rows).sum(1)
        return rows, indices, pooled

    def _heads(self, steps, rows, indices, hidden):
        prefix = hidden
        entropy = log_prob = hidden.new_zeros(len(steps))
        logits = []
        for k, name in enumerate(self.HEADS):
            dynamic = k in (1, 3)
            legal = [step["legal"][k] for step in steps]
            width = max(map(len, legal))
            choices, selected = [], []
            for i, keys in enumerate(legal):
                if not keys or len(set(keys)) != len(keys):
                    raise ValueError("Empty or duplicate legal factors")
                if not dynamic:
                    size = self.layers[name][2]
                    if not all(type(key) is int and 0 <= key < size for key in keys):
                        raise ValueError(f"Invalid {name} factor")
                selected.append([keys.index(steps[i]["factors"][k])])
                ids = [indices[i][key] for key in keys] if dynamic else list(keys)
                choices.append(ids + [-1] * (width - len(ids)))
            ids = torch.tensor(choices, device=hidden.device, dtype=torch.long)
            chosen = torch.tensor(selected, device=hidden.device, dtype=torch.long)
            valid = ids != -1
            ids = ids.clamp_min(0)
            if dynamic:
                none = self.matrix(name + "None").expand(len(steps), 1, -1)
                descriptors = _gather(torch.cat((none, rows[:, 1:]), dim=1), ids)
                query = self.dense(name + "Query", prefix)
                scores = (descriptors * query[:, None]).sum(2) * self.scale
                descriptor = _gather(descriptors, chosen).squeeze(1)
                prefix = prefix + self.dense(name + "Prefix", descriptor)
            else:
                scores = self.dense(name, prefix).gather(1, ids)
                if k < 5:
                    selected_ids = ids.gather(1, chosen).squeeze(1)
                    prefix = prefix + F.embedding(
                        selected_ids, self.matrix(name + "Prefix")
                    )
            logits.append(scores.masked_fill(~valid, -torch.inf))
            lp = _log_distribution(scores, valid)
            log_prob = log_prob + lp.gather(1, chosen).squeeze(1)
            entropy = entropy - (lp.exp() * lp.masked_fill(~valid, 0)).sum(1)
        return {"logProb": log_prob, "entropy": entropy, "logits": logits}

    def forward(self, steps, hidden=None, *, batch_sizes=None):
        """Encode all real rows together. batch_sizes gives active games per tick."""

        if not steps or any(
            len(s["legal"]) != 6 or len(s["factors"]) != 6 for s in steps
        ):
            raise ValueError("Expected a batch of six-factor records")
        if batch_sizes is None:
            batch_sizes = [len(steps)]
        if (
            not batch_sizes
            or any(type(size) is not int or size < 1 for size in batch_sizes)
            or any(a < b for a, b in zip(batch_sizes, batch_sizes[1:]))
            or sum(batch_sizes) != len(steps)
        ):
            raise ValueError("Invalid packed sequence lengths")
        if hidden is None:
            hidden = self.initial_hidden(batch_sizes[0])
        if hidden.shape != (batch_sizes[0], self.hidden_size):
            raise ValueError("Invalid hidden state")
        observations = [step["observation"] for step in steps]
        own = self._encode_pair(
            "self", self.weights.new_tensor([o["self"] for o in observations])
        )
        rows, indices, pooled = self._descriptors(observations, own)
        if self.global_encoder is not None:
            global_ctx = self.global_encoder([s["global"] for s in steps])
            local_ctx = self.local_encoder([s["local"] for s in steps])
            spatial = torch.cat((global_ctx, local_ctx), dim=1)
        else:
            spatial = self.weights.new_zeros((len(steps), self.spatial_width))
        fused = self._encode_pair("fusion", torch.cat((own, pooled, spatial), dim=1))

        # JS gates the recurrent input before the candidate projection and
        # interpolates *toward* the proposal. torch.nn.GRU is not equivalent.
        # Only the hidden-to-hidden projections depend on earlier ticks.
        # Chunked views keep the time loop free of host/device transfers.
        inputs = [self.dense(gate, fused).split(batch_sizes) for gate in ("zi", "ri", "ni")]
        states = []
        for zi, ri, ni in zip(*inputs):
            hidden = hidden[: zi.size(0)]
            z = torch.sigmoid((zi + self.dense("zh", hidden)).clamp(-40, 40))
            r = torch.sigmoid((ri + self.dense("rh", hidden)).clamp(-40, 40))
            n = torch.tanh(ni + self.dense("nh", r * hidden))
            hidden = hidden + z * (n - hidden)
            states.append(hidden)
        state = torch.cat(states, dim=0) if len(states) > 1 else states[0]
        value = self.dense("critic2", F.softsign(self.dense("critic1", state))).squeeze(
            1
        )
        return {
            "hidden": state,
            "value": value,
            **self._heads(steps, rows, indices, state),
        }
