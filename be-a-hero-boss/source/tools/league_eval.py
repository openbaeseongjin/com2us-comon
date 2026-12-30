"""Compare one learner seat against a fixed schedule of full games from tick zero."""

import hashlib
import math
from pathlib import Path


def _fingerprints(paths):
    return {name: hashlib.sha256(Path(name).read_bytes()).hexdigest() for name in paths}


def _sign_test(deltas):
    """Exact one-sided binomial tail. Each independent seed contributes at most one sign."""
    better = sum(d > 0 for d in deltas)
    worse = sum(d < 0 for d in deltas)
    n = better + worse
    p = sum(math.comb(n, i) for i in range(better, n + 1)) / (1 << n)
    return better, worse, p


def _result(game, seat, ticks, match_id):
    if game.get("startTick", 0) != 0 or game.get("matchId", match_id) != match_id:
        raise ValueError("Evaluation must start at tick zero of the scheduled match")
    winner = game["winner"]
    if winner is not None and (type(winner) is not int or winner not in range(4)):
        raise ValueError("Invalid winner")
    if game["episodes"] or not game["initialHash"] or len(game["metrics"]) != 4:
        raise ValueError("Expected an evaluation of four seats without training data")
    if not 0 < game["ticks"] <= ticks or (winner is None and game["ticks"] != ticks):
        raise ValueError("Incomplete game")
    illegal = [m["illegal"] for m in game["metrics"]]
    if any(type(n) is not int or n < 0 for n in illegal):
        raise ValueError("Invalid input accounting")
    return {
        "wins": int(winner == seat),
        "timeouts": int(winner is None),
        "illegal": sum(illegal),
        "ticks": game["ticks"],
        **{
            k: game["metrics"][seat][k]
            for k in (
                "enteredField", "kills", "pickups", "weaponForges",
                "enteredCastle", "bossDamage", "falls",
            )
        },
    }


def evaluate(play, candidate, incumbent, opponents, seeds, ticks, directory, *, alpha=0.05):
    """Use fresh held-out seeds per attempt. Set alpha for the planned number of looks.

    play writes the per-game report to request["output"] and returns its decoded data.
    Cluster seats and opponent panels together: these observations share the same seed.
    Diagnostic matches below the evidence threshold can never authorize promotion.
    """
    seeds = list(seeds)
    if not seeds or any(type(s) is not int or not 0 <= s < 2**32 for s in seeds):
        raise ValueError("Expected uint32 evaluation seeds")
    if len(seeds) != len(set(seeds)):
        raise ValueError("Duplicate evaluation seed")
    if type(ticks) is not int or ticks < 1 or not 0 < alpha <= 0.05:
        raise ValueError("Invalid tick budget or significance threshold")
    panels = [[str(p) if p is not None else None for p in row] for row in opponents]
    if not panels or any(len(p) != 3 for p in panels):
        raise ValueError("Each opponent panel needs three seats")
    models = {"incumbent": str(incumbent), "candidate": str(candidate)}
    paths = set(models.values()) | {p for panel in panels for p in panel if p is not None}
    hashes = _fingerprints(sorted(paths))
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    totals = {name: {} for name in models}
    by_seed = []
    by_seat = [0] * 4
    by_opponent = [0] * len(panels)
    for seed in seeds:
        delta = 0
        for index, panel in enumerate(panels):
            for seat in range(4):
                pair = {}
                initial = None
                for name, path in models.items():
                    # Rotate the entire table, preserving relative opponent positions.
                    table = [path, *panel]
                    request = {
                        "matchId": f"league-eval-{seed}",
                        "seed": seed,
                        "models": table[-seat:] + table[:-seat],
                        "learn": [],
                        "ticks": ticks,
                        "output": str(directory / f"{seed}-{index}-{seat}-{name}.json"),
                    }
                    game = play(request)
                    result = _result(game, seat, ticks, request["matchId"])
                    if pair and game["initialHash"] != initial:
                        raise ValueError("Mismatched initial states in paired evaluation")
                    initial = game["initialHash"]
                    pair[name] = result["wins"]
                    for key, value in result.items():
                        totals[name][key] = totals[name].get(key, 0) + value
                diff = pair["candidate"] - pair["incumbent"]
                delta += diff
                by_seat[seat] += diff
                by_opponent[index] += diff
        by_seed.append(delta)
    if hashes != _fingerprints(hashes):
        raise ValueError("Model changed during evaluation")

    pairs = len(seeds) * len(panels) * 4
    for result in totals.values():
        result["winRate"] = result["wins"] / pairs
    better, worse, p = _sign_test(by_seed)
    failures = {
        "identicalModels": hashes[str(candidate)] == hashes[str(incumbent)],
        "tooFewSeeds": len(seeds) < 8,
        "timeout": any(r["timeouts"] for r in totals.values()),
        "illegal": any(r["illegal"] for r in totals.values()),
        "noWinGain": sum(by_seed) <= 0,
        "seatRegression": min(by_seat) < 0,
        "opponentRegression": min(by_opponent) < 0,
        "insufficientEvidence": p > alpha,
    }
    reasons = [key for key, failed in failures.items() if failed]
    return {
        "passed": not reasons,
        "reasons": reasons,
        "pairs": pairs,
        **totals,
        "seeds": seeds,
        "models": models,
        "opponents": panels,
        "sha256": hashes,
        "bySeed": by_seed,
        "bySeat": by_seat,
        "byOpponent": by_opponent,
        "betterSeeds": better,
        "worseSeeds": worse,
        "pValue": p,
        "alpha": alpha,
    }
