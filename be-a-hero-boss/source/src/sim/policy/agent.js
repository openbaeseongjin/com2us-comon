import { PolicySpace } from './space.js';
import { PolicyNetwork } from './network.js';

// Explicit duration is an action selected by the network, not a fixed
// strategic script. Goal commands are recomputed against the current world
// during the chosen interval. Illegal or absent goals terminate the action.
export class PolicyAgent {
    static schema = 2;
    static featureCount = PolicySpace.featureCount + 22;
    static actionCount = PolicySpace.actionCount + 26;
    static emptyMemory() {
        return { lastId: 0, remaining: 0, duration: 1 };
    }
    static decode(id) {
        if (id < PolicySpace.actionCount) {
            return { baseId: id, duration: 1 };
        }
        const offset = id - PolicySpace.actionCount;
        return { baseId: 1 + Math.floor(offset / 2), duration: offset % 2 ? 8 : 4 };
    }
    static macroId(baseId, duration) {
        return PolicySpace.actionCount + 2 * (baseId - 1) + (duration === 8 ? 1 : 0);
    }
    static macroEligible(row) {
        return row.id >= 1 && row.id <= 13 && ['move', 'input'].includes(row.command?.type);
    }
    static choices(view, state) {
        const base = PolicySpace.choicesV2(view, state);
        const macros = [];
        for (const row of base) {
            if (!PolicyAgent.macroEligible(row)) {
                continue;
            }
            macros.push({ id: PolicyAgent.macroId(row.id, 4), command: row.command });
            macros.push({ id: PolicyAgent.macroId(row.id, 8), command: row.command });
        }
        return [...base, ...macros];
    }
    static observe(view, state, memory = PolicyAgent.emptyMemory()) {
        return PolicyAgent.augment(PolicySpace.observeV2(view, state), PolicySpace.minimapV2(view), memory);
    }
    static augment(base, minimap, memory = PolicyAgent.emptyMemory()) {
        const data = new Float32Array(PolicyAgent.featureCount);
        data.set(base);
        data.set(minimap, PolicySpace.featureCount);
        const { baseId } = PolicyAgent.decode(memory.lastId);
        if (baseId >= 1 && baseId <= 13) {
            data[PolicySpace.featureCount + 6 + baseId - 1] = 1;
        }
        data[PolicySpace.featureCount + 6 + 13] = memory.remaining / 8;
        data[PolicySpace.featureCount + 6 + 14] = memory.duration / 8;
        data[PolicySpace.featureCount + 6 + 15] = +(memory.lastId >= PolicySpace.actionCount);
        return data;
    }
    static continuation(view, state, memory) {
        if (memory.remaining <= 0) {
            return null;
        }
        const { baseId } = PolicyAgent.decode(memory.lastId);
        const row = PolicySpace.choicesV2(view, state).find((r) => r.id === baseId);
        if (!row || !PolicyAgent.macroEligible(row)) {
            return null;
        }
        return { command: row.command, memory: { ...memory, remaining: memory.remaining - 1 } };
    }
    static commit(id) {
        const { duration } = PolicyAgent.decode(id);
        return { lastId: id, duration, remaining: duration - 1 };
    }
    static act(view, state, network, memory, uniform, greedy = false) {
        const continued = PolicyAgent.continuation(view, state, memory);
        if (continued) {
            return continued;
        }
        const options = PolicyAgent.choices(view, state);
        if (!options.length) {
            return { command: null, memory: PolicyAgent.emptyMemory() };
        }
        const features = PolicyAgent.observe(view, state, { ...memory, remaining: 0 });
        const validIds = options.map((o) => o.id);
        const { logits, value } = network.forward(features);
        const sample = greedy
            ? PolicyNetwork.greedy(logits, validIds)
            : PolicyNetwork.sample(logits, validIds, uniform);
        return {
            command: options.find((o) => o.id === sample.action).command,
            memory: PolicyAgent.commit(sample.action),
            choice: { features, validIds, action: sample.action, oldLogProb: sample.logProb, value },
        };
    }
    static validMemory(memory) {
        return (
            Number.isInteger(memory?.lastId) &&
            memory.lastId >= 0 &&
            memory.lastId < PolicyAgent.actionCount &&
            [1, 4, 8].includes(memory.duration) &&
            memory.duration === PolicyAgent.decode(memory.lastId).duration &&
            Number.isInteger(memory.remaining) &&
            memory.remaining >= 0 &&
            memory.remaining < memory.duration
        );
    }
}
