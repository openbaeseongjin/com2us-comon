"""Pair seat-rotated full games or repeated attack opportunities by checkpoint."""

import argparse
import json
from pathlib import Path


def compare(left, right):
    a, b = (json.loads(p.read_bytes()) for p in (left, right))
    for key in (
        "request",
        "replicas",
        "seed",
        "runTicks",
        "greedy",
        "opponents",
        "decisions",
    ):
        if a[key] != b[key]:
            raise ValueError(f"Unmatched {key}")
    if a["training"] or b["training"] or not a["episodes"]:
        raise ValueError("Expected nonempty evaluations")
    result = []
    for ea, eb in zip(a["episodes"], b["episodes"], strict=True):
        x, y = ea["metrics"], eb["metrics"]
        keys = ("seed", "seat", "id", "checkpointDigest", "replica", "skill")
        if any(x[k] != y[k] for k in keys):
            raise ValueError("Different start")
        if x["skill"] == "travel" and a["runTicks"] > 1000:
            # Entry into the field does not count as winning a race.
            fields = (
                "winner",
                "elapsedTicks",
                "firstEntry",
                "kills",
                "pickups",
                "firstForge",
                "weaponForges",
                "firstChallenge",
                "bossDamage",
                "falls",
                "illegal",
                "won",
            )
            result.append(
                {
                    "seed": x["seed"],
                    "seat": x["seat"],
                    "id": x["id"],
                    "checkpoint": x["checkpointDigest"],
                    "outcomes": [
                        {**{k: r[k] for k in fields}, "timeout": not ep["terminal"]}
                        for r, ep in ((x, ea), (y, eb))
                    ],
                }
            )
        elif x["skill"] == "encounter":
            result.append(
                [x["seat"], x["replica"], int(x["success"]), int(y["success"])]
            )
        else:
            raise ValueError("Expected full races or encounters")
    return {
        "models": [a["modelSha256"], b["modelSha256"]],
        "seed": a["seed"],
        "ticks": a["runTicks"],
        "paired": result,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--pair", nargs=2, type=Path, action="append", required=True)
    args = parser.parse_args()
    print(json.dumps([compare(*pair) for pair in args.pair], indent=2))
