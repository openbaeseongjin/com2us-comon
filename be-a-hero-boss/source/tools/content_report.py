"""Summarize paired V4 runs without counting absent skills as failures."""

import json
import sys
from pathlib import Path


def read(path):
    return json.loads(path.read_bytes())


def summarize(root):
    before, after, baseline = [
        read(root / f"{label}.json") for label in ("before", "after", "baseline")
    ]
    history = read(root / "history.json")
    for result in (after, baseline):
        if result["config"] != before["config"]:
            raise ValueError("Different evaluation configurations")
    if after["sha256"] != history[-1]["sha256"]:
        raise ValueError("Final snapshot not evaluated")
    skills = {}
    for rows in zip(*(r["metrics"] for r in (before, after, baseline)), strict=True):
        if len({(r["checkpointDigest"], r["seat"], r["skill"]) for r in rows}) != 1:
            raise ValueError("Mismatched evaluation cases")
        counter = skills.setdefault(rows[0]["skill"], [0, 0, 0, 0])
        counter[0] += 1
        for i, row in enumerate(rows, 1):
            counter[i] += int(row["success"])
    train = [r for step in history for r in step["metrics"]]
    return {
        "run": root.name,
        "policy": after["sha256"],
        "initial": before["sha256"],
        "decisions": sum(h["decisions"] for h in history),
        "ticks": sum(h["ticks"] for h in history),
        "maxDrift": max(h["maxDrift"] for h in history),
        "seconds": round(sum(h["seconds"] for h in history), 3),
        "learnerSeconds": round(sum(h["learner"] for h in history), 3),
        "illegal": sum(r["illegal"] for r in train + after["metrics"]),
        "skills": skills,
        "trainEvents": {
            key: sum(r[key] for r in train)
            for key in ("huntHits", "pickups", "forges", "weaponForges", "damageTaken")
        },
    }


if __name__ == "__main__":
    print(
        json.dumps(
            {
                "columns": ["cases", "before", "after", "incumbent"],
                "results": [summarize(Path(p)) for p in sys.argv[1:]],
            },
            indent=2,
        )
    )
