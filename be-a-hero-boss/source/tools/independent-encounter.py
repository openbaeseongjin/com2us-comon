"""Independent repeat; never rewrite, adopt or pool the historical experiment."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

from policy_training.checkpoint import GenerationStore

RUN_ID = "combat-independent-01"
BASE_RULES = "a42a8a46419b7156f2b57c1ee21062e9e1248636abe277f36f3b6775259cfa07"
HISTORIC = "56078a7c3b32fb38ad08108bf7e13c32e97d0723c2dd4f97236cd91517eb1e59"


def bind(home, study, control):
    import torch
    identity = dict(experiment=RUN_ID, independent=True, promotionEligible=False,
                    oldResultsReused=False, generations=8, rounds=12, games=48,
                    historicalControl=HISTORIC, source=control, study=study,
                    python=sys.version.split()[0], torch=str(torch.__version__),
                    gpu=torch.cuda.get_device_name())
    if home.name != RUN_ID or control != BASE_RULES:
        raise ValueError("Use a separate experiment folder and the pinned control simulator")
    marker = home / "identity.json"
    home.mkdir(parents=True, exist_ok=True)
    if marker.exists():
        if json.loads(marker.read_bytes()) != identity:
            raise ValueError("Different experiment or runtime")
    elif any(home.iterdir()):
        raise ValueError("Refusing to adopt existing evidence")
    else:
        with marker.open("x",encoding="utf-8") as f:
            json.dump(identity,f,indent=2)
    return identity


def run(home, control, study):
    def invoke(src, *args, capture=False):
        env=dict(os.environ, PYTHONPATH=str(src / "vendor/gamekit"), PYTHONDONTWRITEBYTECODE="1")
        result=subprocess.run([sys.executable,"-B","-u",*map(str,args)],cwd=src,env=env,
                              check=True,stdout=subprocess.PIPE if capture else None,text=True)
        return result.stdout.strip() if capture else None
    def rules(src):
        return invoke(src,"-c","import sys;sys.path.insert(0,'tools');from league import rules; print(rules())",capture=True)
    # Colab is Linux; prevent a second writer in the same runtime.
    import fcntl
    import tempfile
    lock_id=hashlib.sha256(str(home.resolve()).encode()).hexdigest()
    guard=(Path(tempfile.gettempdir()) / ("independent-"+lock_id+".writer")).open("a+b")
    fcntl.flock(guard,fcntl.LOCK_EX | fcntl.LOCK_NB)
    identity=bind(home,rules(study),rules(control))
    store=GenerationStore(home/"control")
    checkpoint=list(store.generations())
    n=checkpoint[-1]["generation"] if checkpoint else 0
    if n>8:
        raise ValueError("Unexpected generation")
    if n<8:
        # This arm is a reference, not a candidate. No promotion evaluation or release here.
        invoke(control,"tools/league.py",store.root,"--generations",8-n,"--evaluate-every","1000")
    policy=store.policy(8)
    # The export must match the committed chain before using it in all three conditions.
    records=list(store.generations())
    if len(records)!=9 or store.digest(policy)!=records[-1]["sha256"]:
        raise ValueError("Invalid reference checkpoint")
    outcome=home/"study"
    invoke(study,"tools/encounter-study.py",policy,outcome,"--rounds","12")
    invoke(study,"tools/encounter-transfer.py",policy,outcome)
    report=json.loads((outcome/"transfer.json").read_bytes())
    if not report["complete"] or len(report["rows"])!=16 or report["promotionEligible"]:
        raise ValueError("Incomplete or unexpectedly promotable diagnosis")
    print(json.dumps(dict(experiment=identity["experiment"],control=store.digest(policy),
                          totals=report["totals"],games=48,promotionEligible=False)),flush=True)


if __name__=="__main__":
    cli=argparse.ArgumentParser(description=__doc__)
    for arg in ("home","control_source","study_source"):
        cli.add_argument(arg,type=Path)
    a=cli.parse_args()
    run(a.home,a.control_source,a.study_source)
