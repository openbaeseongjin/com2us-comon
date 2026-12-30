"""Create and export the game-specific V4 policy and optimizer."""

import json
import os
import subprocess
import tempfile
from pathlib import Path

os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")
import torch

from content_train import load, manifest

SOURCE = Path(__file__).resolve().parents[1]


def init(seed, device, longTravel=True):
    """Create the engine's own randomly initialized, structured V4 policy."""
    if type(longTravel) is not bool:
        raise ValueError("longTravel must be a boolean")
    torch.set_num_threads(1)
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    with tempfile.TemporaryDirectory() as tmp:
        file = Path(tmp) / "model.json"
        subprocess.run(
            ["node", "tools/content-skills.mjs", "--init", "--seed", str(seed),
             "--output", file], cwd=SOURCE, check=True, stdout=subprocess.DEVNULL,
        )
        model = load(json.loads(file.read_bytes()), device)
    model.register_buffer("long_travel", torch.tensor(longTravel, device=device))
    return model, torch.optim.Adam(model.parameters(), lr=0.0003, eps=1e-5)


def export(model):
    data = manifest(model)
    if model.long_travel.item():
        data["longTravel"] = True
    return data
