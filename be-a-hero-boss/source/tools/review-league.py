"""Read completed generations only. Never import a learner or mutate the run."""
import argparse
import hashlib
import json
from pathlib import Path


def evidence(root, record, baseline):
    """Rebuild the comparison from paired games, never trust a saved pass bit."""
    from league_eval import validate_verdict
    from policy_training.evaluation import EvaluationSchedule

    n, config = record["generation"], record["config"]
    folder = root / f"g{n:06}"
    audit = json.loads((folder / "evaluation.json").read_bytes())
    if audit["previousChampion"] != baseline:
        raise ValueError("Unexpected opponent baseline")
    seeds, alpha = EvaluationSchedule.seeds(1 + n // config["evaluate_every"], config["seeds"])
    initial = root / "g000000" / "model.json"
    incumbent = root / f"g{baseline:06}" / "model.json"
    validate_verdict(audit, folder / "model.json", incumbent,
                     [[None] * 3, [initial, None, incumbent]], seeds, config["ticks"],
                     alpha, folder / "pairs", early_reject=True)
    return dict(generation=n, baseline=baseline, pairs=audit["pairs"],
                scheduled=audit["plannedPairs"], finishedEarly=audit["stoppedEarly"],
                wins=audit["candidate"]["wins"], prior=audit["incumbent"]["wins"],
                bySeat=audit["bySeat"], byOpponent=audit["byOpponent"],
                betterSeeds=audit["betterSeeds"], worseSeeds=audit["worseSeeds"],
                reasons=audit["reasons"], passed=audit["passed"])


def review(root):
    if (root / "active.json").exists():
        key = json.loads((root / "active.json").read_bytes())["run"]
        if len(key) != 64 or any(ch not in "0123456789abcdef" for ch in key):
            raise ValueError("Invalid active run")
        root = root / key
    totals = dict(races=0, selfPlay=0, timeouts=0, mixedWins=0, mixed=0,
                  seats=0, field=0, forged=0, challenged=0, bossDamage=0, falls=0)
    champion = 0
    returns = dict(win=0, loss=0, truncated=0)
    practice = {}
    checks = []
    parent = None
    pending = None
    folders = sorted(root.glob("g[0-9][0-9][0-9][0-9][0-9][0-9]"))
    if not folders:
        raise ValueError("No complete generations")
    for n, folder in enumerate(folders):
        record = json.loads((folder / "record.json").read_bytes())
        if n == 0:
            config = record["config"]
        if config != record["config"]:
            raise ValueError(f"Experiment settings changed at {folder.name}")
        with (folder / "model.json").open("rb") as model:
            if hashlib.file_digest(model, "sha256").hexdigest() != record["sha256"]:
                raise ValueError(f"Changed policy at {folder.name}")
        if (n != record["generation"] or record.get("parent") != parent
                or record["champion"] != champion or pending):
            raise ValueError(f"Broken generation chain at {folder.name}")
        parent = record["sha256"]
        if not n:
            continue
        race = record["race"]
        game = race["game"]
        learn = race["learn"]
        if game["startTick"] or any(m["illegal"] for m in game["metrics"]):
            raise ValueError("Invalid full match")
        totals["races"] += 1
        totals["timeouts"] += game["winner"] is None
        if len(learn) == 4:
            totals["selfPlay"] += 1
        else:
            totals["mixed"] += 1
            totals["mixedWins"] += game["winner"] in learn
        for seat in learn:
            m = game["metrics"][seat]
            outcome = "truncated" if game["winner"] is None else "win" if game["winner"] == seat else "loss"
            returns[outcome] += 1
            totals["seats"] += 1
            totals["field"] += m["enteredField"]
            totals["forged"] += m["weaponForges"] > 0
            totals["challenged"] += m["enteredCastle"]
            totals["bossDamage"] += m["bossDamage"]
            totals["falls"] += m["falls"]
        if "finishTrials" in record:
            trials = record["finishTrials"]
            drill = practice.setdefault("finishTrials", dict(games=0, winsByFocusSeat=0))
            for group in trials["wins"]:
                drill["games"] += len(group)
                drill["winsByFocusSeat"] += sum(group)
        if "task" in record:
            drill = practice.setdefault(record["task"], dict(games=0, skipped=0, winsByFocusSeat=0))
            if "practiceSkipped" in record:
                drill["skipped"] += 1
            else:
                exercise = record["practice"]["game"]
                drill["games"] += 1
                drill["winsByFocusSeat"] += (exercise["winner"] is not None
                                              and exercise["winner"] == exercise["curriculumSeat"])
        if n % record["config"]["evaluate_every"] == 0:
            verdict = folder / "evaluation.json"
            if not verdict.exists():
                pending = n
                continue
            audit = evidence(root, record, champion)
            checks.append(audit)
            if audit["passed"]:
                champion = n
    findings = []
    if not checks:
        findings.append("no_completed_evaluation")
    if not champion:
        findings.append("no_verified_improvement")
    if totals["timeouts"]:
        findings.append("unfinished_matches")
    if not totals["challenged"]:
        findings.append("no_boss_entry")
    elif not totals["bossDamage"]:
        findings.append("no_boss_damage")
    if totals["mixed"] and not totals["mixedWins"]:
        findings.append("no_mixed_training_win")
    if totals["seats"] and not returns["win"]:
        findings.append("no_winning_trajectory_from_tick_zero")
    return dict(champion=champion, training=totals, learnerOutcomes=returns,
                practiceOnly=practice, pending=pending,
                evaluations=checks, findings=findings)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("run", type=Path)
    print(json.dumps(review(parser.parse_args().run), indent=2))
