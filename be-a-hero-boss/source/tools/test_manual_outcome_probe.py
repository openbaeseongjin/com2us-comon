import unittest
import numpy as np
from manual_outcome_probe import window_target, average_precision

class OutcomeProbeTest(unittest.TestCase):
    def test_post_tick_inclusion(self):
        prefix=np.array([[0.,0.],[.1,0.],[.3,0.],[.3,.2]])
        np.testing.assert_allclose(window_target(prefix,2,2,3),[.2,.2])
        self.assertIsNone(window_target(prefix,2,3,3))
    def test_tied_average_precision(self):
        self.assertAlmostEqual(average_precision(np.array([1.,0.,1.,0.]),np.ones(4)),.5)
        self.assertIsNone(average_precision(np.zeros(3),np.ones(3)))

if __name__=='__main__':unittest.main()
