import unittest
import numpy as np
from manual_timing_probe import EffectiveFieldControls, TimingHead, NAMES


class EffectiveControlsTest(unittest.TestCase):
    def test_nonpacket_continues_not_idle(self):
        state={"input":{"moveX":1,"heading":.3},"lastInput":2}
        label=EffectiveFieldControls.audit(state,state,[],3)
        self.assertTrue(label["noPacket"])
        self.assertTrue(label["continuedMoveNoPacket"])
        self.assertFalse(any(label["target"]))

    def test_last_hold_and_or_edges(self):
        pre={"input":{"moveX":1,"heading":.3},"lastInput":2}
        commands=[{"type":"input","value":{"attackPressed":True,"moveX":1,"heading":.3}},
                  {"type":"input","value":{"attackPressed":False,"moveX":0,"heading":.3,"heavyPressed":True}}]
        post={"input":{"moveX":0,"heading":.3,"attackPressed":False,"heavyPressed":False},"lastInput":3}
        label=EffectiveFieldControls.audit(pre,post,commands,3)
        self.assertEqual(label["packets"],2)
        self.assertTrue(label["target"][NAMES.index("stopMove")])
        self.assertTrue(label["target"][NAMES.index("attackPressed")])
        self.assertTrue(label["target"][NAMES.index("heavyPressed")])

    def test_engine_expiry_is_not_intentional_release(self):
        pre={"input":{"moveX":1,"heavyHeld":True},"lastInput":2}
        post={"input":{},"lastInput":2}
        label=EffectiveFieldControls.audit(pre,post,[],13)
        self.assertTrue(label["expiryNoPacket"])
        self.assertTrue(label["target"][NAMES.index("stopMove")])
        self.assertFalse(label["mask"][NAMES.index("stopMove")])
        self.assertFalse(label["mask"][NAMES.index("stopHeavyHold")])
        with self.assertRaises(ValueError):
            EffectiveFieldControls.audit(pre,post,[],3)

    def test_supported_labels_only_train(self):
        rng=np.random.default_rng(3)
        x=rng.normal(size=(20,4)); y=np.zeros((20,len(NAMES))); m=np.ones_like(y,dtype=bool)
        k=NAMES.index("attackPressed")
        y[:5,k]=1
        head=TimingHead(x,y,m,True)
        self.assertTrue(head.support[k])
        self.assertFalse(head.support[NAMES.index("jump")])
        hold=head.params[2][:,NAMES.index("jump")].copy()
        head.fit(x,y,epochs=5)
        np.testing.assert_array_equal(head.params[2][:,NAMES.index("jump")],hold)


if __name__=="__main__": unittest.main()
