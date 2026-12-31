"""Frozen recurrent-encoder, single-packet imitation probe (no runtime policy).

Uses real selected successful field spans only. The learned outputs are
conditional on an accepted single packet; no-command ticks are not idle labels.
Does not export a deployable controller or supply off-policy PPO targets.
"""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np

from manual_demo_bc import field_success_ticks, read_episode, verify_replay

BUTTONS = ("attackPressed", "heavyPressed", "heavyHeld", "parryPressed", "dodge", "jump", "aimBoss")
BINARY = [0, *range(5, 12)]
NAMES = ("moving", "moveX", "moveY", "headingSin", "headingCos", *BUTTONS)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Corpus:
    @staticmethod
    def read(projection, embedding, certificate, model_hash, self_feature_ids):
        rows, info = read_episode(projection, model_hash, "segment")
        cert = json.loads(certificate.read_bytes())
        if not verify_replay(info, cert) or not info["ownKillPickupForgeChain"]:
            raise ValueError("Expected verified own kill-pickup-forge demonstration")
        info["verifiedCommit"] = cert["verifierCommit"]
        features = json.loads(embedding.read_bytes())
        if (features["schema"] != "bearo-manual-control-embedding-v1"
                or features["modelSha256"] != model_hash
                or features["projectionSha256"] != sha(projection)
                or any(features[k] != info[k] for k in ("rawSha256", "matchId", "seed", "ticks"))):
            raise ValueError("Embedding/projection provenance mismatch")
        by_tick = {r["tick"]: r["hidden"] for r in features["rows"]}
        expected = {r["tick"] for r in rows if r["phase"] == "field" and r.get("controls", {}).get("singleInput") is not None}
        if set(by_tick) != expected or len(by_tick) != len(features["rows"]):
            raise ValueError("Incomplete or duplicate embedding")
        selected = field_success_ticks(rows)
        heading_cos, heading_sin = [self_feature_ids.index(k) for k in ("headingCos", "headingSin")]
        x, y, mask, current = [], [], [], []
        for r in rows:
            if r["tick"] not in selected or r["tick"] not in by_tick:
                continue
            packet = r["controls"]["singleInput"]
            move = np.asarray(packet["move"], dtype=np.float32)
            moving = float(np.linalg.norm(move) > 1e-6)
            heading = packet["headingVector"]
            y.append([moving, *move, *heading, *packet["buttons"]])
            mask.append([True, moving > 0, moving > 0, packet["headingPresent"], packet["headingPresent"], *([True] * 7)])
            x.append(by_tick[r["tick"]])
            # Game heading is atan2(target.x-h.x, h.y-target.y), with
            # world actor angle = heading - pi/2. This is a diagnostic
            # copy-current baseline, not a prescribed runtime action.
            own = r["observation"]["self"]
            current.append([own[heading_cos], -own[heading_sin]])
        x, y, mask = np.asarray(x), np.asarray(y), np.asarray(mask, dtype=bool)
        if (x.ndim != 2 or y.shape != (len(x), len(NAMES)) or mask.shape != y.shape
                or not np.isfinite(x).all() or not np.isfinite(y).all()
                or np.any(np.abs(y[:, 1:5]) > 1.00001)):
            raise ValueError("Invalid control targets")
        current = np.asarray(current)
        if current.shape != (len(x), 2) or not np.isfinite(current).all():
            raise ValueError("Invalid current orientation")
        return x, y, mask, current, info

    @staticmethod
    def compatible(a, b):
        if any(a[k] == b[k] for k in ("seed", "runId", "rawSha256")):
            raise ValueError("Split whole independent episodes")
        if ({k: v for k, v in a["product"].items() if k != "build"}
                != {k: v for k, v in b["product"].items() if k != "build"}
                or a["verifiedCommit"] != b["verifiedCommit"]):
            raise ValueError("Different verified game/engine identity")


class Probe:
    """Small train-only MLP; support-aware BCE and masked vector MSE."""
    def __init__(self, x, y, mask, seed=17, width=16, class_balanced=False):
        self.mean = x.mean(0)
        self.scale = np.maximum(x.std(0), 0.05)
        self.support = mask.sum(0) >= 10
        for j in BINARY:
            n = mask[:, j].sum()
            pos = y[mask[:, j], j].sum()
            self.support[j] = pos >= 5 and n - pos >= 5
        self.mask = mask & self.support
        self.count = np.maximum(self.mask.sum(0), 1)
        self.loss_weight = self.mask.astype(float)
        if class_balanced:
            for j in BINARY:
                if self.support[j]:
                    pos = (y[:, j] * self.mask[:, j]).sum()
                    neg = self.count[j] - pos
                    self.loss_weight[:, j] *= np.where(y[:, j] == 1, self.count[j]/(2*pos), self.count[j]/(2*neg))
        self.prior = np.divide((y * mask).sum(0), mask.sum(0), out=np.zeros(y.shape[1]), where=mask.sum(0) > 0)
        rng = np.random.default_rng(seed)
        self.params = [rng.normal(0, 1 / np.sqrt(x.shape[1]), (x.shape[1], width)), np.zeros(width),
                       rng.normal(0, 0.1, (width, y.shape[1])), np.zeros(y.shape[1])]
        # Initialize binary output bias to train-set prior rather than giving
        # imbalanced outputs a trivial advantage over the prior baseline.
        prior = np.clip(self.prior[BINARY], .01, .99)
        self.params[3][BINARY] = 0 if class_balanced else np.log(prior / (1-prior))
        self.params[3][1:5] = self.prior[1:5]

    def forward(self, x):
        w1, b1, w2, b2 = self.params
        z = (x - self.mean) / self.scale
        h = np.tanh(z @ w1 + b1)
        out = h @ w2 + b2
        p = out.copy()
        p[:, BINARY] = 1.0 / (1.0 + np.exp(-np.clip(out[:, BINARY], -40, 40)))
        return z, h, p

    def fit(self, x, y, epochs=50):
        # Fixed small budget; held-out episode is never used for updates or
        # model selection. Output mask is determined only by train support.
        m = [np.zeros_like(p) for p in self.params]
        v = [np.zeros_like(p) for p in self.params]
        for t in range(1, epochs+1):
            z, h, p = self.forward(x)
            d = (p - y) * self.loss_weight / self.count / max(1, self.support.sum())
            d[:, 1:5] *= 2
            dh = (d @ self.params[2].T) * (1-h*h)
            grads = [z.T @ dh, dh.sum(0), h.T @ d, d.sum(0)]
            for k, grad in enumerate(grads):
                if not np.isfinite(grad).all():
                    raise ValueError("Non-finite probe gradient")
                m[k] = .9*m[k] + .1*grad
                v[k] = .999*v[k] + .001*grad*grad
                self.params[k] -= .003*(m[k]/(1-.9**t))/(np.sqrt(v[k]/(1-.999**t))+1e-8)

    @staticmethod
    def score(prediction, y, mask, support):
        metrics = {}
        for j in BINARY:
            if not support[j]:
                continue
            selected = mask[:, j]
            expected = y[selected, j]
            if not len(expected):
                continue
            p = np.clip(prediction[selected, j], 1e-6, 1-1e-6)
            positive = expected == 1
            decision = p >= .5
            # Group tied scores so the constant-prior AP is exactly prevalence.
            order = np.argsort(-p, kind="stable")
            pp, sorted_rank = positive[order], p[order]
            n_pos = int(positive.sum())
            ap = None
            if n_pos:
                boundaries = np.where(np.r_[sorted_rank[1:] != sorted_rank[:-1], True])[0]
                tp = pp.cumsum()[boundaries]
                ap = float((np.diff(np.r_[0, tp])/n_pos * tp/(boundaries+1)).sum())
            metrics[NAMES[j]] = {
                "n": len(p), "positive": n_pos, "averagePrecision": ap,
                "logloss": float(-(expected*np.log(p)+(1-expected)*np.log(1-p)).mean()),
                "recall": float((decision & positive).sum()/positive.sum()) if positive.any() else None,
                "falsePositiveRate": float((decision & ~positive).sum()/(~positive).sum()) if (~positive).any() else None,
            }
        for name, cols in (("moveVector", [1, 2]), ("headingVector", [3, 4])):
            if not all(support[cols]):
                continue
            selected = mask[:, cols].all(1)
            if not selected.any():
                continue
            p, actual = prediction[selected][:, cols], y[selected][:, cols]
            cos = (p*actual).sum(1)/np.maximum(np.linalg.norm(p, axis=1)*np.linalg.norm(actual, axis=1), 1e-9)
            metrics[name] = {"n": int(selected.sum()), "mse": float(((p-actual)**2).mean()),
                             "angularErrorDegrees": float(np.degrees(np.arccos(np.clip(cos,-1,1))).mean())}
        return metrics

    def evaluate(self, x, y, mask):
        return {
            "neural": self.score(self.forward(x)[2], y, mask, self.support),
            "trainPrior": self.score(np.broadcast_to(self.prior, y.shape), y, mask, self.support),
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--train", type=Path, nargs=3, required=True)
    parser.add_argument("--validation", type=Path, nargs=3, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    model_hash = sha(args.model)
    feature_ids = json.loads(args.model.read_bytes())["policy"]["selfFeatureIds"]
    x, y, mask, current, train = Corpus.read(*args.train, model_hash, feature_ids)
    xv, yv, mv, current_v, valid = Corpus.read(*args.validation, model_hash, feature_ids)
    Corpus.compatible(train, valid)
    probe = Probe(x, y, mask)
    pre = probe.evaluate(xv, yv, mv)
    probe.fit(x, y)
    balanced = Probe(x, y, mask, class_balanced=True)
    balanced.fit(x, y)
    # A constant training prior is too weak for a control that often just
    # retains the last orientation. Measure a causal observable baseline and
    # the actual heading-change subset, without future features.
    def heading_check(prediction, target, mask, previous):
        actual = target[:, 3:5]
        support = mask[:, 3:5].all(1) & (np.linalg.norm(previous, axis=1) > 0.9)
        def error(p):
            cos = (p*actual).sum(1)/np.maximum(np.linalg.norm(p, axis=1)*np.linalg.norm(actual, axis=1),1e-9)
            return np.degrees(np.arccos(np.clip(cos,-1,1)))
        copy_error = error(previous)
        predicted_error = error(prediction[:,3:5])
        turns = support & (copy_error > 15)
        return {"n": int(support.sum()), "turnsOver15": int(turns.sum()),
                "copyCurrentDeg": float(copy_error[support].mean()) if support.any() else None,
                "probeDeg": float(predicted_error[support].mean()) if support.any() else None,
                "copyCurrentTurnDeg": float(copy_error[turns].mean()) if turns.any() else None,
                "probeTurnDeg": float(predicted_error[turns].mean()) if turns.any() else None}
    report = {
        "schema": "bearo-raw-control-probe-v1",
        "modelSha256": model_hash,
        "train": {"matchId": train["matchId"], "seed": train["seed"], "rows": len(x)},
        "validation": {"matchId": valid["matchId"], "seed": valid["seed"], "rows": len(xv)},
        "network": [x.shape[1], 16, 12],
        "trainPositive": {NAMES[j]: int(y[:, j].sum()) for j in BINARY},
        "supported": {n: bool(s) for n, s in zip(NAMES, probe.support)},
        "epochs": 50, "preValidation": pre,
        "headingControlBaseline": {
            "train": heading_check(probe.forward(x)[2], y, mask, current),
            "validation": heading_check(probe.forward(xv)[2], yv, mv, current_v),
        },
        "postTrain": probe.evaluate(x, y, mask),
        "postValidation": probe.evaluate(xv, yv, mv),
        "classBalancedAblation": {"postTrain": balanced.evaluate(x, y, mask),
                                  "postValidation": balanced.evaluate(xv, yv, mv)},
        "checkpoint": {"params": [p.tolist() for p in probe.params], "mean": probe.mean.tolist(),
                       "scale": probe.scale.tolist(), "support": probe.support.tolist()},
        "balancedCheckpoint": {"params": [p.tolist() for p in balanced.params],
                               "mean": balanced.mean.tolist(), "scale": balanced.scale.tolist(),
                               "support": balanced.support.tolist()},
        "promotionEligible": False,
    }
    with args.report.open("x", encoding="utf8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
    print(json.dumps({k: v for k, v in report.items() if k not in ("checkpoint", "balancedCheckpoint")}, indent=2))


if __name__ == "__main__":
    main()
