"""Verified auxiliary-return contract: no PyTorch or game state mutation."""
import math

CHANNELS = ["growth", "bossProgress"]


def auxiliary_returns(episode, bootstrap):
    if episode.get("auxiliaryChannels") != CHANNELS or episode.get("gamma", 1) != 1:
        raise ValueError("Expected undiscounted full-race auxiliary channels")
    if len(bootstrap) != len(CHANNELS) or not all(math.isfinite(v) for v in bootstrap):
        raise ValueError("Invalid auxiliary bootstrap")
    if episode["terminal"] and any(bootstrap):
        raise ValueError("Terminal auxiliary bootstrap must be zero")
    rows = [row["auxiliaryRewards"] for row in episode["steps"]]
    if not rows or any(len(r) != 2 or any(not 0 <= x <= 1 for x in r) for r in rows):
        raise ValueError("Invalid auxiliary reward")
    totals = [sum(row[i] for row in rows) for i in range(2)]
    if any(not 0 <= x <= 1 + 1e-8 for x in totals):
        raise ValueError("Auxiliary reward exceeded one per match")
    if len(episode["auxiliaryTotals"]) != 2 or any(not math.isclose(a,b,abs_tol=1e-8) for a,b in zip(totals,episode["auxiliaryTotals"])):
        raise ValueError("Per-match auxiliary totals disagree")
    future = [min(max(0, 1-v), max(0, b)) for v,b in zip(totals,bootstrap)]
    results = []
    for row in reversed(rows):
        future = [a+b for a,b in zip(row,future)]
        results.append(future)
    return list(reversed(results))
