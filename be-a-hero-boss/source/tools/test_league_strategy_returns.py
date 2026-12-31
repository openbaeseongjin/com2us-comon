import unittest
from league_strategy_returns import auxiliary_returns, CHANNELS

class ReturnsTest(unittest.TestCase):
    def test_full_outcome_credit(self):
        rows = [{"auxiliaryRewards":[0,0]} for _ in range(1200)] + [{"auxiliaryRewards":[0.6,0.4]}]
        ep = {"auxiliaryChannels":CHANNELS,"auxiliaryTotals":[0.6,0.4],"terminal":True,"steps":rows}
        self.assertEqual(auxiliary_returns(ep,[0,0])[0],[0.6,0.4])
        with self.assertRaises(ValueError): auxiliary_returns(ep,[0,0.1])
        ep["terminal"]=False
        self.assertEqual(auxiliary_returns(ep,[0.8,0.8])[0],[1,1])
        ep["auxiliaryTotals"]=[0,0]
        with self.assertRaises(ValueError): auxiliary_returns(ep,[0,0])

if __name__=='__main__': unittest.main()
