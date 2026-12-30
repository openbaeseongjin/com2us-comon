import { deterministicMath as M } from '../../../vendor/gamekit/deterministic.js';

const VERSION = 1;
const NEGATIVE_SLOPE = 0.1;

// Explicit unsigned arithmetic gives the same stream in Node and the game worker.
export class PolicyRandom {
    constructor(seed = 1) {
        this.state = seed >>> 0 || 1;
    }

    next() {
        let x = this.state;
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        this.state = x >>> 0;
        return this.state / 4294967296;
    }
}

export class PolicyNetwork {
    constructor({ featureCount, actionCount, hidden = 48, seed = 1, weights } = {}) {
        for (const n of [featureCount, actionCount, hidden]) {
            if (!Number.isSafeInteger(n) || n <= 0 || n > 2048) {
                throw new Error('Invalid policy dimension');
            }
        }
        this.featureCount = featureCount;
        this.actionCount = actionCount;
        this.hidden = hidden;
        // One shared feature encoder, separate linear categorical actor and value heads.
        const hiddenWeights = 0;
        const hiddenBias = hidden * featureCount;
        const actorWeights = hiddenBias + hidden;
        const actorBias = actorWeights + actionCount * hidden;
        const valueWeights = actorBias + actionCount;
        const valueBias = valueWeights + hidden;
        this.offset = { hiddenWeights, hiddenBias, actorWeights, actorBias, valueWeights, valueBias };
        this.weights = new Float32Array(valueBias + 1);
        if (weights !== undefined) {
            if (!weights || weights.length !== this.weights.length) {
                throw new Error('Invalid policy weight count');
            }
            this.weights.set(weights);
            if (!this.weights.every(Number.isFinite)) {
                throw new Error('Non-finite policy weights');
            }
        } else {
            const random = new PolicyRandom(seed);
            const fill = (begin, end, scale) => {
                for (let i = begin; i < end; i++) {
                    this.weights[i] = (random.next() * 2 - 1) * scale;
                }
            };
            fill(0, hiddenBias, Math.sqrt(6 / (featureCount + hidden)));
            // Small actor initialization prevents a premature preference for any action.
            fill(actorWeights, actorBias, 0.01);
            fill(valueWeights, valueBias, Math.sqrt(6 / (hidden + 1)));
        }
    }

    static from(model) {
        if (model?.version !== VERSION) {
            throw new Error('Unknown policy network version');
        }
        return new this(model);
    }

    export() {
        return {
            version: VERSION,
            featureCount: this.featureCount,
            actionCount: this.actionCount,
            hidden: this.hidden,
            weights: Array.from(this.weights),
        };
    }

    createOutput() {
        return { logits: new Float32Array(this.actionCount), activation: new Float32Array(this.hidden), value: 0 };
    }

    forward(features, out = this.createOutput()) {
        if (features.length !== this.featureCount) {
            throw new Error('Policy feature shape mismatch');
        }
        const w = this.weights,
            h = out.activation,
            a = out.logits,
            f = this.featureCount,
            n = this.hidden,
            { hiddenBias, actorWeights, actorBias, valueWeights, valueBias } = this.offset;
        for (let j = 0; j < n; j++) {
            let sum = w[hiddenBias + j];
            const base = j * f;
            for (let i = 0; i < f; i++) {
                sum += w[base + i] * features[i];
            }
            h[j] = sum >= 0 ? sum : NEGATIVE_SLOPE * sum;
        }
        for (let j = 0; j < a.length; j++) {
            const base = actorWeights + j * n;
            let sum = w[actorBias + j];
            for (let i = 0; i < n; i++) {
                sum += w[base + i] * h[i];
            }
            a[j] = sum;
        }
        let value = w[valueBias];
        for (let i = 0; i < n; i++) {
            value += w[valueWeights + i] * h[i];
        }
        out.value = Math.fround(value);
        return out;
    }

    // Add gradients from the two heads into the flat shared model gradient.
    // Trainer owns the mutable gradient/optimizer; inference never mutates the weights.
    accumulateGradient(features, out, validIds, actorGradient, valueGradient, gradient, hiddenGradient) {
        const { hiddenBias, actorWeights, actorBias, valueWeights, valueBias } = this.offset;
        const w = this.weights,
            h = out.activation,
            n = this.hidden,
            f = this.featureCount;
        gradient[valueBias] += valueGradient;
        for (let i = 0; i < n; i++) {
            gradient[valueWeights + i] += valueGradient * h[i];
            hiddenGradient[i] = valueGradient * w[valueWeights + i];
        }
        for (let k = 0; k < validIds.length; k++) {
            const action = validIds[k],
                d = actorGradient[k],
                base = actorWeights + action * n;
            gradient[actorBias + action] += d;
            for (let i = 0; i < n; i++) {
                gradient[base + i] += d * h[i];
                hiddenGradient[i] += d * w[base + i];
            }
        }
        for (let j = 0; j < n; j++) {
            const d = hiddenGradient[j] * (h[j] >= 0 ? 1 : NEGATIVE_SLOPE),
                base = j * f;
            gradient[hiddenBias + j] += d;
            for (let i = 0; i < f; i++) {
                gradient[base + i] += d * features[i];
            }
        }
    }

    static distribution(logits, validIds) {
        if (!validIds.length) {
            throw new Error('Policy requires at least one legal action');
        }
        // Fixed order and GameKit deterministic transcendental functions avoid native
        // engine-dependent rounding at probability boundaries.
        let max = -Infinity;
        for (const id of validIds) {
            if (!Number.isInteger(id) || id < 0 || id >= logits.length || !Number.isFinite(logits[id])) {
                throw new Error('Invalid legal action or policy score');
            }
            max = Math.max(max, logits[id]);
        }
        const probabilities = new Float64Array(validIds.length);
        let sum = 0;
        for (let i = 0; i < validIds.length; i++) {
            probabilities[i] = M.exp(Math.max(-80, logits[validIds[i]] - max));
            sum += probabilities[i];
        }
        for (let i = 0; i < probabilities.length; i++) {
            probabilities[i] /= sum;
        }
        return probabilities;
    }

    static sample(logits, validIds, uniform) {
        if (!Number.isFinite(uniform) || uniform < 0 || uniform >= 1) {
            throw new Error('Policy sample must be in [0,1)');
        }
        const p = this.distribution(logits, validIds);
        let i = 0,
            threshold = uniform;
        while (i < p.length - 1 && threshold >= p[i]) {
            threshold -= p[i++];
        }
        return { action: validIds[i], probability: p[i], logProb: M.log(p[i]) };
    }

    static greedy(logits, validIds) {
        const p = this.distribution(logits, validIds);
        let best = 0;
        for (let i = 1; i < p.length; i++) {
            if (p[i] > p[best] || (p[i] === p[best] && validIds[i] < validIds[best])) {
                best = i;
            }
        }
        return { action: validIds[best], probability: p[best], logProb: M.log(p[best]) };
    }
}
