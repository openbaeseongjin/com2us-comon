"""Audit actual field tick controls and test action-timing imitation.

The authority's world.controls ORs edge presses, takes the last held packet,
and clears edges after stepHunt. A tick without a packet continues held
controls until expiry; it is not necessarily idle. The fold below is audited
against the next exact-replay pre-state, with no authority/game mutations.
"""

import argparse
import json
import math
from pathlib import Path

import numpy as np

from manual_control_probe import sha, Corpus
from manual_demo_bc import field_success_ticks, read_episode, verify_replay

EDGES = ("attackPressed", "heavyPressed", "parryPressed", "jump", "dodge")
NAMES = ("startMove", "stopMove", "changeMove", "changeAim", "startHeavyHold", "stopHeavyHold", *EDGES)


class EffectiveFieldControls:
    @staticmethod
    def held(value):
        return (
            float(value.get("moveX", 0)), float(value.get("moveY", 0)),
            value.get("heading"), bool(value.get("heavyHeld", False)),
            bool(value.get("aimBoss", False)),
        )

    @staticmethod
    def moving(vector):
        return math.hypot(*vector[:2]) > 1e-6

    @classmethod
    def audit(cls, pre, post, actions, tick):
        """Verified semantic continuation/edge targets, not guessed idle labels."""
        old = cls.held(pre["input"])
        packets = [a["value"] for a in actions if a["type"] == "input"]
        expired = tick - pre["lastInput"] > 10
        expected = cls.held(packets[-1] if packets else {} if expired else pre["input"])
        actual = cls.held(post["input"])
        if expected != actual or any(post["input"].get(k, False) for k in EDGES):
            raise ValueError(f"Effective input fold mismatch at {tick}")
        edges = [any(packet.get(k, False) for packet in packets) for k in EDGES]
        before_move, after_move = cls.moving(old), cls.moving(actual)
        # Expiration is an engine safety behavior, not a demonstrated
        # intentional release. Keep it observable, but do not teach as such.
        intentional = bool(packets) or not expired
        changed_move = before_move and after_move and math.hypot(old[0]-actual[0], old[1]-actual[1]) > 1e-4
        aim_present = old[2] is not None and actual[2] is not None
        delta = math.atan2(math.sin(actual[2]-old[2]), math.cos(actual[2]-old[2])) if aim_present else 0
        target = [not before_move and after_move, before_move and not after_move, changed_move,
                  abs(delta)>math.radians(15), not old[3] and actual[3], old[3] and not actual[3], *edges]
        mask = [intentional and not before_move, intentional and before_move,
                intentional and before_move and after_move, intentional and aim_present,
                intentional and not old[3], intentional and old[3], *([True]*len(edges))]
        return {"target": target, "mask": mask, "packets": len(packets),
                "continuedMoveNoPacket": not packets and before_move and after_move,
                "expiryNoPacket": not packets and expired and old != actual,
                "noPacket": not packets}


class TimingCorpus:
    @staticmethod
    def read(archive, cert_file, projection, embedding, model_hash):
        rows, info = read_episode(projection, model_hash, "segment")
        cert = json.loads(cert_file.read_bytes())
        if not verify_replay(info, cert) or sha(archive) != info["rawSha256"] or not info["ownKillPickupForgeChain"]:
            raise ValueError("Expected exact certified growth demonstration")
        info["verifiedCommit"] = cert["verifierCommit"]
        emb = json.loads(embedding.read_bytes())
        if (emb["schema"] != "bearo-manual-control-embedding-v1" or emb["selection"] != "all-field"
                or emb["modelSha256"] != model_hash or emb["projectionSha256"] != sha(projection)
                or any(emb[k] != info[k] for k in ("rawSha256", "matchId", "seed", "ticks"))):
            raise ValueError("Embedding/projection mismatch")
        by_tick = {r["tick"]: r["hidden"] for r in emb["rows"]}
        expected = {r["tick"] for r in rows if r["phase"] == "field"}
        if set(by_tick) != expected or len(by_tick) != len(emb["rows"]):
            raise ValueError("Missing all-field observations")
        with archive.open(encoding="utf8") as f:
            raw = [json.loads(l) for l in f]
        header, trace, footer = raw[0], raw[1:-1], raw[-1]
        if header["localId"] != "player" or footer["ticks"] != len(rows):
            raise ValueError("Unexpected manual archive")
        def player(row):
            return next(p for p in row["observation"]["content"]["world"]["players"] if p["id"] == header["localId"])
        selected = field_success_ticks(rows)
        x, y, m, direct = [], [], [], []
        counts = dict(allAudited=0, selected=0, noPacket=0, continuedMoveNoPacket=0, multiPacket=0, expiryNoPacket=0)
        for row, following in zip(trace[:-1], trace[1:], strict=True):
            tick = row["tick"]
            a, b = player(row), player(following)
            if a["place"] != "field" or b["place"] != "field":
                continue
            label = EffectiveFieldControls.audit(a, b, row["humanActions"], tick)
            counts["allAudited"] += 1
            if tick not in selected:
                continue
            counts["selected"] += 1
            for key in ("noPacket", "continuedMoveNoPacket", "expiryNoPacket"):
                counts[key] += int(label[key])
            counts["multiPacket"] += int(label["packets"] > 1)
            x.append(by_tick[tick])
            direct.append(rows[tick-1]['observation']['self'])
            y.append(label["target"])
            m.append(label["mask"])
        x, y, m = np.asarray(x), np.asarray(y, dtype=float), np.asarray(m, dtype=bool)
        if not len(x) or not np.isfinite(x).all() or y.shape != m.shape or y.shape[1] != len(NAMES):
            raise ValueError("Invalid timing corpus")
        counts["labelSupport"] = {name: {"positive": int((y[:,i]*m[:,i]).sum()), "eligible": int(m[:,i].sum())}
                                  for i,name in enumerate(NAMES)}
        return x, y, m, info, counts, np.asarray(direct)


class TimingHead:
    """Binary action-change decisions with opportunity-conditioned masks."""
    def __init__(self, x, y, mask, balanced=False):
        self.mean = x.mean(0)
        self.scale = np.maximum(x.std(0), .05)
        pos, total = (y*mask).sum(0), mask.sum(0)
        self.support = (pos>=5) & (total-pos>=5)
        self.prior = np.divide(pos,total,out=np.zeros_like(pos),where=total>0)
        self.mask = mask & self.support
        self.loss_weight = self.mask.astype(float)
        self.count = np.maximum(self.mask.sum(0),1)
        if balanced:
            for j in np.flatnonzero(self.support):
                self.loss_weight[:,j] *= np.where(y[:,j]==1,total[j]/(2*pos[j]),total[j]/(2*(total[j]-pos[j])))
        rng=np.random.default_rng(17)
        width=16
        prior=np.clip(self.prior,.01,.99)
        self.params=[rng.normal(0,1/np.sqrt(x.shape[1]),(x.shape[1],width)),np.zeros(width),
                     rng.normal(0,.1,(width,y.shape[1])),np.zeros(y.shape[1]) if balanced else np.log(prior/(1-prior))]

    def forward(self,x):
        z=(x-self.mean)/self.scale
        h=np.tanh(z@self.params[0]+self.params[1])
        logits=h@self.params[2]+self.params[3]
        return z,h,1/(1+np.exp(-np.clip(logits,-40,40)))

    def fit(self,x,y,epochs=50):
        first=[np.zeros_like(p) for p in self.params]
        second=[np.zeros_like(p) for p in self.params]
        for t in range(1,epochs+1):
            z,h,p=self.forward(x)
            d=(p-y)*self.loss_weight/self.count/max(1,self.support.sum())
            dh=(d@self.params[2].T)*(1-h*h)
            grads=[z.T@dh,dh.sum(0),h.T@d,d.sum(0)]
            for k,g in enumerate(grads):
                if not np.isfinite(g).all():
                    raise ValueError("Non-finite timing gradient")
                first[k]=.9*first[k]+.1*g
                second[k]=.999*second[k]+.001*g*g
                self.params[k]-=.003*(first[k]/(1-.9**t))/(np.sqrt(second[k]/(1-.999**t))+1e-8)

    def evaluate(self,x,y,mask):
        p=self.forward(x)[2]
        result={}
        for j in np.flatnonzero(self.support):
            active=mask[:,j]
            if not active.any():
                continue
            truth=y[active,j]==1
            pred=p[active,j]
            n_pos=int(truth.sum())
            order=np.argsort(-pred,kind="stable")
            a,p_sorted=truth[order],pred[order]
            boundaries=np.where(np.r_[p_sorted[1:]!=p_sorted[:-1],True])[0]
            tp=a.cumsum()[boundaries]
            ap=float((np.diff(np.r_[0,tp])/n_pos*tp/(boundaries+1)).sum()) if n_pos else None
            loss=lambda q: float(-np.mean(np.where(truth,np.log(np.clip(q,1e-6,1)),np.log(np.clip(1-q,1e-6,1)))))
            result[NAMES[j]]=dict(n=len(pred),positive=n_pos,ap=ap,priorAP=n_pos/len(pred),
                                  recall=float((truth&(pred>=.5)).sum()/n_pos) if n_pos else None,
                                  fpr=float((~truth&(pred>=.5)).sum()/(~truth).sum()) if (~truth).any() else None,
                                  logloss=loss(pred),priorLogloss=loss(self.prior[j]))
        return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model",type=Path,required=True)
    parser.add_argument("--episode",type=Path,nargs=4,action="append",required=True,
                        help="raw archive, replay certificate, projection, all-field embedding")
    parser.add_argument("--report",type=Path,required=True)
    args=parser.parse_args()
    if len(args.episode)<3:
        raise ValueError("At least three independent games for locked leave-one-match-out diagnostic")
    model_hash=sha(args.model)
    data=[TimingCorpus.read(*episode,model_hash) for episode in args.episode]
    for i,a in enumerate(data):
        for b in data[i+1:]:
            Corpus.compatible(a[3],b[3])
    results=[]
    for i,(xv,yv,mv,info,_,dv) in enumerate(data):
        train=[d for j,d in enumerate(data) if j!=i]
        x,y,m=[np.concatenate([d[k] for d in train]) for k in range(3)]
        variants={}
        direct = np.concatenate([d[5] for d in train])
        # Self features are available at the same pre-tick as the recurrent
        # representation. They may preserve timing signals that a failed
        # pretrained trunk did not learn to retain. No future values.
        for mode,balanced,train_x,valid_x in (
            ("ordinary",False,x,xv),("classBalanced",True,x,xv),
            ("directSelfOrdinary",False,direct,dv),("directSelfBalanced",True,direct,dv),
            ("skipSelfOrdinary",False,np.concatenate([x,direct],1),np.concatenate([xv,dv],1)),
            ("skipSelfBalanced",True,np.concatenate([x,direct],1),np.concatenate([xv,dv],1)),
        ):
            head=TimingHead(train_x,y,m,balanced)
            head.fit(train_x,y)
            variants[mode]=dict(inputWidth=train_x.shape[1],support=dict(zip(NAMES,map(bool,head.support))),
                                train=head.evaluate(train_x,y,m),validation=head.evaluate(valid_x,yv,mv))
        results.append(dict(heldOut=info["matchId"],trainRows=len(x),validationRows=len(xv),variants=variants))
    report=dict(schema="bearo-field-timing-probe-v1",modelSha256=model_hash,corpus=[dict(matchId=d[3]["matchId"],**d[4]) for d in data],
                folds=results,network=[data[0][0].shape[1],16,len(NAMES)],epochs=50,promotionEligible=False)
    with args.report.open("x",encoding="utf8") as f:
        json.dump(report,f,indent=2,allow_nan=False)
    print(json.dumps(report,indent=2))


if __name__=="__main__":main()
