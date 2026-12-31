"""Build a replay-certified dataset index separating skill success and race success.

The index never copies hidden raw game state into policy observations. Actual
source files remain linked by hashes. Full wins may supply winning strategy
examples; local successes in losses or censored episodes are skill evidence,
not winning strategies. A terminal loss is not the same as a censored example.
"""
import argparse
import hashlib
import json
from pathlib import Path
from manual_demo_bc import read_episode, verify_replay


def sha(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''):h.update(chunk)
    return h.hexdigest()


def terminal(info, local_id):
    winner=info['winner']
    if info['truncated']:
        if winner is not None:raise ValueError('Censored episode reports terminal winner')
        return {'status':'censored','reward':None,'terminalTick':None,'winner':None}
    if not winner or winner['tick']!=info['ticks']:raise ValueError('Invalid terminal certificate')
    won=winner['playerId']==local_id
    return {'status':'win' if won else 'loss','reward':1 if won else -1/3,'terminalTick':winner['tick'],'winner':winner['playerId']}


def phase_spans(rows):
    spans=[]
    for row in rows:
        if not spans or spans[-1]['phase']!=row['phase']:
            spans.append({'phase':row['phase'],'startTick':row['tick'],'lastDecisionTick':row['tick']})
        else:spans[-1]['lastDecisionTick']=row['tick']
    return spans


def episode(path, cert, projection, goals, audit, defense, model_hash):
    rows,info=read_episode(projection,model_hash,'segment')
    certificate=json.loads(cert.read_bytes());g=json.loads(goals.read_bytes());a=json.loads(audit.read_bytes())
    if sha(path)!=info['rawSha256'] or not verify_replay(info,certificate):raise ValueError('Raw replay identity mismatch')
    with path.open('r',encoding='utf8') as f:header=json.loads(next(f))
    if (g['schema']!='bearo-outcome-goals-v1' or g['rawSha256']!=info['rawSha256'] or g['projectionSha256']!=sha(projection)
        or g['modelSha256']!=model_hash or g['matchId']!=info['matchId'] or g['seed']!=info['seed']
        or g['verifierCommit']!=certificate['verifierCommit'] or a['rawSha256']!=info['rawSha256']
        or a['ticks']!=info['ticks'] or a['alternate']['growthObjective']!='equipped-gear-v2'):
        raise ValueError('Derived data identity mismatch')
    matches=[r for r in defense['episodes'] if r['rawSha256']==info['rawSha256'] and r['verifierCommit']==certificate['verifierCommit']]
    if len(matches)!=1:raise ValueError('Missing defense outcome audit')
    d=matches[0];outcome=terminal(info,header['localId']);labels=[]
    for x in g['labels']:
        if not 1<=x['tick']<=info['ticks'] or x['labelMask'][:1]!=[True] or any(x['labelMask'][2:]):
            raise ValueError('Only actual partial prefix labels are allowed')
        if any(not x['tick']<=e['outcomeTick']<=info['ticks'] for e in x['evidence']):raise ValueError('Invalid outcome chronology')
        labels.append({'tick':x['tick'],'phase':x['phase'],'intent':x['factors'][0],
                       'target':x['factors'][1] if x['labelMask'][1] else None,
                       'evidence':x['evidence'],'skillPrefixEvidence':True,'winningStrategyEvidence':outcome['status']=='win',
                       'ticksToTerminalAfterOutcome':None if outcome['terminalTick'] is None else outcome['terminalTick']-max(e['outcomeTick'] for e in x['evidence'])})
    return {'matchId':info['matchId'],'seed':info['seed'],'ticks':info['ticks'],'verifierCommit':certificate['verifierCommit'],
            'files':{k:{'name':p.name,'sha256':sha(p)} for k,p in [('raw',path),('certificate',cert),('projection',projection),('goals',goals),('growthAudit',audit)]},
            'terminal':outcome,'phaseSpans':phase_spans(rows),'growth':a['alternate']['totals'][0],
            'bossProgress':a['alternate']['totals'][1],'metrics':a['metrics'],'ownAndRivalProvenance':a['sameLifeProvenance'],
            'goalLabels':labels,'guardSuccesses':d['guardSuccesses'],'shadowEncounters':d['shadowEncounters'],
            'castleDefense':d.get('castleDefense',{})}


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--model',type=Path,required=True);p.add_argument('--defense',type=Path,required=True)
    p.add_argument('--episode',type=Path,nargs=5,action='append',required=True);p.add_argument('--report',type=Path,required=True);args=p.parse_args()
    m=sha(args.model);d=json.loads(args.defense.read_bytes());assert d['schema']=='manual-defense-evidence-v1'
    episodes=[episode(*group,d,m) for group in args.episode]
    if len({e['matchId'] for e in episodes})!=len(episodes) or len({e['seed'] for e in episodes})!=len(episodes) or len({e['verifierCommit'] for e in episodes})!=1:
        raise ValueError('Split must use independent matches and one verifier')
    report={'schema':'manual-strategy-dataset-index-v1','modelSha256':m,'defenseSha256':sha(args.defense),
            'episodes':episodes,'winningStrategyEpisodes':sum(e['terminal']['status']=='win' for e in episodes),
            'terminalLossEpisodes':sum(e['terminal']['status']=='loss' for e in episodes),
            'censoredEpisodes':sum(e['terminal']['status']=='censored' for e in episodes),'totalTicks':sum(e['ticks'] for e in episodes),
            'skillPrefixLabels':sum(len(e['goalLabels']) for e in episodes),'promotionEligible':False}
    with args.report.open('x',encoding='utf8') as out:json.dump(report,out,indent=2,allow_nan=False)
    print(json.dumps({k:v for k,v in report.items() if k!='episodes'},indent=2))

if __name__=='__main__':main()
