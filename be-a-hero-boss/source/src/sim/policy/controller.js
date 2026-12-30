import { hashBytes, statelessRandom } from '../../../vendor/gamekit/deterministic.js';
import { PolicyAgent } from './agent.js';
import { PolicyNetwork } from './network.js';

const encoder = new TextEncoder();
/** A session-owned frozen model. The engine's input stream stores the
 * reversible commitment state; the controller never holds a mutable cursor. */
export class PolicyController {
    #network;
    #seed;
    constructor(model, { seed = 1, greedy = false } = {}) {
        this.#network = PolicyNetwork.from(model);
        if (
            this.#network.featureCount !== PolicyAgent.featureCount ||
            this.#network.actionCount !== PolicyAgent.actionCount
        ) {
            throw new Error('Policy feature/action schema mismatch');
        }
        if (!Number.isSafeInteger(seed)) {
            throw new Error('Invalid policy seed');
        }
        this.#seed = seed >>> 0;
        this.greedy = !!greedy;
        this.identity =
            'policy-' +
            PolicyAgent.schema +
            '-' +
            hashBytes(encoder.encode(JSON.stringify(this.#network.export()))).toString(16) +
            '-' +
            this.#seed +
            '-' +
            +this.greedy;
        Object.freeze(this);
    }
    initial() {
        return PolicyAgent.emptyMemory();
    }
    validate(memory) {
        return PolicyAgent.validMemory(memory);
    }
    decide(tick, view, state, memory) {
        const playerHash = hashBytes(encoder.encode(view.id));
        const uniform = statelessRandom(this.#seed ^ playerHash, tick) / 2 ** 32;
        return PolicyAgent.act(view, state, this.#network, memory, uniform, this.greedy);
    }
}
