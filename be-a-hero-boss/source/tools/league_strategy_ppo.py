"""Research-only separate growth/boss critics on ordinary on-policy races.

The JavaScript winning value stays unchanged. Two train-only value heads use
real bounded outcome returns; actor advantage may include a small auxiliary
term. The shared GameKit recurrent batching/update and checkpoint format remain.
"""
import torch
from policy_training.ppo import RecurrentPPO
from league_strategy_returns import auxiliary_returns


class LongHorizonPPO(RecurrentPPO):
    @staticmethod
    def attach(model):
        if hasattr(model, "strategy_values"):
            raise ValueError("Auxiliary critics already attached")
        model.strategy_values = torch.nn.Linear(model.hidden_size, 2).to(model.weights)
        torch.nn.init.zeros_(model.strategy_values.weight)
        torch.nn.init.zeros_(model.strategy_values.bias)

    def __init__(self, model, optimizer, *, auxiliary_weights=(0.10, 0.10), auxiliary_value_weight=0.25, growth_objective='weapon-v1', **kwargs):
        super().__init__(model, optimizer, **kwargs)
        if not hasattr(model, "strategy_values") or len(auxiliary_weights) != 2 or any(not 0 <= w <= 0.15 for w in auxiliary_weights) or not 0 <= auxiliary_value_weight <= 0.5:
            raise ValueError("Invalid auxiliary critic settings")
        if growth_objective not in ("weapon-v1", "equipped-gear-v2"):
            raise ValueError("Unsupported growth objective")
        self.growth_objective = growth_objective
        self.auxiliary_weights = auxiliary_weights
        self.auxiliary_value_weight = auxiliary_value_weight

    def _windows(self, episodes):
        windows, actors, ticks, actor_mass, tick_mass = super()._windows(episodes)
        lookup = {}
        with torch.no_grad():
            for ep in episodes:
                if ep.get("growthObjective", "weapon-v1") != self.growth_objective:
                    raise ValueError("Mixed growth objective")
                steps = ep["steps"]
                old = []
                for start in range(0, len(steps), 128):
                    chunk = steps[start:start+128]
                    old.extend(self.model.strategy_values(self.model.weights.new_tensor([r["nextHidden"] for r in chunk])).tolist())
                if ep["terminal"]:
                    if ep.get("auxiliaryBootstrapHidden") is not None:
                        raise ValueError("Terminal hidden must be null")
                    bootstrap = [0, 0]
                else:
                    hidden = ep.get("auxiliaryBootstrapHidden")
                    if not isinstance(hidden, list) or len(hidden) != self.model.hidden_size:
                        raise ValueError("Missing genuine timeout hidden")
                    bootstrap = self.model.strategy_values(self.model.weights.new_tensor(hidden)).tolist()
                goals = auxiliary_returns(ep, bootstrap)
                lookup[id(steps)] = list(zip(goals, old))
        result = []
        for steps, start, targets, weight in windows:
            labels = [(win, *aux) for win, aux in zip(targets, lookup[id(steps)][start:start + len(targets)], strict=True)]
            result.append((steps, start, labels, weight))
        return result, actors, ticks, actor_mass, tick_mass

    def _loss(self, group, actor_mass, tick_mass, check):
        # Same packed SSOT model interface as GameKit RecurrentPPO. Only the
        # objective is extended; the parent owns windows, sampling and updates.
        group.sort(key=lambda w: -len(w[0]))
        hidden = self.model.weights.new_tensor([s[0]["hidden"] for s, _, _ in group])
        sizes, batch, labels, aux_targets, old_aux = [], [], [], [], []
        for t in range(len(group[0][0])):
            start = len(batch)
            for steps, targets, weight in group:
                if t >= len(steps):
                    break
                row = steps[t]
                win, aux, aux_old = targets[t]
                batch.append(row)
                labels.append((row["logProb"], row["value"], row["actor"], win, weight))
                aux_targets.append(aux)
                old_aux.append(aux_old)
            sizes.append(len(batch) - start)
        out = self.model(batch, hidden, batch_sizes=sizes)
        old, values, actor, target, weights = hidden.new_tensor(labels).unbind(1)
        drift = hidden.new_zeros(())
        if check:
            for name, ref in (("logProb",old),("value",values),("entropy",hidden.new_tensor([s["entropy"] for s in batch])),("hidden",hidden.new_tensor([s["nextHidden"] for s in batch]))):
                if ref.shape != out[name].shape:
                    raise ValueError("Invalid rollout shape")
                drift = torch.maximum(drift, (out[name].detach() - ref).abs().amax())
        aux_target = hidden.new_tensor(aux_targets)
        aux_old = hidden.new_tensor(old_aux)
        aux_value = self.model.strategy_values(out["hidden"])
        if check:
            drift = torch.maximum(drift, (aux_value.detach() - aux_old).abs().amax())
        advantage = target - values + ((aux_target - aux_old) * hidden.new_tensor(self.auxiliary_weights)).sum(1)
        ratio = (out["logProb"] - old).exp()
        surrogate = torch.minimum(ratio * advantage, ratio.clamp(1-self.clip,1+self.clip) * advantage)
        policy = ((surrogate + self.entropy_bonus*out["entropy"]) * actor * weights).sum()
        win_critic = ((out["value"] - target).square() * weights).sum()
        aux_critic = ((aux_value - aux_target).square().mean(1) * weights).sum()
        total = -policy / actor_mass + self.value_weight * win_critic / tick_mass + self.auxiliary_value_weight * aux_critic / tick_mass
        return total, drift
