"""Outcome-attributed defense and shadow examples from exact UI recordings.

A button edge is not a successful guard. A positive only links an observed
same-tick guard activation to a later committed guarded hurt event; buffered
or unmatched events remain evidence, never negative action labels.
"""
import argparse
import hashlib
import json
from pathlib import Path


def player(row, id):
    return next(p for p in row['observation']['content']['world']['players'] if p['id']==id)


def own_events(row, id):
    return [e for batch in row['rawEvents'] for e in batch.get('events', []) if e.get('id')==id]


def inspect(rows, id):
    edges, successes, unmatched, shadow = [], [], [], []
    active=None; encounter=None
    for r, nxt in zip(rows, rows[1:]):
        p,q=player(r,id),player(nxt,id); tick=r['tick']
        if p['place']=='field' and q['place']=='field':
            a,b=p['battle']['hero'],q['battle']['hero']
            edge=any(ac['type']=='input' and ac['value'].get('parryPressed') is True for ac in r['humanActions'])
            activated=b['parryMs']>a['parryMs']
            if edge:
                edges.append({'tick':tick,'activated':activated,'buffered':not activated and b['parryBufferMs']>0})
            if activated:
                active=tick if edge and not a['parryMs'] else None
            for event in own_events(r,id):
                if event['type']!='hunt-hurt' or not event.get('guarded'):
                    continue
                result={'outcomeTick':tick,'damage':event['damage'],'monster':event['monster'],'source':event['source']}
                if active is not None and a['parryMs']>0 and b['parryMs']==0 and b['parryFlashMs']>0:
                    successes.append({'decisionTick':active,**result});active=None
                else:
                    unmatched.append(result)
            if b['parryMs']==0:
                active=None
        else:
            active=None
        if p['place']!='shadow' and q['place']=='shadow':
            encounter={'entryTick':tick,'damageSteps':[],'exitTick':None,'result':None}
            shadow.append(encounter)
        if p['place']=='shadow' and encounter is not None:
            s=next(a for a in r['observation']['arena']['shadows'] if a['id']==id)
            if q['place']=='shadow':
                t=next(a for a in nxt['observation']['arena']['shadows'] if a['id']==id)
                if t['damageDealt']>s['damageDealt']:
                    encounter['damageSteps'].append({'tick':tick,'damage':t['damageDealt']-s['damageDealt']})
            else:
                encounter['exitTick']=tick;encounter['result']=q.get('shadowResult');encounter=None
    return {'guardEdges':edges,'guardSuccesses':successes,'unmatchedGuardedHits':unmatched,'shadowEncounters':shadow}


def replay_audit(path, certificate):
    data=path.read_bytes(); cert=json.loads(certificate.read_bytes()); raw=[json.loads(x) for x in data.splitlines()]
    header,footer=raw[0],raw[-1]; rows=raw[1:-1]
    if (cert.get('schema')!='bearo-demo-replay-verification-v1' or header['source']!='manual-local-ui'
            or cert['rawSha256']!=hashlib.sha256(data).hexdigest() or cert['matchId']!=header['matchId']
            or cert['seed']!=header['seed'] or cert['exactPreStates']!=len(rows) or cert['exactAllInputs']!=len(rows)
            or cert['ticks']!=footer['ticks'] or cert['winner']!=footer['winner'] or cert['truncated']!=footer['truncated']
            or any(cert.get(k)!=header['product'].get(k) for k in ('version','build','sourceBase','gameKit','pace'))):
        raise ValueError('Exact replay certification required')
    if any(row['tick']!=i or row['observation']['tick']!=i-1 for i,row in enumerate(rows,1)):
        raise ValueError('Bad tick sequence')
    return {'matchId':header['matchId'],'seed':header['seed'],'ticks':len(rows),'rawSha256':cert['rawSha256'],
            'verifierCommit':cert['verifierCommit'],**inspect(rows,header['localId'])}


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--episode',nargs=2,type=Path,action='append',required=True);p.add_argument('--report',type=Path,required=True);a=p.parse_args()
    result=[replay_audit(*group) for group in a.episode]
    if len({r['matchId'] for r in result})!=len(result) or len({r['seed'] for r in result})!=len(result) or len({r['verifierCommit'] for r in result})!=1:
        raise ValueError('Require independent matches with same verifier')
    report={'schema':'manual-defense-evidence-v1','episodes':result}
    with a.report.open('x',encoding='utf8') as f:json.dump(report,f,indent=2)
    print(json.dumps(report,indent=2))

if __name__=='__main__':main()
