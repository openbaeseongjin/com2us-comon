"""Compare one learner seat against a fixed schedule of full games from tick zero."""

import hashlib
import json
from pathlib import Path

from policy_training.evaluation import PairedRotation, PromotionGate


def _canonical(data):
    return json.dumps(data, allow_nan=False, separators=(",", ":"), sort_keys=True)


def _fingerprints(paths):
    return {name: hashlib.sha256(Path(name).read_bytes()).hexdigest() for name in paths}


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


def evaluate(
    play, candidate, incumbent, opponents, seeds, ticks, directory, *, alpha=0.05,
    early_reject=False,
):
    """Play from tick zero, rotating one learner through all four seats.

    Each seed is one statistical observation across all seats and panels.
    Early rejection never promotes and only uses irreversible failure conditions.
    """
    if type(ticks) is not int or ticks < 1 or type(early_reject) is not bool:
        raise ValueError("Invalid tick budget or early rejection setting")
    panels = [[str(p) if p is not None else None for p in row] for row in opponents]
    plan = PairedRotation(seeds, panels)
    if plan.seats != 4:
        raise ValueError("Each opponent panel needs three seats")
    gate = PromotionGate(plan, alpha)
    models = {"incumbent": str(incumbent), "candidate": str(candidate)}
    paths = set(models.values()) | {p for panel in panels for p in panel if p is not None}
    hashes = _fingerprints(sorted(paths))
    directory = Path(directory)
    if not directory.is_dir():
        directory.mkdir(parents=True, exist_ok=True)
    evidence = hashlib.sha256()
    totals = {name: {} for name in models}
    timeout = False
    futile = False
    for seed, index, seat, panel in plan.pairs():
        pair = {}
        initial = None
        for name, path in models.items():
            request = {
                "matchId": f"league-eval-{seed}",
                "seed": seed,
                "models": plan.lineup(path, panel, seat),
                "learn": [],
                "ticks": ticks,
                "output": str(directory / f"{seed}-{index}-{seat}-{name}.json"),
            }
            game = play(request)
            evidence.update((_canonical(game) + "\n").encode())
            result = _result(game, seat, ticks, request["matchId"])
            if pair and game["initialHash"] != initial:
                raise ValueError("Mismatched initial states in paired evaluation")
            initial = game["initialHash"]
            pair[name] = result["wins"]
            for key, value in result.items():
                totals[name][key] = totals[name].get(key, 0) + value
        gate.record(pair["candidate"] - pair["incumbent"])
        timeout = any(r["timeouts"] for r in totals.values())
        if early_reject and (timeout or gate.futile()):
            futile = not timeout
            break
    if hashes != _fingerprints(hashes):
        raise ValueError("Model changed during evaluation")

    vetoes = {
        "identicalModels": hashes[str(candidate)] == hashes[str(incumbent)],
        "timeout": timeout,
        "illegal": any(r["illegal"] for r in totals.values()),
        "unreachable": futile,
    }
    result = gate.verdict([name for name, failed in vetoes.items() if failed])
    for metrics in totals.values():
        metrics["winRate"] = metrics["wins"] / result["pairs"]
    return {
        **result,
        **totals,
        "earlyReject": early_reject,
        "plannedPairs": plan.total,
        "stoppedEarly": result["pairs"] < plan.total,
        "seeds": list(plan.seeds),
        "models": models,
        "opponents": panels,
        "sha256": hashes,
        "gamesHash": evidence.hexdigest(),
    }


def _portable(path, parts=2):
    # A run can be copied from a Windows PC to a Linux worker. Keep the
    # generation name and filename, never open an absolute path from a report.
    return None if path is None else "/".join(path.replace("\\", "/").split("/")[-parts:])


def _request_key(request):
    return _canonical({
        **request,
        "output": _portable(request["output"], 3),
        "models": [_portable(p) for p in request["models"]],
    })


def _verdict_key(report):
    hashes = {_portable(k): v for k, v in report["sha256"].items()}
    if len(hashes) != len(report["sha256"]):
        raise ValueError("Ambiguous model identities")
    return _canonical({
        **report,
        "models": {k: _portable(v) for k, v in report["models"].items()},
        "opponents": [[_portable(p) for p in row] for row in report["opponents"]],
        "sha256": hashes,
    })


def validate_verdict(
    verdict, candidate, incumbent, opponents, seeds, ticks, alpha, directory, *,
    early_reject=None,
):
    """Recompute from local per-game evidence only. Fail closed on incomplete runs."""
    if not Path(directory).is_dir():
        raise ValueError("Missing paired evaluation directory")

    def replay(request):
        file = Path(request["output"])
        saved = json.loads(file.with_suffix(".request.json").read_bytes())
        if _request_key(request) != _request_key(saved):
            raise ValueError(f"Wrong paired request for {file.name}")
        return json.loads(file.read_bytes())

    try:
        expected = evaluate(
            replay, candidate, incumbent, opponents, seeds, ticks, directory, alpha=alpha,
            early_reject=verdict["earlyReject"] if early_reject is None else early_reject,
        )
        if ticks < 5200:
            expected["passed"] = False
            expected["reasons"].append("shortDiagnostic")
        if "previousChampion" in verdict:
            expected["previousChampion"] = int(Path(incumbent).parent.name.removeprefix("g"))
        if _verdict_key(verdict) != _verdict_key(expected):
            raise ValueError("Evaluation differs from saved pairs or model fingerprints")
    except (OSError, AttributeError, KeyError, TypeError, IndexError) as exc:
        raise ValueError("Missing or invalid paired evidence") from exc
