"""Read-only outcome prediction preflight on certified assistant gameplay.

No imitation action labels are required. Predict finite-horizon additive growth
outcomes from current observations, not terminal wins or on-policy values.
Whole-match holdouts; right-censored windows discarded. No runtime export.
"""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
from manual_demo_bc import read_episode, verify_replay

PHASES = ('village', 'field', 'castle', 'shadow', 'dead')
HORIZONS = (100, 400)
CHANNELS = ('growth', 'bossProgress')
STRIDE = 20


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def window_target(prefix, tick, horizon, observed):
    # Projection tick t contains pre-state t-1, while reward tick t is
    # confirmed by the next certified pre-state. No future beyond the last
    # actually observed state can be assumed, even with an observed reward.
    end = tick + horizon - 1
    if end > observed:
        return None
    return prefix[end] - prefix[tick - 1]


def load_episode(proj, embedding, cert, audit, model_hash):
    rows, info = read_episode(proj, model_hash, 'segment')
    certificate = json.loads(cert.read_bytes())
    if not verify_replay(info, certificate):
        raise ValueError('Missing exact replay verification')
    emb = json.loads(embedding.read_bytes())
    if (emb['selection'] != 'all-phases' or emb['modelSha256'] != model_hash
            or emb['projectionSha256'] != digest(proj) or emb['rawSha256'] != info['rawSha256']
            or emb['matchId'] != info['matchId'] or emb['seed'] != info['seed']
            or emb['ticks'] != len(rows) or len(emb['rows']) != len(rows)):
        raise ValueError('Embedding identity mismatch')
    outcome = json.loads(audit.read_bytes())
    if (outcome['rawSha256'] != info['rawSha256'] or outcome['ticks'] != len(rows)
            or outcome['observedPostTicks'] != len(rows) - 1 or tuple(outcome['channels']) != CHANNELS
            or outcome['alternate']['growthObjective'] != 'equipped-gear-v2'):
        raise ValueError('An incompatible reward audit')
    rewards = np.zeros((len(rows), len(CHANNELS)), dtype=np.float64)
    seen = set()
    for event in outcome['alternate']['positive']:
        tick, value = event['tick'], np.asarray(event['reward'], dtype=float)
        if tick in seen or not 1 <= tick <= outcome['observedPostTicks'] or value.shape != (2,) or not np.isfinite(value).all() or (value < 0).any():
            raise ValueError('Bad reward window')
        seen.add(tick)
        rewards[tick] = value
    prefix = rewards.cumsum(axis=0)
    if not np.allclose(prefix[-1], outcome['alternate']['totals'], atol=1e-8, rtol=0) or (prefix[-1] > 1+1e-8).any():
        raise ValueError('Reward sum mismatch')
    samples = {h: [] for h in HORIZONS}
    for row, e in zip(rows, emb['rows'], strict=True):
        tick = row['tick']
        if e['tick'] != tick or len(e['hidden']) != 128 or not np.isfinite(e['hidden']).all():
            raise ValueError('Bad frozen embedding')
        if (tick - 1) % STRIDE:
            continue
        rem = np.clip(1 - prefix[tick-1], 0, 1)
        phase = PHASES.index(row['phase'])
        for horizon in HORIZONS:
            y = window_target(prefix, tick, horizon, outcome['observedPostTicks'])
            if y is None:
                continue
            if (y < -1e-8).any() or (y > rem + 1e-8).any():
                raise ValueError('Future beyond available reward')
            samples[horizon].append({'tick':tick, 'phase':phase, 'self':row['observation']['self'],
                                     'hidden':e['hidden'], 'remaining':rem, 'y':np.clip(y,0,rem)})
    return {'matchId':info['matchId'], 'seed':info['seed'], 'rawSha256':info['rawSha256'],
            'ticks':info['ticks'], 'verifier':certificate['verifierCommit'], 'samples':samples,
            'totals':prefix[-1].tolist()}


def arrays(samples, channel, feature=None):
    phase = np.array([r['phase'] for r in samples])
    rem = np.array([r['remaining'][channel] for r in samples])
    y = np.array([r['y'][channel] for r in samples])
    if feature is None:
        return phase, rem, y
    data = np.array([r[feature] if feature != 'combined' else r['self']+r['hidden'] for r in samples])
    # The actual observed-to-date reward is available as causal history, not
    # future labels. Give it to the model AND the simple comparator.
    return np.column_stack([np.eye(len(PHASES))[phase], rem, data]), rem, y


def phase_prior(train, held, ch):
    phase, rem, y = arrays(train,ch); ph, r, _ = arrays(held,ch)
    result = np.zeros(len(held))
    for i,p in enumerate(ph):
        eligible = (rem > 1e-8) & (phase == p)
        # Fall back to train-only global rate if no phase examples.
        if not eligible.any(): eligible = rem > 1e-8
        result[i] = r[i] * (y[eligible] / rem[eligible]).mean() if eligible.any() else 0
    return result


def sigmoid(x):
    return 1 / (1 + np.exp(-np.clip(x, -40, 40)))


def fit(train, held, ch, feature):
    x, rem, y = arrays(train, ch, feature); v, vr, _ = arrays(held, ch, feature)
    mean, std = x.mean(axis=0), np.maximum(x.std(axis=0), .05)
    x, v = np.clip((x-mean)/std,-8,8), np.clip((v-mean)/std,-8,8)
    rng = np.random.default_rng(17)
    params = [rng.normal(0,1/np.sqrt(x.shape[1]),(x.shape[1],16)), np.zeros(16),
              rng.normal(0,1/4,16), np.zeros(1)]
    mom = [np.zeros_like(p) for p in params]; var = [np.zeros_like(p) for p in params]
    for step in range(1,51):
        w,b,q,c=params; h=np.tanh(x@w+b); s=sigmoid(h@q+c); pred=rem*s
        d=2*(pred-y)*rem*s*(1-s)/len(x)
        dh=d[:,None]*q*(1-h*h)
        gradients=[x.T@dh,dh.sum(axis=0),h.T@d,np.array([d.sum()])]
        for i,g in enumerate(gradients):
            mom[i]=.9*mom[i]+.1*g; var[i]=.999*var[i]+.001*g*g
            params[i]-=.003*(mom[i]/(1-.9**step))/(np.sqrt(var[i]/(1-.999**step))+1e-8)
    w,b,q,c=params
    return vr*sigmoid(np.tanh(v@w+b)@q+c)


def average_precision(y,p):
    positive=y>1e-8
    if not positive.any(): return None
    # Group score ties (do not give an arbitrary order an advantage).
    order=np.argsort(-p,kind='stable'); a=positive[order]; scores=p[order]
    ends=np.flatnonzero(np.r_[scores[:-1]!=scores[1:],True]); tp=np.cumsum(a)[ends]
    return float(np.sum(np.diff(np.r_[0,tp])*tp/(ends+1))/tp[-1])


def measures(y,p):
    return {'mae':float(np.mean(np.abs(y-p))), 'mse':float(np.mean((y-p)**2)),
            'positiveAP':average_precision(y,p), 'samples':len(y), 'positive':int((y>1e-8).sum())}


def compare(episodes):
    if len({e['matchId'] for e in episodes}) != len(episodes) or len({e['seed'] for e in episodes}) != len(episodes) or len({e['verifier'] for e in episodes}) != 1:
        raise ValueError('Need independent matches, seeds and common verifier')
    folds=[]
    for horizon in HORIZONS:
        for ch,name in enumerate(CHANNELS):
            positive_matches=sum(any(r['y'][ch]>1e-8 for r in e['samples'][horizon]) for e in episodes)
            # Repeated windows from a single match do not represent diverse
            # demonstrations. No head training without two positive training
            # matches AND a positive independent holdout in all folds.
            if positive_matches < len(episodes) or len(episodes)<3:
                folds.append({'horizon':horizon,'channel':name,'positiveMatches':positive_matches,'skip':'insufficient independent positive matches'});continue
            for i,held in enumerate(episodes):
                train=[r for j,e in enumerate(episodes) if j!=i for r in e['samples'][horizon]]; valid=held['samples'][horizon]
                _,_,y=arrays(valid,ch)
                result={'horizon':horizon,'channel':name,'heldSeed':held['seed'],'phasePrior':measures(y,phase_prior(train,valid,ch))}
                for feature in ('self','hidden','combined'):
                    result[feature]=measures(y,fit(train,valid,ch,feature))
                folds.append(result)
    return folds


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--model',type=Path,required=True)
    p.add_argument('--episode',nargs=4,type=Path,action='append',required=True,metavar=('PROJECTION','EMBEDDING','CERT','AUDIT'))
    p.add_argument('--report',type=Path,required=True);args=p.parse_args()
    episodes=[load_episode(*group,digest(args.model)) for group in args.episode]
    report={'schema':'manual-outcome-probe-v1','sampleStrideTicks':STRIDE,'horizonsTicks':HORIZONS,
            'objective':'equipped-gear-v2','episodes':[dict((k,v) for k,v in e.items() if k!='samples') for e in episodes],
            'folds':compare(episodes),'promotionEligible':False}
    with args.report.open('x',encoding='utf8') as f:json.dump(report,f,indent=2,allow_nan=False)
    print(json.dumps(report,indent=2,allow_nan=False))

if __name__=='__main__':main()
