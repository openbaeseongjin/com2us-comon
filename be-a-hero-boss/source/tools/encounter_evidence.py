"""Restartable diagnostic evidence. Never feeds recorded actions to PPO."""

import hashlib
import json
from pathlib import Path

from policy_training.checkpoint import GenerationStore


class Evidence:
    def __init__(self, folder, model_hashes, rules):
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.models = model_hashes
        self.rules = rules

    @staticmethod
    def checksum(value):
        raw = json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":"))
        return hashlib.sha256(raw.encode()).hexdigest()

    def run(self, name, request, play):
        # File-system paths differ after a runtime change. Authenticate the
        # policies by bytes, and compare all other input parameters verbatim.
        inputs = {k:v for k,v in request.items() if k not in ("output", "models")}
        inputs["models"] = [self.models[p] if p else None for p in request["models"]]
        identity = self.checksum(dict(inputs=inputs, rules=self.rules))
        file = self.folder / (name + ".json")
        if file.exists():
            saved = GenerationStore.read(file)
            if saved["identity"] != identity or self.checksum(saved["game"]) != saved["checksum"]:
                raise ValueError(f"Changed inputs or damaged evidence at {name}")
            result = saved["game"]
        else:
            result = play(request)
            # Practice checks use one instrumented seat. Drop the temporary
            # trajectory after collection; the saved evidence has no labels.
            result = {**result, "episodes": []} if request.get("curriculum") else result
        if (result.get("unavailable") or result["episodes"] or len(result["metrics"]) != 4
                or result["matchId"] != request["matchId"] or not result["initialHash"]
                or any(m["illegal"] for m in result["metrics"])):
            raise ValueError(f"Invalid game at {name}")
        if not request.get("curriculum") and (request["learn"] or result["startTick"]):
            raise ValueError("Transfer requires an unmodified tick-zero game")
        elapsed = result["ticks"] - result["startTick"]
        winner = result["winner"]
        if (not 0 < elapsed <= request["ticks"]
                or (winner is None and elapsed != request["ticks"])
                or (winner is not None and (type(winner) is not int or winner not in range(4)))
                or any(m["won"] != (winner == i) for i,m in enumerate(result["metrics"]))):
            raise ValueError(f"Invalid final state at {name}")
        if not file.exists():
            GenerationStore.write(file, dict(identity=identity, game=result, checksum=self.checksum(result)))
        return result
