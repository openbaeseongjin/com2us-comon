import unittest
from manual_defense_evidence import inspect, castle_inspect

def row(t,parry,flash=0,edge=False,guarded=False,buffer=0):
    return {'tick':t,'humanActions':[{'type':'input','value':{'parryPressed':True}}] if edge else [],
      'rawEvents':[{'events':[{'id':'p','type':'hunt-hurt','guarded':True,'damage':2,'monster':'wolf','source':'rush'}]}] if guarded else [],
      'observation':{'content':{'world':{'players':[{'id':'p','place':'field','battle':{'hero':{'parryMs':parry,'parryFlashMs':flash,'parryBufferMs':buffer}}}]}}}}

class DefenseEvidenceTest(unittest.TestCase):
    def test_direct_success(self):
        result=inspect([row(1,0,edge=True),row(2,160,guarded=True),row(3,0,flash=350)],'p')
        self.assertEqual(result['guardSuccesses'][0]['decisionTick'],1)
        self.assertEqual(result['guardSuccesses'][0]['outcomeTick'],2)
    def test_buffered_not_actor_label(self):
        result=inspect([row(1,0,edge=True),row(2,0,buffer=100),row(3,160,guarded=True),row(4,0,flash=350)],'p')
        self.assertEqual(result['guardSuccesses'],[])
        self.assertEqual(len(result['unmatchedGuardedHits']),1)
    def test_noncontact_not_failure(self):
        result=inspect([row(1,0,edge=True),row(2,160),row(3,0)],'p')
        self.assertTrue(result['guardEdges'][0]['activated'])
        self.assertEqual(result['guardSuccesses'],[])


def castle(t, air=0, parry=0, flash=0, hp=100, edge=None, events=(), owner='p', damage=0):
    return {'tick':t, 'humanActions':[{'type':'input','value':{edge:True}}] if edge else [],
            'rawEvents':[{'type':'battle','events':list(events)}],
            'observation':{'challenge':{'id':1,'playerId':owner},'arena':{'hero':{'air':air,'hp':hp,'parryMs':parry,'parryFlashMs':flash},'damageDealt':damage},'content':{'world':{'players':[{'id':'p','place':'castle'}]}}}}

class CastleDefenseTest(unittest.TestCase):
    def test_real_guard_and_jump(self):
        rows=[castle(1,edge='parryPressed'),castle(2,parry=160,events=[{'type':'hurt','guarded':True,'damage':5,'source':'cleave'}]),castle(3,flash=350,hp=95,edge='jump',events=[{'type':'jump'}]),castle(4,air=1,hp=95,events=[{'type':'airClear'}]),castle(5,air=1,hp=95)]
        result=castle_inspect(rows,'p')
        self.assertEqual(result['guardSuccesses'],[{'decisionTick':1,'outcomeTick':2,'damage':5,'source':'cleave'}])
        self.assertEqual(result['jumpSuccesses'],[{'decisionTick':3,'outcomeTick':4}])
    def test_air_clear_after_damage_is_not_defense(self):
        rows=[castle(1,edge='jump',events=[{'type':'jump'}]),castle(2,air=1,events=[{'type':'hurt','damage':20}]),castle(3,air=0,hp=80,events=[{'type':'airClear'}]),castle(4,hp=80)]
        result=castle_inspect(rows,'p')
        self.assertEqual(result['jumpSuccesses'],[])
        self.assertEqual(result['unmatchedAirClears'],[{'outcomeTick':3}])
    def test_rival_arena_is_not_own_demonstration(self):
        rows=[castle(1,edge='parryPressed',owner='r'),castle(2,parry=160,owner='r',events=[{'type':'hurt','guarded':True,'damage':5,'source':'cleave'}]),castle(3,flash=350,hp=95,owner='r')]
        self.assertEqual(castle_inspect(rows,'p')['guardSuccesses'],[])
if __name__=='__main__':unittest.main()
