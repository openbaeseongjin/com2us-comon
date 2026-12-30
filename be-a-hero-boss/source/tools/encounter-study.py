"""Isolate action duration from actual learning. Never authorizes promotion.

Only the focus seat changes at test time. The other three seats are fixed.
All starts are genuine snapshots; evaluation draws never enter the learner.
"""
import argparse
import random
import tempfile
from collections import Counter
from pathlib import Path

from league import init, inference, play, rules, warm_start, write
from league_data import trajectories
from encounter_evidence import Evidence
from policy_training.checkpoint import GenerationStore
from policy_training.ppo import RecurrentPPO


def describe(rows):
    counts = Counter()
    for row in rows:
        m = row["focus"]
        counts.update(dict(
            games=1, hit=int(m["huntHits"] > 0), repeat=int(m["sameTargetHit"]),
            kill=int(m["kills"] > 0), hits=m["huntHits"], kills=m["kills"],
            damage=m["huntDamage"], pickups=m["pickups"], deaths=m["falls"],
            decisions=m["decisions"],
        ))
    return dict(counts)


def trial(scratch, label, model, opponent, seed, seat, index, training, evidence=None):
    output = scratch / f"{label}.json"
    models = [str(opponent)] * 4
    models[seat] = str(model)
    q = dict(matchId=f"study-{'train' if training else 'test'}-{seed}",
             models=models, seed=seed, learn=[seat]+[i for i in range(4) if i != seat],
             curriculum="encounter", captureIndex=index, captureTicks=280,
             focusOnly=True, stream=True, shaping=training, ticks=160, gamma=1,
             output=str(output))
    if training and evidence is not None:
        raise ValueError("Training cannot replay saved diagnostics")
    game = play(q) if training else evidence.run(label, q, play)
    if game.get("unavailable"):
        return None, None
    if game["curriculumSeat"] != seat or any(m["illegal"] for m in game["metrics"]):
        raise ValueError("Invalid rollout")
    data = dict(seed=seed, seat=seat, index=index, initial=game["initialHash"],
                tick=game["startTick"], start=game["encounterStart"],
                focus=game["metrics"][seat])
    if not training:
        return data, None
    ep, = trajectories(game, [seat])
    return data, ep


def options(model):
    return dict(inference(model), combatOptions=True)


def run(base, out, rounds, device):
    seed = 135
    model, optimizer = init(seed, device)
    warm_start(model, base)
    store = GenerationStore(out)
    config = dict(rules=rules(), source=store.digest(base), seed=seed, device=device)
    history = list(store.generations())
    if not history:
        with tempfile.TemporaryDirectory(dir=out) as tmp:
            history.append(store.commit(Path(tmp), model, optimizer, options(model),
                                        dict(config=config, generation=0)))
    if any(entry["config"] != config for entry in history):
        raise ValueError("Study configuration changed")
    store.restore(len(history)-1, model, optimizer, options)
    trainer = RecurrentPPO(model, optimizer)
    for n in range(len(history), rounds+1):
        rng = random.Random(f"encounters-{seed}-{n}")
        rows, episodes = [], []
        with tempfile.TemporaryDirectory() as tmp:
            for seat in range(4):
                idx = (n-1+seat) % 4
                row, ep = trial(Path(tmp), str(seat), store.policy(n-1), base,
                                rng.randrange(1, 2**31), seat, idx, True)
                if row is not None:
                    rows.append(row)
                    episodes.append(ep)
        if len(rows) != 4:
            raise ValueError("Missing practice seats")
        update = trainer.update(episodes, 4, rng.randrange(2**31))
        with tempfile.TemporaryDirectory(dir=out) as tmp:
            history.append(store.commit(Path(tmp), model, optimizer, options(model), dict(
                generation=n, config=config, parent=history[-1]["sha256"],
                episodes=rows, update=update)))
        print("Train", n, describe(rows), update["maxDrift"], flush=True)
    evaluate(base, store, rounds, history)


def evaluate(base, store, n, history):
    sides = {"prior": base, "options": store.policy(0), "trained": store.policy(n)}
    results = {side: [] for side in sides}
    evidence = Evidence(store.root / f"probes-{n}", {str(p):store.digest(p) for p in sides.values()}, rules())
    known = {r["start"]["positionHash"] for g in history[1:] for r in g["episodes"]}
    tests = set()
    for i in range(12):
        seed, seat = 170003103+i, i % 4
        with tempfile.TemporaryDirectory() as tmp:
            for side, model in sides.items():
                row, _ = trial(Path(tmp), f"{i}-{side}", model, base, seed, seat, 4 + i//4, False, evidence)
                if row is None:
                    raise ValueError("Missing comparison")
                if side == "prior":
                    initial = row["initial"]
                    tests.add(row["start"]["positionHash"])
                if row["initial"] != initial:
                    raise ValueError("Unmatched starts")
                results[side].append(row)
        print("Probe", i, [results[s][-1]["focus"]["kills"] for s in sides], flush=True)
    summary = {s: describe(rows) for s, rows in results.items()}
    report = dict(summary=summary, overlap=len(known & tests), trainingPositions=len(known),
                  testPositions=len(tests), results=results,
                  models={s: store.digest(p) for s,p in sides.items()})
    print("Comparison",summary,"start overlap",report["overlap"],"of",len(tests),flush=True)
    write(store.root/"comparison.json",report)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("base",type=Path)
    ap.add_argument("out",type=Path)
    ap.add_argument("--rounds", type=int, default=12)
    ap.add_argument("--device", choices=["cpu","cuda"], default="cuda")
    args = ap.parse_args()
    if args.rounds < 1:
        ap.error("positive round count required")
    run(args.base,args.out,args.rounds,args.device)
