"""Install the offline SDK paired with the GameKit policy-training release."""
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import urlopen

SOURCE = Path(__file__).resolve().parents[1]
KIT = SOURCE / "vendor/gamekit"
LOCK = json.loads((SOURCE / "tools/policy-training.lock.json").read_bytes())


def fetch(relative, expected):
    url = "https://raw.githubusercontent.com/byh-playground/bloom-gamekit/" + relative
    for attempt in range(3):
        try:
            with urlopen(url, timeout=45) as response:
                data = response.read()
            if sha256(data).hexdigest() != expected:
                raise ValueError(f"GameKit checksum mismatch for {relative}")
            return data
        except (URLError, TimeoutError):
            if attempt == 2:
                raise
            time.sleep(2**attempt)


def prepare():
    files = {}
    for name, expected in LOCK["sha256"].items():
        if name == "policy-training.js":
            path = KIT / name
            relative = f"v{LOCK['version']}/{name}"
        elif name in {"ppo.py", "evaluation.py", "checkpoint.py"}:
            path = KIT / "policy_training" / name
            relative = f"{LOCK['source']}/modules/policy-training/scripts/policy_training/{name}"
        else:
            raise ValueError(name)
        files[path] = fetch(relative, expected)
    for path, data in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".part")
        tmp.write_bytes(data)
        tmp.replace(path)
    print("GameKit policy-training", LOCK["version"], "OK", flush=True)
    for scenario in ("check-league-travel", "check-league-items", "check-league-game"):
        subprocess.run(["node", f"tools/{scenario}.mjs"], cwd=SOURCE, check=True)
    import os
    subprocess.run(
        [sys.executable, "-B", "-m", "unittest", "discover", "-s", "tools", "-p", "test_league*.py"],
        env={**os.environ, "PYTHONPATH": str(KIT)}, cwd=SOURCE, check=True,
    )


if __name__ == "__main__":
    prepare()
