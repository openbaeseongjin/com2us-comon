"""V4 JS authority -> recurrent PPO. Run from be-a-hero-boss/source."""

import argparse
import hashlib
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")
import torch
from content_model import ContentModel


def manifest(model):
    policy, g, local = model.export()
    return {
        "schema": "content-controller-1",
        "policy": policy,
        "global": g,
        "local": local,
    }


def load(data, device):
    if data["schema"] != "content-controller-1" or "quantized" in data:
        raise ValueError("Expected FP32 V4 controller")
    return ContentModel(data["policy"], data["global"], data["local"]).to(device)


def write(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(
        json.dumps(data, allow_nan=False, separators=(",", ":")), encoding="utf8"
    )
    tmp.replace(path)


def verify(a, b, label, tol=3e-5):
    error = (a.detach() - a.new_tensor(b)).abs().max().item()
    if not error <= tol:
        raise ValueError(f"{label} drift {error}")
    return error


def parity(model, fixture):
    seqs = fixture["sequences"]
    initial = model.initial_hidden(len(seqs)).requires_grad_()
    h = initial
    loss = 0
    errors = {}
    for batch in zip(*(s["steps"] for s in seqs), strict=True):
        out = model(batch, h)
        h = out["hidden"]
        for key in ("value", "entropy", "logProb", "hidden"):
            ref = [r["nextHidden" if key == "hidden" else key] for r in batch]
            errors[key] = max(errors.get(key, 0), verify(out[key], ref, key))
        for i, row in enumerate(batch):
            for j, logits in enumerate(row.get("logits", [])):
                diff = verify(out["logits"][j][i, : len(logits)], logits, "logits")
                errors["logits"] = max(errors.get("logits", 0), diff)
        loss = (
            loss
            + (
                0.37 * out["logProb"] - 0.021 * out["entropy"] + 0.41 * out["value"]
            ).sum()
        )
    model.zero_grad()
    loss.backward()
    errors["gradient"] = verify(model.weights.grad, fixture["gradient"], "BPTT")
    errors["initial"] = verify(
        initial.grad, [s["initialGradient"] for s in seqs], "initial"
    )
    print(json.dumps(errors), flush=True)
    return errors


def check(device):
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "fixture.json"
        export = Path(d) / "export.json"
        cmd = ["node", "tools/content-fixture.mjs", path]
        subprocess.run(cmd, check=True)
        original = json.loads(path.read_bytes())
        for hybrid in (False, True):
            data = dict(original["manifest"])
            if not hybrid:
                data.update({"global": None, "local": None})
                write(export, data)
                subprocess.run([*cmd, export], check=True)
                fixture = json.loads(path.read_bytes())
            else:
                fixture = original
            model = load(data, device)
            optimizer = torch.optim.Adam(model.parameters(), lr=0.001)
            parity(model, fixture)
            optimizer.step()
            write(export, manifest(model))
            # Spatial columns start at zero. Recheck after they receive gradients.
            subprocess.run([*cmd, export], check=True)
            second = json.loads(path.read_bytes())
            parity(model, second)
            if hybrid:
                for encoder in (model.global_encoder, model.local_encoder):
                    grad = encoder.weights.grad
                    if not (torch.isfinite(grad).all() and grad.abs().max() > 0):
                        raise ValueError("Missing CNN gradient")
            checkpoint = Path(d) / "resume.pt"
            torch.save(optimizer.state_dict(), checkpoint)
            restored = load(second["manifest"], device)
            resumed = torch.optim.Adam(restored.parameters())
            resumed.load_state_dict(torch.load(checkpoint, weights_only=True))
            parity(restored, second)
            resumed.step()
            optimizer.step()
            for a, b in zip(model.parameters(), restored.parameters(), strict=True):
                torch.testing.assert_close(a, b, rtol=0, atol=0)
            print(device, "hybrid", hybrid, "optimizer resume exact", flush=True)


def advantages(episodes, gamma):
    actors = []
    for ep in episodes:
        future, gae = ep["bootstrap"], 0.0
        if ep["terminal"] and future != 0:
            raise ValueError("Terminal bootstrap")
        for r in reversed(ep["steps"]):
            gae = r["reward"] + gamma * future - r["value"] + gamma * 0.95 * gae
            future = r["value"]
            r["return"] = gae + future
            r["adv"] = gae
            if r["actor"]:
                actors.append(r)
    if not actors:
        raise ValueError("No decisions")
    adv = torch.tensor([r["adv"] for r in actors])
    for row, value in zip(
        actors, ((adv - adv.mean()) / adv.std(unbiased=False).clamp_min(0.01)).tolist()
    ):
        row["adv"] = value
    return len(actors)


def update(model, optimizer, rollout, epochs):
    episodes = rollout["episodes"]
    count = advantages(episodes, rollout["gamma"])
    ticks = sum(len(e["steps"]) for e in episodes)
    drift = 0
    for epoch in range(epochs):
        optimizer.zero_grad()
        # Start at the natural takeover boundary. Replay the complete prefix
        # with current weights, truncating gradients every 16 ticks.
        hidden = model.initial_hidden(len(episodes))
        loss = 0
        for t in range(max(len(e["steps"]) for e in episodes)):
            active = [i for i, e in enumerate(episodes) if t < len(e["steps"])]
            batch = [episodes[i]["steps"][t] for i in active]
            out = model(batch, hidden[active])
            hidden = hidden.index_copy(
                0, torch.tensor(active, device=hidden.device), out["hidden"]
            )

            def column(name, hidden=hidden, batch=batch):
                return hidden.new_tensor([r[name] for r in batch])

            if epoch == 0:
                for key in ("value", "logProb", "entropy", "hidden"):
                    drift = max(
                        drift,
                        verify(
                            out[key],
                            [
                                r["nextHidden" if key == "hidden" else key]
                                for r in batch
                            ],
                            key,
                        ),
                    )
            ratio = (out["logProb"] - column("logProb")).exp()
            adv = column("adv")
            clipped = torch.minimum(ratio * adv, ratio.clamp(0.8, 1.2) * adv)
            loss = (
                loss
                - ((clipped + 0.003 * out["entropy"]) * column("actor")).sum() / count
            )
            loss = loss + 0.5 * (out["value"] - column("return")).square().sum() / ticks
            if (t + 1) % 16 == 0:
                loss.backward()
                hidden = hidden.detach()
                loss = 0
        if torch.is_tensor(loss):
            loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5, error_if_nonfinite=True)
        optimizer.step()
    return {"decisions": count, "ticks": ticks, "maxDrift": drift}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["check", "train"])
    parser.add_argument("--device", choices=["cpu", "cuda"], default="cpu")
    parser.add_argument("--dir", type=Path)
    parser.add_argument("--seed", type=int, default=11)
    parser.add_argument("--hybrid", action="store_true")
    parser.add_argument("--variant", action="store_true")
    parser.add_argument("--warm", type=Path)
    parser.add_argument("--iterations", type=int, default=3)
    parser.add_argument("--seconds", type=float)
    parser.add_argument("--skills", default="encounter,loot,craft")
    parser.add_argument("--capture", type=int, default=600)
    parser.add_argument("--cases", type=int, default=8)
    parser.add_argument("--decisions", type=int, default=4)
    parser.add_argument("--ticks", type=int, default=16)
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--lr", type=float, default=0.001)
    parser.add_argument("--pool", action="store_true")
    parser.add_argument("--replicas", type=int, default=1)
    parser.add_argument("--train-ticks", type=int)
    args = parser.parse_args()
    torch.set_num_threads(2)
    torch.manual_seed(args.seed)
    torch.use_deterministic_algorithms(True)
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    if args.action == "check":
        check(args.device)
        return
    if not args.dir:
        parser.error("provide a unique --dir per experiment")
    run(args)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(args):
    root = args.dir
    root.mkdir(parents=True, exist_ok=True)
    state = root / "state.pt"
    init = root / "initial.json"
    current = root / "current.json"
    output = root / "rollout.json"
    node = ["node"]
    if args.variant:
        node.extend(["--import", "./tools/content-variant.mjs"])
    node.append("tools/content-skills.mjs")
    config = {
        k: str(v)
        for k, v in vars(args).items()
        if k not in ("iterations", "dir", "seconds")
    }
    config["torch"] = str(torch.__version__)
    config["source"] = {
        p.name: digest(p)
        for p in sorted(Path("tools").glob("content*"))
        if p.suffix in (".py", ".mjs")
    }
    config["engine"] = {
        p.as_posix(): digest(p)
        for base in ("src/session", "src/sim", "vendor/gamekit")
        for p in sorted(Path(base).rglob("*.js"))
    }
    if args.warm:
        config["warm"] = digest(args.warm)
    if state.exists():
        saved = torch.load(state, map_location="cpu", weights_only=True)
        if saved["config"] != config:
            raise ValueError("Different run configuration")
        data = saved["model"]
        torch.set_rng_state(saved["rng"])
        if args.device == "cuda":
            torch.cuda.set_rng_state(saved["cuda"])
        history = saved["history"]
    else:
        if args.warm:
            init.write_bytes(args.warm.read_bytes())
        else:
            subprocess.run(
                [*node, "--init", "--seed", str(args.seed), "--output", init]
                + (["--hybrid"] if args.hybrid else []),
                check=True,
            )
        data = json.loads(init.read_bytes())
        history = []
    model = load(data, args.device)
    if args.hybrid != bool(data["global"]):
        raise ValueError("Architecture mismatch")
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr)
    if state.exists():
        optimizer.load_state_dict(saved["optimizer"])

    def sample(mode, i):
        evaluate = mode != "train"
        rng = args.seed + i if not evaluate else 3788
        command = [
            *node,
            "--model",
            current,
            "--seed",
            str(rng),
            "--output",
            output,
            "--skills",
            args.skills,
            "--capture-ticks",
            str(args.capture),
            "--run-ticks",
            str(args.ticks if evaluate else (args.train_ticks or 8 * args.decisions)),
            "--max-cases",
            str(args.cases),
            "--seeds",
            "heldout-v4" if evaluate else f"v4-{args.seed}",
            "--cache",
            root / ("held.bin" if evaluate else "train.bin"),
        ]
        if evaluate:
            command.append("--baseline" if mode == "baseline" else "--eval")
        else:
            command.extend(
                [
                    "--decisions",
                    str(args.decisions),
                    "--offset",
                    str(i * args.cases),
                    "--replicas",
                    str(args.replicas),
                ]
            )
            if args.pool and i:
                opponent = history[(i - 1) // 2]
                path = root / opponent["snapshot"]
                if digest(path) != opponent["sha256"]:
                    raise ValueError("Opponent hash mismatch")
                command.extend(
                    [
                        "--opponent",
                        path,
                        "--opponent",
                        "incumbent",
                        "--opponent",
                        "incumbent",
                    ]
                )
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL)
        result = json.loads(output.read_bytes())
        if mode != "baseline" and result["modelSha256"] != digest(current):
            raise ValueError("Stale rollout")
        if not evaluate and any(e["metrics"]["illegal"] for e in result["episodes"]):
            raise ValueError("Unapplied actor input")
        if not result["episodes"]:
            raise ValueError("No natural opportunities")
        return result

    def metrics(batch):
        return [ep["metrics"] for ep in batch["episodes"]]

    def evaluate(label, mode="eval"):
        batch = sample(mode, 0)
        rows = metrics(batch)
        write(
            root / (label + ".json"),
            {
                "config": config,
                "coverage": batch["coverage"],
                "metrics": rows,
                "sha256": batch["modelSha256"],
            },
        )
        print(label, [(r["skill"], r["seat"], r["success"]) for r in rows], flush=True)

    write(current, manifest(model))
    if not history:
        evaluate("before")
        evaluate("baseline", "baseline")
    elapsed = sum(h["seconds"] for h in history)
    for i in range(len(history), args.iterations):
        if args.seconds and elapsed >= args.seconds:
            break
        start = time.perf_counter()
        batch = sample("train", i)
        sampled = time.perf_counter()
        stats = update(model, optimizer, batch, args.epochs)
        trained = time.perf_counter()
        candidate = manifest(model)
        write(current, candidate)
        if args.seconds and elapsed + time.perf_counter() - start > args.seconds:
            # A partially completed update cannot compete at the deadline.
            write(current, data)
            break
        data = candidate
        if args.pool:
            (root / f"policy-{i}.json").write_bytes(current.read_bytes())
        stats.update(
            seconds=time.perf_counter() - start,
            rollout=sampled - start,
            learner=trained - sampled,
        )
        elapsed += stats["seconds"]
        print(
            i, stats, "success", sum(r["success"] for r in metrics(batch)), flush=True
        )
        history.append(
            dict(
                **stats,
                metrics=metrics(batch),
                snapshot=f"policy-{i}.json" if args.pool else None,
                sha256=digest(current),
                opponents=batch["opponents"],
            )
        )
        tmp = root / "state.tmp"
        torch.save(
            {
                "config": config,
                "model": data,
                "history": history,
                "optimizer": optimizer.state_dict(),
                "rng": torch.get_rng_state(),
                "cuda": torch.cuda.get_rng_state() if args.device == "cuda" else None,
            },
            tmp,
        )
        tmp.replace(state)
        write(root / "history.json", history)
    evaluate("after")


if __name__ == "__main__":
    main()
