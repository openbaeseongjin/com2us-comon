"""Run from source with python -B tools/league.py RUN --generations N.

A generation is an on-policy batch, not a claim of improvement. Only paired
games from tick zero can change the champion. No replay labels are accepted.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import random
import shutil
import subprocess
import tempfile

from league_data import trajectories
from league_eval import evaluate
from league_ppo import init, export, update
import torch

SOURCE = Path(__file__).resolve().parents[1]
SEATS = list(range(4))
HORIZON = 5200


def digest(path):
    with open(path, "rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def rules():
    files = [*SOURCE.glob("src/sim/**/*.js"), *SOURCE.glob("src/session/*.js"),
             *SOURCE.glob("tools/league*.py"), *SOURCE.glob("tools/league*.mjs"),
             SOURCE / "tools/content_model.py", SOURCE / "tools/content-record.mjs",
             SOURCE / "tools/evaluate-policy-skills.mjs", SOURCE / "gamekit.lock.json"]
    h = hashlib.sha256()
    for p in sorted(files):
        h.update(p.relative_to(SOURCE).as_posix().encode())
        h.update(p.read_bytes().replace(b"\r\n", b"\n"))
    return h.hexdigest()


def write(path, value):
    tmp = path.with_suffix(path.suffix + ".part")
    tmp.write_text(json.dumps(value, allow_nan=False, separators=(",", ":")), encoding="utf8")
    tmp.replace(path)


def read(path):
    return json.loads(path.read_bytes())


def play(q):
    output = Path(q["output"])
    request = output.with_suffix(".request.json")
    write(request, q)
    subprocess.run(["node", "tools/league-game.mjs", request], cwd=SOURCE, check=True)
    return read(output)


def policy(root, generation):
    folder = root / f"g{generation:06}"
    path = folder / "model.json"
    if digest(path) != read(folder / "record.json")["sha256"]:
        raise ValueError(f"Modified model {path}")
    return str(path)


def save(folder, model, optimizer, entry):
    write(folder / "model.json", export(model))
    torch.save({"model": model.state_dict(), "optimizer": optimizer.state_dict()}, folder / "state.pt")
    entry.update(sha256=digest(folder / "model.json"), stateHash=digest(folder / "state.pt"))
    write(folder / "record.json", entry)
    folder.rename(folder.parent / f"g{entry['generation']:06}")


def restore(root, model, optimizer, config):
    # A directory becomes visible only when the model, optimizer and report all exist.
    folders = sorted(root.glob("g[0-9][0-9][0-9][0-9][0-9][0-9]"))
    if not folders:
        with tempfile.TemporaryDirectory(dir=root, ignore_cleanup_errors=True) as name:
            save(Path(name), model, optimizer, dict(generation=0, champion=0, config=config))
        folders = [root / "g000000"]
    folder = folders[-1]
    record = read(folder / "record.json")
    n = record["generation"]
    if record["config"] != config or n != len(folders)-1:
        raise ValueError("Experiment settings, code or generation sequence changed; use a new run")
    path = policy(root, n)
    if digest(folder / "state.pt") != record["stateHash"]:
        raise ValueError("Modified training checkpoint")
    state = torch.load(folder / "state.pt", weights_only=True, map_location="cpu")
    model.load_state_dict(state["model"])
    optimizer.load_state_dict(state["optimizer"])
    if export(model) != read(Path(path)):
        raise ValueError("Model differs from the behavior checkpoint")
    return record


def lineup(root, n, champion, rng):
    # Rotate current self-play, historic policies and fixed opponents.
    current = policy(root, n - 1)
    old = policy(root, rng.randrange(max(1, n - 1)))
    mode = (n - 1) % 4
    slots = [
        [(current, True)] * 2 + [(None, False)] * 2,
        [(current, True)] * 4,
        [(current, True)] * 2 + [(old, False), (None, False)],
        [(current, True), (old, False), (policy(root, champion), False), (None, False)],
    ][mode]
    rng.shuffle(slots)
    return [m for m, _ in slots], [i for i, (_, active) in enumerate(slots) if active]


def practice(n, level, recovery):
    # Practice never replaces the full race. Increase the distance to victory
    # after a successful finish. Repeat real failures with fresh action draws.
    if n % 3 == 0 and recovery:
        return dict(curriculum="recovery", recoveryFile=str(recovery), ticks=160, shaping=True)
    if n % 2:
        before = min(640, 32 * 2**level)
        return dict(curriculum="finish", beforeWin=before, ticks=before + 96)
    return dict(curriculum="encounter", ticks=96, captureTicks=200, shaping=True)


def train(root, previous, model, optimizer, config, folder):
    n = previous["generation"] + 1
    rng = random.Random(f"train-{config['seed']}-{n}")
    champion = previous["champion"]
    current = policy(root, n-1)
    models, learn = lineup(root, n, champion, rng)
    record = dict(generation=n, champion=champion, config=config, parent=previous["sha256"])
    episodes = []
    level = previous.get("level", 0)
    with tempfile.TemporaryDirectory(dir=root) as scratch:
        def collect(label, models, learn, **extra):
            q = dict(matchId=f"league-train-{config['seed']}-{n}-{label}",
                     models=models, learn=learn, seed=rng.randrange(1, 2**31),
                     output=str(Path(scratch) / (label + ".json")),
                     stream=True, gamma=1, **extra)
            print("Playing", n, label, q["seed"], flush=True)
            game = play(q)
            episodes.extend(trajectories(game, learn))
            game.pop("episodes")
            record[label] = dict(game=game, seed=q["seed"], learn=learn,
                                 models=[Path(m).parent.name if m else None for m in models])
            print(label, game["ticks"] - game["startTick"], "winner", game["winner"], flush=True)
            return game

        recovery = folder / "recovery.bin"
        race = collect("race", models, learn, ticks=config["ticks"],
                       saveRecovery=str(recovery), revisitTicks=96)
        if race.get("recovery"):
            race["recovery"]["file"] = recovery.name
        if config["practice"]:
            spec = practice(n, level, recovery if recovery.exists() else None)
            game = collect("practice", [current]*4, SEATS, **spec)
            record["task"] = spec["curriculum"]
            if record["task"] == "finish":
                level = max(0, min(4, level + (1 if game["winner"] == game["curriculumSeat"] else -1)))
        record["level"] = level
        record["update"] = update(model, optimizer, episodes, config["epochs"], rng.randrange(2**31))
    print("Update", n, record["update"], flush=True)
    return record


def check(root, record):
    """Only fresh, full, paired wins against both opponent panels count."""
    n = record["generation"]
    config = record["config"]
    every = config["evaluate_every"]
    if not n or n % every:
        return record
    folder = root / f"g{n:06}"
    verdict = folder / "evaluation.json"
    if not verdict.exists():
        candidate = policy(root, n)
        incumbent = policy(root, record["champion"])
        initial = policy(root, 0)
        look = n // every
        # Disjoint positive 32-bit policy seeds; training uses the lower half.
        count = config["seeds"]
        first = 2**31 + (look-1)*count
        seeds = list(range(first, first+count))
        panels = [[None]*3, [initial, None, incumbent]]
        # Reuse a completed pair member on restart only with identical inputs.
        def cached(q):
            path = Path(q["output"])
            if path.exists() and path.with_suffix(".request.json").exists():
                if read(path.with_suffix(".request.json")) == q:
                    try:
                        return read(path)
                    except json.JSONDecodeError:
                        pass
            return play(q)

        result = evaluate(cached, candidate, incumbent, panels, seeds,
                          config["ticks"], folder / "pairs", alpha=0.05/(look*(look+1)))
        if config["ticks"] < HORIZON:
            result["passed"] = False
            result["reasons"].append("shortDiagnostic")
        result["previousChampion"] = record["champion"]
        write(verdict, result)
    result = read(verdict)
    if result["passed"]:
        record["champion"] = n
    print("Held-out", n, result["candidate"], result["reasons"], flush=True)
    return record


def run(root, config, generations):
    model, optimizer = init(config["seed"], config["device"])
    previous = restore(root, model, optimizer, config)
    previous = check(root, previous)
    for _ in range(generations):
        if shutil.disk_usage(root).free < 512 * 1024**2:
            raise OSError("Less than 512 MiB available. Resume from the last complete generation.")
        with tempfile.TemporaryDirectory(dir=root, ignore_cleanup_errors=True) as name:
            folder = Path(name)
            entry = train(root, previous, model, optimizer, config, folder)
            if config["rules"] != rules():
                raise ValueError("Training or game code changed during this run")
            save(folder, model, optimizer, entry)
        previous = check(root, entry)
        write(root / "status.json", dict(generation=entry["generation"],
                                         champion=previous["champion"], sha256=entry["sha256"]))
    return previous


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("run", type=Path)
    cli.add_argument("--generations", type=int, default=4, help="additional updates")
    cli.add_argument("--seed", type=int, default=135)
    cli.add_argument("--device", choices=["cpu", "cuda"], default="cuda")
    cli.add_argument("--ticks", type=int, default=HORIZON)
    cli.add_argument("--epochs", type=int, default=2)
    cli.add_argument("--evaluate-every", type=int, default=8)
    cli.add_argument("--seeds", type=int, default=12)
    cli.add_argument("--practice", action=argparse.BooleanOptionalAction, default=True)
    args = cli.parse_args()
    if min(args.generations, args.ticks, args.epochs, args.evaluate_every, args.seeds) < 1:
        cli.error("All counts must be positive")
    if not 0 <= args.seed < 2**31:
        cli.error("Expected nonnegative 31 bit seed")
    if args.device == "cuda" and not torch.cuda.is_available():
        cli.error("Select a GPU runtime or explicitly request --device cpu")
    root = args.run.resolve()
    root.mkdir(parents=True, exist_ok=True)
    config = {k:v for k,v in vars(args).items() if k not in ("run","generations")}
    config["rules"] = rules()
    config["torch"] = str(torch.__version__)
    config["node"] = subprocess.check_output(["node","--version"],text=True).strip()
    print("Training", root, config, flush=True)
    run(root, config, args.generations)


if __name__ == "__main__":
    main()
