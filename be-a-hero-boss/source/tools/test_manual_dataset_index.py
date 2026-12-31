import unittest
from manual_dataset_index import terminal,phase_spans

class DatasetIndexTest(unittest.TestCase):
    def test_terminal_vs_censored(self):
        self.assertIsNone(terminal({'truncated':True,'winner':None,'ticks':10},'p')['reward'])
        self.assertAlmostEqual(terminal({'truncated':False,'winner':{'tick':10,'playerId':'x'},'ticks':10},'p')['reward'],-1/3)
        self.assertEqual(terminal({'truncated':False,'winner':{'tick':10,'playerId':'p'},'ticks':10},'p')['reward'],1)
    def test_phase_span_does_not_join_reentry(self):
        r=phase_spans([{'tick':1,'phase':'village'},{'tick':2,'phase':'village'},{'tick':3,'phase':'field'},{'tick':4,'phase':'village'}])
        self.assertEqual([(x['startTick'],x['lastDecisionTick']) for x in r],[(1,2),(3,3),(4,4)])

if __name__=='__main__':unittest.main()
