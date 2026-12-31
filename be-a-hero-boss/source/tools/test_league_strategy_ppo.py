"""Real JS inference -> packed PPO gradient, independent of demonstration labels."""
import copy
import unittest
import torch
from league_ppo import init
from league_strategy_ppo import LongHorizonPPO
from league_strategy_returns import CHANNELS
from policy_training.ppo import RecurrentPPO
from test_league_ppo import LeagueTests


class LongHorizonTests(unittest.TestCase):
    def test_zero_auxiliary_matches_baseline(self):
        model, opt = init(78, "cpu")
        episodes = LeagueTests.rollout(model)
        for ep in episodes:
            ep.update(auxiliaryChannels=CHANNELS, auxiliaryTotals=[0.2,0.4], auxiliaryBootstrapHidden=None)
            for row in ep["steps"]: row["auxiliaryRewards"]=[0,0]
            ep["steps"][-1]["auxiliaryRewards"]=[0.2,0.4]
        baseline = RecurrentPPO(model,opt)
        w,_,_,am,tm = baseline._windows(episodes)
        ordinary = [(s[i:i+len(r)],r,l) for s,i,r,l in w]
        loss,drift=baseline._loss(ordinary,am,tm,True)
        loss.backward(); gradient=model.weights.grad.detach().clone(); model.zero_grad()
        LongHorizonPPO.attach(model)
        opt.add_param_group({"params":model.strategy_values.parameters()})
        aux=LongHorizonPPO(model,opt,auxiliary_weights=(0,0),auxiliary_value_weight=0)
        w,_,_,am,tm=aux._windows(episodes)
        packed=[(s[i:i+len(r)],r,l) for s,i,r,l in w]
        test, drift2=aux._loss(packed,am,tm,True);test.backward()
        torch.testing.assert_close(loss,test,atol=1e-6,rtol=1e-5)
        torch.testing.assert_close(gradient,model.weights.grad,atol=1e-6,rtol=1e-5)
        self.assertLess(max(drift.item(),drift2.item()),3e-5)
        model.zero_grad(); trainer=LongHorizonPPO(model,opt)
        before=model.weights.detach().clone(); report=trainer.update(episodes,1,7)
        self.assertLess(report["maxDrift"],3e-5)
        self.assertFalse(torch.equal(model.weights,before))
        self.assertTrue(torch.isfinite(model.strategy_values.weight).all())
        self.assertGreater(model.strategy_values.weight.abs().sum().item(),0)
        resumed,_=init(78,"cpu");LongHorizonPPO.attach(resumed)
        resumed.load_state_dict(copy.deepcopy(model.state_dict()))
        torch.testing.assert_close(model.strategy_values.weight,resumed.strategy_values.weight,rtol=0,atol=0)

if __name__=='__main__': unittest.main()
