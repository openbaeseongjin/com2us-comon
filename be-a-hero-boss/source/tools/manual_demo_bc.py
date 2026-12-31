"""Research-only supervised BC on real manual UI traces, never off-policy PPO.

Exact common-prefix factors only. Incomplete/unsupported inputs are observation
context, not labels. The optional auxiliary head sees current GRU state and
predicts actual subsequent milestones; it is not exported to the runtime.
"""

import argparse
from collections import Counter
import gzip
import hashlib
import json
from pathlib import Path

HORIZONS = (20, 100, 400)
FLAGS = ("longTravel", "itemStats", "combatOptions")


def read_episode(path, model_hash, mode="full"):
    with gzip.open(path, "rt", encoding="utf8") as stream:
        header = json.loads(next(stream))
        if (
            header.get("schema") != "bearo-manual-projection-v1"
            or header.get("actorPolicy") != "exact-common-prefix-only"
            or header.get("modelSha256") != model_hash
        ):
            raise ValueError("Projection/model identity mismatch")
        demo = header["demonstration"]
        if demo["source"] != "manual-local-ui" or demo["tickRate"] != 20:
            raise ValueError("Not a local human recording")
        rows, footer = [], None
        for line in stream:
            row = json.loads(line)
            if footer is not None:
                raise ValueError("Rows after footer")
            if row["type"] == "footer":
                footer = row
                continue
            if row["type"] != "tick" or row["tick"] != len(rows) + 1:
                raise ValueError("Missing or reordered ticks")
            factors, support, mask = row["factors"], row["legal"], row["labelMask"]
            if (
                not len(factors) == len(support) == len(mask) == 6
                or any(f not in a for f, a in zip(factors, support))
                or any(b and not a for a, b in zip(mask, mask[1:]))
                or any(type(v) is not bool for v in mask)
                or len(row["milestones"]) != 4
                or any(type(v) is not bool for v in row["milestones"])
            ):
                raise ValueError("Invalid factor support or milestones")
            equivalent = row["equivalents"]
            expected = [
                bool(equivalent)
                and all(x[: k + 1] == factors[: k + 1] for x in equivalent)
                for k in range(6)
            ]
            if expected != mask or (
                row["status"] not in ("exact", "equivalent") and any(mask)
            ):
                raise ValueError("Ambiguous or unsupported actor labels")
            if (row["status"] == "exact") != (len(equivalent) == 1):
                raise ValueError("Exact label mismatch")
            rows.append(row)
    if footer is None or footer["ticks"] != len(rows) or not rows:
        raise ValueError("Truncated projected stream")
    counts = Counter(r["status"] for r in rows)
    heads = [
        sum(r["labelMask"][k] and len(r["legal"][k]) > 1 for r in rows)
        for k in range(6)
    ]
    milestones = [sum(r["milestones"][k] for r in rows) for k in range(4)]
    if dict(counts) != footer["counts"] or heads != footer["heads"] or milestones != footer["milestones"]:
        raise ValueError("Projection summary mismatch")
    won = (
        not footer["truncated"]
        and (footer["winner"] or {}).get("playerId") == demo["localId"]
    )
    goals = footer.get("strategicGoals", {"labels": [], "missed": []})
    for event in goals["labels"] + goals["missed"]:
        start = event["startTick"]
        end = event["outcomeTick"]
        if not 1 <= end <= len(rows) or (start is not None and not 1 <= start <= end):
            raise ValueError("Invalid strategic goal boundary")
        if "legal" in event and (start is None or
            any(f not in support for f, support in zip(event["goal"], event["legal"], strict=True))):
            raise ValueError("Invalid strategic goal support")
    selected = select_success_ticks(rows, goals, mode, won)
    goal_events = sorted(goals["labels"] + goals["missed"], key=lambda e: e["outcomeTick"])
    # A successful field span is bounded by entry/exit (including death), not
    # merely by a future boss entry. This is candidate demonstration data,
    # not proof that every individual packet was optimal.
    raw_ticks = field_success_ticks(rows)
    raw_count = sum(r["tick"] in raw_ticks and r.get("controls", {}).get("singleInput") is not None for r in rows)
    raw_edges = sum(r["tick"] in raw_ticks and r.get("controls", {}).get("singleInput") is not None
                    and any(r["controls"]["singleInput"]["buttons"][k] for k in (0, 1, 3, 4, 5))
                    for r in rows)
    kill_ticks = [e["outcomeTick"] for e in goal_events if e["event"] == "hunt-kill"]
    pickup_ticks = [e["outcomeTick"] for e in goal_events if e["event"] == "hunt-pickup"]
    forge_ticks = [e["outcomeTick"] for e in goal_events if e["event"] == "world-gear" and e["goal"][0] == 6]
    chain = any(k <= p <= f for k in kill_ticks for p in pickup_ticks for f in forge_ticks)
    for r in rows:
        r["selectedSuccess"] = r["tick"] in selected
    selected_heads = [
        sum(r["selectedSuccess"] and r["labelMask"][k] and len(r["legal"][k]) > 1 for r in rows)
        for k in range(6)
    ]
    useful = Counter(
        r["phase"]
        for r in rows
        if r["selectedSuccess"] and any(m and len(a) > 1 for m, a in zip(r["labelMask"], r["legal"]))
    )
    info = {
        "runId": demo["runId"],
        "seed": demo["seed"],
        "matchId": demo["matchId"],
        "product": demo["product"],
        "rawSha256": footer["rawSha256"],
        "won": won,
        "winner": footer["winner"],
        "truncated": footer["truncated"],
        "ticks": len(rows),
        "counts": dict(counts),
        "useful": dict(useful),
        "heads": heads,
        "selectedSuccessHeads": selected_heads,
        "selectedSuccessTicks": len(selected),
        "successfulFieldRawTicks": len(raw_ticks),
        "successfulFieldSingleInputs": raw_count,
        "successfulFieldActiveEdges": raw_edges,
        "strategicGoals": goals,
        "milestones": milestones,
        "ownKillPickupForgeChain": chain,
        "forgeLabels": sum(r["selectedSuccess"] and r["labelMask"][0] and r["factors"][0] == 6 for r in rows),
    }
    return rows, info


def field_success_ticks(rows):
    """Only field-phase spans ending in a committed own kill.

    Earlier failed castle challenges and unrelated field excursions are
    excluded. Multiple events within one successful excursion may extend the
    span; no activity is inferred in ticks after the last confirmed kill.
    """
    selected, start = set(), None
    for row in rows:
        if row.get("phase") != "field":
            start = None
            continue
        if start is None:
            start = row["tick"]
        if row["milestones"][0]:
            selected.update(range(start, row["tick"] + 1))
    return selected


def select_success_ticks(rows, goals, mode, won):
    selected = set(range(1, len(rows) + 1)) if mode == "full" and won else set()
    if mode == "segment":
        # Retrospective goal labels cover only legal, visible successful spans.
        for event in goals["labels"]:
            # Boss entry is not a positive result. A failed direct rush must
            # never be imitated solely because the gate was reached.
            if event.get("event") == "world-boss":
                continue
            if event["startTick"] is not None:
                selected.update(range(event["startTick"], event["outcomeTick"] + 1))
        # An actual exact forge packet and same-tick self forge event is already
        # definitive action evidence, even if the previous travel anchor was not
        # close enough to offer a forge. It does NOT label earlier travel ticks.
        for row in rows:
            if (row["milestones"][2] and row["status"] == "exact"
                    and row["labelMask"][0] and row["factors"][0] == 6):
                selected.add(row["tick"])
    return selected


def gate(train, validation, mode="full"):
    """Conservative tiny-corpus gate, not evidence of generalization."""
    failures = []
    for name, group in (("train", train), ("validation", validation)):
        if not group:
            failures.append(f"{name}: no independent episode")
            continue
        if mode == "full" and not any(x["won"] and all(x["milestones"]) for x in group):
            failures.append(f"{name}: no complete human win with all four observed milestones")
        if mode == "segment" and not any(x["ownKillPickupForgeChain"] for x in group):
            failures.append(f"{name}: no observed own kill, pickup and forge chain")
        if sum(x["forgeLabels"] for x in group) < 1:
            failures.append(f"{name}: no exact forge labels")
        for phase in (("field", "castle") if mode == "full" else ("field",)):
            if sum(x["useful"].get(phase, 0) for x in group) < 20:
                failures.append(f"{name}: fewer than 20 informative {phase} labels")
        if sum(x["selectedSuccessHeads"][3] for x in group) < 20:
            failures.append(f"{name}: fewer than 20 informative ability labels")
    all_rows = train + validation
    for id_key in ("seed", "runId", "rawSha256"):
        if len({x[id_key] for x in all_rows}) != len(all_rows):
            failures.append(f"Duplicate {id_key}: split whole independent matches")
    products = {json.dumps(x["product"], sort_keys=True) for x in all_rows}
    if len(products) > 1:
        # A recorder-only build change is acceptable only where an identical
        # committed replay verifier reproduced all states and inputs of each
        # archive, with the same game source, version, GameKit and pace.
        identities = {json.dumps({k: v for k, v in x["product"].items() if k != "build"}, sort_keys=True)
                      for x in all_rows}
        verifiers = {x.get("verifiedCommit") for x in all_rows}
        if len(identities) != 1 or len(verifiers) != 1 or None in verifiers:
            failures.append("Mixed engine/product identities without common exact replay verifier")
    return failures


def verify_replay(info, cert):
    if cert.get("schema") != "bearo-demo-replay-verification-v1":
        return False
    fields = ("rawSha256", "matchId", "seed", "ticks", "winner", "truncated")
    for field in fields:
        if cert.get(field) != info[field]:
            return False
    if any(cert.get(field) != info["ticks"] for field in ("exactPreStates", "exactAllInputs")):
        return False
    if cert.get("tickRate") != 20 or not cert.get("recorderCommit") or not cert.get("verifierCommit"):
        return False
    return all(cert.get(field) == info["product"].get(field)
               for field in ("version", "build", "sourceBase", "gameKit", "pace"))


def targets(rows, info, index):
    """Future targets only, with unknown right-censored observations masked.

    Observation is from preTick=index; include effects committed at index+1.
    Complete games have no future events beyond their true terminal boundary.
    """
    ys, masks = [], []
    for horizon in HORIZONS:
        future = rows[index : index + horizon]
        for k in range(4):
            found = any(r["milestones"][k] for r in future)
            known = found or len(future) == horizon or not info["truncated"]
            ys.append(float(found))
            masks.append(known)
    return ys, masks


def evaluate(model, aux, episodes, *, torch, optimizer=None, window=16, aux_weight=0.1):
    import torch.nn.functional as F

    training = optimizer is not None
    model.train(training)
    if aux is not None:
        aux.train(training)
    n_labels = [0] * 6
    n_correct = [0] * 6
    nll = [0.0] * 6
    aux_n, aux_bce = 0, 0.0
    for rows, info in episodes:
        hidden = model.initial_hidden(1)
        for start in range(0, len(rows), window):
            batch = rows[start : start + window]
            with torch.set_grad_enabled(training):
                out = model(batch, hidden, batch_sizes=[1] * len(batch))
                hidden = out["hidden"][-1:].detach()
                terms, terms_n = [], 0
                for k, scores in enumerate(out["logits"]):
                    selected = torch.tensor(
                        [r["legal"][k].index(r["factors"][k]) for r in batch],
                        device=scores.device,
                    )
                    valid = torch.tensor(
                        [r["selectedSuccess"] and r["labelMask"][k] and len(r["legal"][k]) > 1 for r in batch],
                        device=scores.device,
                        dtype=torch.bool,
                    )
                    if valid.any():
                        # Match JS's relative-logit floor. Invalid choices remain -inf.
                        finite = scores.isfinite()
                        safe = scores.masked_fill(~finite, 0)
                        bounded = safe + (scores.detach().amax(1, keepdim=True) - 80 - safe.detach()).clamp_min(0)
                        bounded = bounded.masked_fill(~finite, -torch.inf)
                        losses = F.cross_entropy(bounded[valid], selected[valid], reduction="sum")
                        count = int(valid.sum())
                        n_labels[k] += count
                        n_correct[k] += int((scores[valid].argmax(1) == selected[valid]).sum())
                        nll[k] += losses.detach().item()
                        terms.append(losses)
                        terms_n += count
                loss = sum(terms) / terms_n if terms_n else None
                if aux is not None:
                    pairs = [targets(rows, info, start + j) for j in range(len(batch))]
                    prediction = aux(out["hidden"])
                    ys = prediction.new_tensor([p[0] for p in pairs])
                    mask = torch.tensor([p[1] for p in pairs], device=prediction.device, dtype=torch.bool)
                    if mask.any():
                        term = F.binary_cross_entropy_with_logits(prediction[mask], ys[mask], reduction="sum")
                        count = int(mask.sum())
                        aux_n += count
                        aux_bce += term.detach().item()
                        # Auxiliary alone cannot train on a window without supported actor labels.
                        if loss is not None:
                            loss = loss + aux_weight * term / count
                if training and loss is not None:
                    optimizer.zero_grad()
                    loss.backward()
                    parameters = list(model.parameters()) + (list(aux.parameters()) if aux is not None else [])
                    torch.nn.utils.clip_grad_norm_(parameters, 0.5, error_if_nonfinite=True)
                    optimizer.step()
    return {
        "heads": [
            {"n": n, "accuracy": c / n if n else None, "nll": loss / n if n else None}
            for n, c, loss in zip(n_labels, n_correct, nll)
        ],
        "auxiliary": {"n": aux_n, "bce": aux_bce / aux_n if aux_n else None},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--train", type=Path, nargs="*", default=[])
    parser.add_argument("--validation", type=Path, nargs="*", default=[])
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--replay", type=Path, nargs="*", default=[], help="Exact replay verification certificates")
    parser.add_argument("--candidate", type=Path, help="Explicitly request one bounded research BC run")
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--epochs", type=int, choices=range(1, 4), default=1)
    parser.add_argument("--auxiliary", action="store_true")
    parser.add_argument("--seed", type=int, default=17)
    parser.add_argument("--mode", choices=("segment", "full"), default="full")
    args = parser.parse_args()
    raw = args.model.read_bytes()
    model_hash = hashlib.sha256(raw).hexdigest()
    data = json.loads(raw)
    if data.get("schema") != "content-controller-1" or not all(data.get(k) is True for k in FLAGS) or "quantized" in data:
        raise ValueError("Expected permitted FP32 study controller")
    train = [read_episode(path, model_hash, args.mode) for path in args.train]
    valid = [read_episode(path, model_hash, args.mode) for path in args.validation]
    ti, vi = [x[1] for x in train], [x[1] for x in valid]
    replay_failures = []
    certificates = [json.loads(path.read_bytes()) for path in args.replay]
    for info in ti + vi:
        matched = [cert for cert in certificates if verify_replay(info, cert)]
        info["replayVerified"] = len(matched) == 1
        if len(matched) == 1:
            info["verifiedCommit"] = matched[0]["verifierCommit"]
        else:
            replay_failures.append(f"{info['runId']}: missing or ambiguous exact replay verification")
    failures = gate(ti, vi, args.mode) + replay_failures
    report = {"mode": args.mode, "modelSha256": model_hash, "train": ti, "validation": vi, "gateFailures": failures,
              "trainingStarted": False, "promotionEligible": False}
    if args.candidate and not failures:
        import torch
        from content_train import load, manifest, write

        if args.candidate.exists():
            raise FileExistsError(args.candidate)
        torch.manual_seed(args.seed)
        torch.set_num_threads(1)
        model = load(data, args.device)
        aux = torch.nn.Linear(model.hidden_size, 12).to(args.device) if args.auxiliary else None
        parameters = list(model.parameters()) + (list(aux.parameters()) if aux is not None else [])
        optimizer = torch.optim.Adam(parameters, lr=0.0001, eps=1e-5)
        report["trainingStarted"] = True
        report["baseValidation"] = evaluate(model, aux, valid, torch=torch)
        report["epochs"] = []
        for _ in range(args.epochs):
            fit = evaluate(model, aux, train, torch=torch, optimizer=optimizer)
            check = evaluate(model, aux, valid, torch=torch)
            report["epochs"].append({"train": fit, "validation": check})
        candidate = manifest(model)
        candidate.update({k: data[k] for k in FLAGS})
        write(args.candidate, candidate)
        report["candidateSha256"] = hashlib.sha256(args.candidate.read_bytes()).hexdigest()
        report["auxiliaryExported"] = False
    with args.report.open("x", encoding="utf8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
