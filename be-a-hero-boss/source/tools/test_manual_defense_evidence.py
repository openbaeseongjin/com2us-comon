import unittest
from manual_defense_evidence import inspect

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

if __name__=='__main__':unittest.main()
