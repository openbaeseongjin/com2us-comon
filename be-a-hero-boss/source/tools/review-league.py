"""Read completed generations only. Never import a learner or mutate the run."""
import argparse
import json
from pathlib import Path


def review(root):
    if (root / "active.json").exists():
        key = json.loads((root / "active.json").read_bytes())["run"]
        if len(key) != 64 or any(ch not in "0123456789abcdef" for ch in key):
            raise ValueError("Invalid active run")
        root = root / key
    totals = dict(races=0, selfPlay=0, timeouts=0, mixedWins=0, mixed=0,
                  seats=0, field=0, forged=0, challenged=0, bossDamage=0, falls=0)
    champion = 0
    checks = []
    parent = None
    pending = None
    folders = sorted(root.glob("g[0-9][0-9][0-9][0-9][0-9][0-9]"))
    if not folders:
        raise ValueError("No complete generations")
    for n, folder in enumerate(folders):
        record = json.loads((folder / "record.json").read_bytes())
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
            totals["seats"] += 1
            totals["field"] += m["enteredField"]
            totals["forged"] += m["weaponForges"] > 0
            totals["challenged"] += m["enteredCastle"]
            totals["bossDamage"] += m["bossDamage"]
            totals["falls"] += m["falls"]
        if n % record["config"]["evaluate_every"] == 0:
            verdict = folder / "evaluation.json"
            if not verdict.exists():
                pending = n
                continue
            audit = json.loads(verdict.read_bytes())
            checks.append(dict(generation=n, baseline=champion, pairs=audit["pairs"],
                               wins=audit["candidate"]["wins"], prior=audit["incumbent"]["wins"],
                               reasons=audit["reasons"], passed=audit["passed"]))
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
    return dict(champion=champion, training=totals, pending=pending,
                evaluations=checks, findings=findings)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("run", type=Path)
    print(json.dumps(review(parser.parse_args().run), indent=2))
