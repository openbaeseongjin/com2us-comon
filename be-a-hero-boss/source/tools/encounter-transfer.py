"""Paired tick-zero diagnostic, never a substitute for a promotion test."""
import argparse
from collections import Counter
from pathlib import Path

from league import play, read, write, rules
from encounter_evidence import Evidence
from policy_training.checkpoint import GenerationStore
from policy_training.evaluation import PairedRotation


def transfer(base, study):
    store = GenerationStore(study)
    controls = read(study / "comparison.json")
    records = list(store.generations())
    models = dict(prior=base, options=store.policy(0),
                  trained=store.policy(records[-1]["generation"]))
    if controls["models"] != {name: store.digest(p) for name,p in models.items()}:
        raise ValueError("The study model changed after comparison")
    # Never select games based on whether the policy has entered the field.
    plan = PairedRotation([910203741, 910203742, 910203743, 910203744], [[None]*3])
    directory = study / "transfer"
    directory.mkdir(exist_ok=True)
    cache = Evidence(directory / "complete", {str(p):store.digest(p) for p in models.values()}, rules())
    totals = {name: Counter() for name in models}
    checks = []
    for seed, _, seat, panel in plan.pairs():
        initial = None
        row = {"seed": seed, "seat": seat}
        for name, path in models.items():
            output = directory / f"{seed}-{seat}-{name}.json"
            request = dict(matchId=f"transfer-{seed}", seed=seed,
                           models=plan.lineup(str(path), panel, seat), learn=[],
                           ticks=5200, output=str(output))
            game = cache.run(output.stem, request, play)
            if (game["episodes"] or game["startTick"] or game["matchId"] != request["matchId"]
                    or any(m["illegal"] for m in game["metrics"])
                    or (game["winner"] is None and game["ticks"] != request["ticks"])):
                raise ValueError("Invalid transfer race")
            if initial is None:
                initial = game["initialHash"]
            if initial != game["initialHash"]:
                raise ValueError("Mismatched world")
            m = game["metrics"][seat]
            row[name] = dict(won=game["winner"] == seat, timeout=game["winner"] is None,
                             hit=m["huntHits"] > 0, repeat=m["sameTargetHit"],
                             kill=m["kills"] > 0, kills=m["kills"], hitCount=m["huntHits"],
                             pickups=m["pickups"], weapon=m["weaponForges"] > 0,
                             castle=m["enteredCastle"], bossDamage=m["bossDamage"],
                             falls=m["falls"], field=m["enteredField"])
            totals[name].update(row[name])
        checks.append(row)
        print("Transfer", len(checks), [(k,row[k]["repeat"],row[k]["kills"],row[k]["won"])
                                       for k in models], flush=True)
        write(study / "transfer.json", dict(models=controls["models"], rows=checks,
              totals=totals, complete=len(checks)==plan.total, promotionEligible=False))
    print("Tick zero", totals, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    parser.add_argument("study", type=Path)
    args = parser.parse_args()
    transfer(args.base, args.study)
