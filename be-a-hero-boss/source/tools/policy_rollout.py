"""Bounded actual-game rollout -> PyTorch parity and one optimizer-step preflight.
No full training or promotion. Full experiment requires a separate gate.
"""
from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
import time

import numpy as np
import torch
from policy_torch import TorchRecurrentPolicy, seed_training, save_checkpoint
from policy_mlp import TorchMLPPolicy

S, K, E = 142, 24, 40
F = (16, 48, 9, 7, 3, 4)

class RolloutBatch:
    """Decode immutable binary observations; discriminate chosen vs continuation."""
    def __init__(self, model_path, paths, sequence=32):
        raw = Path(model_path).read_bytes()
        self.model = json.loads(raw)
        self.sha = hashlib.sha256(raw).hexdigest()
        self.hidden = int(self.model.get("hidden", 0))
        self.sequences = []
        self.stats = []
        for path in paths:
            self.read(Path(path), sequence)

    def read(self, path, sequence):
        m = json.loads(path.read_text())
        if (m["schema"], m["layout"], m["hidden"], tuple(m["sizes"]), m["modelFileSha256"]) != ("3.1","f32le-1",self.hidden,F,self.sha):
            raise ValueError("Rollout schema or model hash mismatch")
        self.stats.append(m["result"])
        for track in m["result"]["tracks"]:
            width = S+K*E+K+self.hidden+6+sum(F)+F[1]+4
            data = np.fromfile(path.parent/track["file"], dtype="<f4").reshape(track["length"], width)
            if not np.isfinite(data).all() or width != track["width"]:
                raise ValueError("Invalid rollout records")
            at = 0
            def take(n):
                nonlocal at
                result=data[:,at:at+n]
                at += n
                return result
            own=take(S); entities=take(K*E).reshape(-1,K,E); mask=take(K)
            hidden=take(self.hidden); factors=take(6)
            legal=[take(n) for n in F]; pointers=take(F[1])
            old_logp,value,actor,reward=take(4).T
            if not np.isin(actor,[0,1]).all() or not np.isin(mask,[0,1]).all() or not all(np.isin(x,[0,1]).all() for x in legal):
                raise ValueError("Invalid mask bits")
            if not all(np.array_equal(factors[:,i],factors[:,i].astype(int)) and ((factors[:,i]>=0)&(factors[:,i]<n)).all() for i,n in enumerate(F)):
                raise ValueError("Invalid selected factors")
            for f, x in enumerate(legal):
                if not x[np.arange(len(x)), factors[:,f].astype(int)].all():
                    raise ValueError("Selected factors not legal")
            if not np.array_equal(pointers,pointers.astype(int)) or ((pointers < -1)|(pointers>=K)).any():
                raise ValueError("Invalid pointer map")
            gae=0.; next_value=float(track["nextValue"])
            advantage=np.zeros(len(data),dtype=np.float32)
            for i in range(len(data)-1,-1,-1):
                gae=float(reward[i])+m["gamma"]*next_value-float(value[i])+m["gamma"]*m["lambda"]*gae
                advantage[i]=gae
                next_value=float(value[i])
            columns=dict(self=own,entities=entities,entity_mask=mask,factors=factors,
                         pointer_map=pointers,old_logp=old_logp,old_value=value,
                         actor_mask=actor,advantage=advantage,returns=advantage+value)
            for f,x in enumerate(legal): columns[f"legal{f}"]=x
            for start in range(0,len(data),sequence):
                end=min(start+sequence,len(data))
                self.sequences.append((hidden[start].copy(),{k:v[start:end].copy() for k,v in columns.items()}))

    def collate(self, device):
        b=len(self.sequences); t=max(len(x[1]["self"]) for x in self.sequences)
        if not b: raise ValueError("No trajectory data")
        out={}; mask=torch.zeros((b,t),dtype=torch.bool,device=device)
        initial=torch.from_numpy(np.stack([x[0] for x in self.sequences])).to(device)
        for i,(_,columns) in enumerate(self.sequences):
            n=len(columns["self"]); mask[i,:n]=True
            for k,x in columns.items():
                typ=torch.bool if k in ("entity_mask","actor_mask") or k.startswith("legal") else torch.long if k in ("factors","pointer_map") else torch.float32
                if k not in out:
                    out[k]=torch.full((b,t,*x.shape[1:]),-1 if k=="pointer_map" else 0,dtype=typ,device=device)
                out[k][i,:n]=torch.from_numpy(x).to(device=device,dtype=typ)
        out["step_mask"]=mask
        out["legal_factor_masks"]=[out.pop(f"legal{i}") for i in range(6)]
        return out,initial

def update(model, batch, hidden, opt):
    result=model(batch,hidden,strict=True)
    actor=batch["actor_mask"] & batch["step_mask"]
    steps=batch["step_mask"]
    if not actor.any(): raise ValueError("No policy decisions")
    advantage=batch["advantage"][actor]
    advantage=(advantage-advantage.mean())/(advantage.std(unbiased=False)+1e-8)
    ratio=(result["log_prob"][actor]-batch["old_logp"][actor]).exp()
    loss_actor=-torch.minimum(ratio*advantage,ratio.clamp(.8,1.2)*advantage).mean()
    loss_value=.5*(result["value"][steps]-batch["returns"][steps]).square().mean()
    entropy=result["entropy"][actor].mean()
    loss=loss_actor+.5*loss_value-.01*entropy
    opt.zero_grad(set_to_none=True); loss.backward()
    norm=torch.nn.utils.clip_grad_norm_(model.parameters(),.5)
    if not torch.isfinite(norm): raise RuntimeError("Non-finite optimizer gradient")
    opt.step()
    return dict(loss=loss.item(),actor_loss=loss_actor.item(),critic_loss=loss_value.item(),entropy=entropy.item(),gradient_norm=norm.item())

def collect(model, out, jobs, ticks, workers):
    out.mkdir(parents=True,exist_ok=True)
    def worker(seed,seat):
        command=["node","tools/collect-world-rollout.mjs",str(model),str(out),str(seed),str(ticks),str(seat)]
        p=subprocess.run(command,capture_output=True,text=True,check=True)
        data=json.loads(p.stdout.strip().splitlines()[-1])
        return out/(data["result"]["matchId"]+".json")
    start=time.monotonic()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        paths=list(pool.map(lambda x:worker(*x),jobs))
    return paths, time.monotonic()-start

def main(args):
    # Test a bounded collection only; throw rather than accidentally running a long training job.
    if not 1 <= args.ticks <= 256 or not 1 <= args.workers <= 2:
        raise ValueError("Preflight limits: <=256 ticks, <=2 CPU workers")
    if args.device=="cuda" and not torch.cuda.is_available(): raise RuntimeError("No CUDA")
    torch.set_num_threads(1)
    torch.set_float32_matmul_precision("highest")
    torch.use_deterministic_algorithms(True)
    seed_training(131)
    model_path=Path(args.model).resolve()
    out=Path(args.out).resolve()
    paths,collect_seconds=collect(model_path,out,[(311,-1),(312,0)],args.ticks,args.workers)
    start=time.monotonic()
    data=RolloutBatch(model_path,paths,32)
    batch,hidden=data.collate(args.device)
    batch_seconds=time.monotonic()-start
    model=(TorchMLPPolicy if data.model.get("architecture")=="mlp3" else TorchRecurrentPolicy)(data.model,device=args.device)
    opt=torch.optim.Adam(model.parameters(),lr=3e-4)
    start=time.monotonic()
    with torch.no_grad():
        result=model(batch,hidden,strict=True)
        actor=batch["actor_mask"] & batch["step_mask"]
        steps=batch["step_mask"]
        ratio_error=(result["log_prob"][actor].sub(batch["old_logp"][actor]).exp()-1).abs().max().item()
        value_error=(result["value"][steps]-batch["old_value"][steps]).abs().max().item()
    if ratio_error > 3e-4 or value_error > 3e-4:
        raise AssertionError(f"Actual rollout model mismatch ratio={ratio_error},value={value_error}")
    if args.device=="cuda": torch.cuda.synchronize()
    forward_seconds=time.monotonic()-start
    before=model.weights.detach().clone()
    start=time.monotonic()
    metrics=update(model,batch,hidden,opt)
    if args.device=="cuda": torch.cuda.synchronize()
    update_seconds=time.monotonic()-start
    if torch.equal(before,model.weights.detach()): raise RuntimeError("No optimizer update")
    save_checkpoint(out/"preflight-only.pt",model,opt,{"stage":"preflight-only","updates":1,"seed":131,"model_sha":data.sha,"production":False})
    (out/"preflight-only-model.json").write_text(json.dumps(model.export(),separators=(",",":")))
    report=dict(stage="preflight-only",device=args.device,model_sha=data.sha,
                cpu_workers=args.workers,ticks=sum(x["ticks"] for x in data.stats),
                records=int(steps.sum()),policy_decisions=int(actor.sum()),continuations=int(steps.sum()-actor.sum()),
                ratio_max_error=ratio_error,value_max_error=value_error,
                collect_seconds=collect_seconds,batch_seconds=batch_seconds,forward_seconds=forward_seconds,
                update_seconds=update_seconds,metrics=metrics,
                peak_gpu_bytes=torch.cuda.max_memory_allocated() if args.device=="cuda" else None,
                outcomes=data.stats,promotion=False)
    (out/"report.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--model",required=True)
    parser.add_argument("--out",required=True)
    parser.add_argument("--ticks",type=int,default=64)
    parser.add_argument("--workers",type=int,default=2)
    parser.add_argument("--device",choices=["cpu","cuda"],default="cpu")
    main(parser.parse_args())
