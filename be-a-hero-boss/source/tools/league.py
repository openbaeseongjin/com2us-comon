"""Run from source with python -B tools/league.py RUN --generations N.

A generation is an on-policy batch, not a claim of improvement. Only paired
games from tick zero can change the champion. No replay labels are accepted.
"""
import argparse
import hashlib
import itertools
import json
import os
from pathlib import Path
import random
import shutil
import subprocess
import tempfile

from league_data import trajectories
from league_eval import evaluate, validate_verdict
from policy_training.checkpoint import GenerationStore
from policy_training.ppo import RecurrentPPO
from policy_training.evaluation import EvaluationSchedule
from league_ppo import init, export
from league_strategy_ppo import LongHorizonPPO
import torch

SOURCE = Path(__file__).resolve().parents[1]
SEATS = list(range(4))
HORIZON = 5200


write = GenerationStore.write
read = GenerationStore.read


def rules():
    files = [*SOURCE.glob("vendor/gamekit/policy_training/*.py"), *SOURCE.glob("src/sim/**/*.js"), *SOURCE.glob("src/session/*.js"),
             *SOURCE.glob("tools/league*.py"), *SOURCE.glob("tools/league*.mjs"),
             SOURCE / "tools/content_model.py", SOURCE / "tools/content-record.mjs",
             SOURCE / "tools/content_train.py", SOURCE / "tools/content-skills.mjs",
             SOURCE / "tools/evaluate-policy-skills.mjs", SOURCE / "gamekit.lock.json",
             SOURCE / "tools/policy-training.lock.json", SOURCE / "vendor/gamekit/policy-training.js"]
    h = hashlib.sha256()
    for p in sorted(files):
        h.update(p.relative_to(SOURCE).as_posix().encode())
        h.update(p.read_bytes().replace(b"\r\n", b"\n"))
    return h.hexdigest()


def play(q):
    output = Path(q["output"])
    request = output.with_suffix(".request.json")
    write(request, q)
    subprocess.run(["node", "tools/league-game.mjs", request], cwd=SOURCE, check=True,
                   timeout=max(300, q["ticks"] // 2))
    return read(output)


def policy(root, generation):
    return str(GenerationStore(root).policy(generation))


def inference(model):
    result = {**export(model), "itemStats": True}
    if getattr(model, "combat_options", None) is not None and model.combat_options.item():
        result["combatOptions"] = True
    return result


def warm_start(model, source):
    # Import only weights, never past actions, optimizer moments or results.
    old = read(source)
    schema = inference(model)
    schema["policy"].pop("weights")
    weights = old["policy"].pop("weights")
    if schema != old:
        raise ValueError("Changed observation or action schema. Explicit migration required.")
    values = model.weights.new_tensor(weights)
    if values.shape != model.weights.shape or not torch.isfinite(values).all():
        raise ValueError("Invalid transferred parameters")
    with torch.no_grad():
        model.weights.copy_(values)


def restore(root, model, optimizer, config, warm=None):
    store = GenerationStore(root)
    records = list(store.generations())
    if not records:
        entry = dict(generation=0, champion=0, config=config)
        if warm:
            warm_start(model, warm)
            entry["sourceModel"] = store.digest(warm)
        with tempfile.TemporaryDirectory(dir=root, prefix=".pending-", ignore_cleanup_errors=True) as name:
            return store.commit(Path(name), model, optimizer, inference(model), entry)
    champion = 0
    for record in records:
        if record["config"] != config or record["champion"] != champion:
            raise ValueError("Inconsistent settings or generation chain")
        n = record["generation"]
        if n and n % config["evaluate_every"] == 0 and record is not records[-1]:
            if not (store.folder(n) / "evaluation.json").exists():
                raise ValueError("Missing evaluation")
            champion = check(root, record)["champion"]
    store.restore(n, model, optimizer, inference)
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
        return dict(curriculum="finish", beforeWin=before, ticks=before + 96, requireDecision=True)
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
    with tempfile.TemporaryDirectory() as scratch:
        def collect(label, models, learn, **extra):
            q = dict(matchId=f"league-train-{config['seed']}-{n}-{label}",
                     models=models, learn=learn, seed=rng.randrange(1, 2**31),
                     output=str(Path(scratch) / (label + ".json")),
                     stream=True, gamma=1, **extra)
            print("Playing", n, label, q["seed"], flush=True)
            game = play(q)
            if label == "practice" and game.get("unavailable") == extra["curriculum"]:
                record["practiceSkipped"] = game["unavailable"]
                return None
            episodes.extend(trajectories(game, learn))
            game.pop("episodes")
            record[label] = dict(game=game, seed=q["seed"], learn=learn,
                                 models=[Path(m).parent.name if m else None for m in models])
            print(label, game["ticks"] - game["startTick"], "winner", game["winner"], flush=True)
            return game

        recovery = folder / "recovery.bin"
        race = collect("race", models, learn, ticks=config["ticks"],
                       saveRecovery=str(recovery), revisitTicks=96,
                       **({"longHorizon": True, "growthObjective": config.get("growth_objective", "weapon-v1")}
                          if config.get("long_horizon") else {}))
        if race.get("recovery"):
            race["recovery"]["file"] = recovery.name
        if config["practice"]:
            spec = practice(n, level, recovery if recovery.exists() else None)
            game = collect("practice", [current]*4, SEATS, **spec)
            record["task"] = spec["curriculum"]
            if game and record["task"] == "finish":
                level = max(0, min(4, level + (1 if game["winner"] == game["curriculumSeat"] else -1)))
        record["level"] = level
        if len(episodes) > len(learn):
            # A short drill should contribute even alongside 20,800 race ticks.
            # Cap its share at one third and decay as the league matures.
            race_ticks = sum(ep["count"] for ep in episodes[:len(learn)])
            drill_ticks = sum(ep["count"] for ep in episodes[len(learn):])
            ratio = 0.5 / (1 + (n - 1) / 64)
            for ep in episodes[len(learn):]:
                ep["weight"] = ratio * race_ticks / drill_ticks
            record["practiceTickWeight"] = episodes[-1]["weight"]
        trainer = LongHorizonPPO(model, optimizer, growth_objective=config.get("growth_objective", "weapon-v1")) if config.get("long_horizon") else RecurrentPPO(model, optimizer)
        record["update"] = trainer.update(episodes, config["epochs"], rng.randrange(2**31))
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
    candidate = policy(root, n)
    incumbent = policy(root, record["champion"])
    initial = policy(root, 0)
    seeds, alpha = EvaluationSchedule.seeds(n // every, config["seeds"])
    panels = [[None]*3, [initial, None, incumbent]]
    if not verdict.exists():
        # Reuse a completed pair member on restart only with identical inputs.
        def cached(q):
            path = Path(q["output"])
            if path.exists() and path.with_suffix(".request.json").exists():
                try:
                    if read(path.with_suffix(".request.json")) == q:
                        return read(path)
                except json.JSONDecodeError:
                    pass
            print("Evaluating", n, path.name, flush=True)
            return play(q)

        result = evaluate(cached, candidate, incumbent, panels, seeds,
                          config["ticks"], folder / "pairs", alpha=alpha, early_reject=True)
        if config["ticks"] < HORIZON:
            result["passed"] = False
            result["reasons"].append("shortDiagnostic")
        result["previousChampion"] = record["champion"]
        write(verdict, result)
    result = read(verdict)
    if result["previousChampion"] != record["champion"]:
        raise ValueError("Wrong evaluation baseline")
    validate_verdict(result, candidate, incumbent, panels, seeds, config["ticks"], alpha, folder / "pairs", early_reject=True)
    if result["passed"]:
        record["champion"] = n
    print("Held-out", n, result["candidate"], result["reasons"], flush=True)
    return record


def run(root, config, generations, warm=None, home=None):
    model, optimizer = init(config["seed"], config["device"])
    if config.get("combat_options"):
        model.register_buffer("combat_options", torch.tensor(True, device=config["device"]))
    if config.get("long_horizon"):
        LongHorizonPPO.attach(model)
        optimizer.add_param_group({"params": model.strategy_values.parameters()})
    previous = restore(root, model, optimizer, config, warm)
    if home:
        write(home / "active.json", {"run": root.name})
    source = os.environ.get("COMON_GAME_REVISION")
    if source:
        write(root / "source.json", {"main": source, "rules": config["rules"]})
    previous = check(root, previous)
    for _ in (range(generations) if generations else itertools.count()):
        if ((home or root) / "STOP").exists():
            print("Stopped at generation", previous["generation"], flush=True)
            break
        if min(shutil.disk_usage(root).free, shutil.disk_usage(tempfile.gettempdir()).free) < 512 * 1024**2:
            raise OSError("Less than 512 MiB available. Resume from the last complete generation.")
        with tempfile.TemporaryDirectory(dir=root, prefix=".pending-", ignore_cleanup_errors=True) as name:
            folder = Path(name)
            entry = train(root, previous, model, optimizer, config, folder)
            if config["rules"] != rules():
                raise ValueError("Training or game code changed during this run")
            entry = GenerationStore(root).commit(folder, model, optimizer, inference(model), entry)
        print("Saved", root, entry["generation"], entry["sha256"], flush=True)
        game = entry["race"]["game"]
        players = [game["metrics"][i] for i in entry["race"]["learn"]]
        print("Race only", dict(won=(game["winner"] in entry["race"]["learn"] if len(players)<4 else None),
              timeout=game["winner"] is None, learners=len(players),
              field=sum(m["enteredField"] for m in players),
              weapons=sum(m["weaponForges"] for m in players),
              boss=sum(m["bossDamage"] for m in players)), flush=True)
        previous = check(root, entry)
        write(root / "status.json", dict(generation=entry["generation"],
                                         champion=previous["champion"], sha256=entry["sha256"]))
    return previous


def select_run(home, config):
    """Exact continuation or a new baseline with compatible policy weights."""
    key = hashlib.sha256(json.dumps(config, sort_keys=True).encode()).hexdigest()
    root = home / key
    pointer = home / "active.json"
    warm = None
    if pointer.is_file() and not (root / "g000000").exists():
        old = read(pointer)["run"]
        if not isinstance(old, str) or len(old) != 64 or any(c not in "0123456789abcdef" for c in old):
            raise ValueError("Invalid active run")
        store = GenerationStore(home / old)
        history = list(store.generations())
        if not history:
            raise ValueError("Missing source run")
        last = history[-1]
        if last["config"]["seed"] != config["seed"]:
            raise ValueError("Use a separate workspace to start with a different seed")
        warm = store.policy(last["generation"])
        print("New experiment. Transfer weights only from", warm, flush=True)
    root.mkdir(exist_ok=True)
    return root, warm


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("run", type=Path)
    cli.add_argument("--generations", type=int, default=4, help="additional updates, 0 until stopped")
    cli.add_argument("--auto", action="store_true", help="separate runs when the simulation changes")
    cli.add_argument("--seed", type=int, default=135)
    cli.add_argument("--device", choices=["cpu", "cuda"], default="cuda")
    cli.add_argument("--ticks", type=int, default=HORIZON)
    cli.add_argument("--epochs", type=int, default=2)
    cli.add_argument("--evaluate-every", type=int, default=8)
    cli.add_argument("--seeds", type=int, default=12)
    cli.add_argument("--practice", action=argparse.BooleanOptionalAction, default=True)
    cli.add_argument("--long-horizon", action="store_true", help="research full-race auxiliary critics")
    cli.add_argument("--growth-objective", choices=("weapon-v1", "equipped-gear-v2"), default="weapon-v1")
    cli.add_argument("--combat-options", action="store_true", help="same action contract as encounter study")
    cli.add_argument("--warm-model", type=Path, help="explicit compatible initial policy for a new research run")
    args = cli.parse_args()
    if args.growth_objective != "weapon-v1" and not args.long_horizon:
        cli.error("Growth objective ablation requires --long-horizon")
    if args.long_horizon and args.practice:
        cli.error("Long-horizon ablation uses ordinary races only; specify --no-practice")
    if args.warm_model and args.auto:
        cli.error("Use either explicit warm model or automatic continuation")
    if args.generations < 0 or min(args.ticks, args.epochs, args.evaluate_every, args.seeds) < 1:
        cli.error("All counts must be positive")
    if not 0 <= args.seed < 2**31:
        cli.error("Expected nonnegative 31 bit seed")
    if args.device == "cuda" and not torch.cuda.is_available():
        cli.error("Select a GPU runtime or explicitly request --device cpu")
    root = args.run.resolve()
    root.mkdir(parents=True, exist_ok=True)
    config = {k:v for k,v in vars(args).items() if k not in ("run","generations","auto","warm_model") and not (k in ("long_horizon","combat_options") and not v)}
    if args.warm_model:
        config["warm_model_sha256"] = GenerationStore.digest(args.warm_model)
    config["rules"] = rules()
    config["torch"] = str(torch.__version__)
    config["node"] = subprocess.check_output(["node","--version"],text=True).strip()
    home = root
    # Colab is Linux. Advisory locks release on process exit, including interruption.
    guard_name = "league-" + hashlib.sha256(str(home).encode()).hexdigest() + ".writer"
    with (Path(tempfile.gettempdir()) / guard_name).open("a+b") as guard:
        if os.name == "posix":
            import fcntl
            fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        else:
            import msvcrt
            guard.seek(0)
            msvcrt.locking(guard.fileno(), msvcrt.LK_NBLCK, 1)
        root, warm = select_run(home, config) if args.auto else (home, args.warm_model)
        print("Training", root, config, flush=True)
        run(root, config, args.generations, warm, home if args.auto else None)


if __name__ == "__main__":
    main()
