import { PolicyNetwork, PolicyRandom } from '../src/sim/policy/network.js';

const finite = (n, name) => {
    if (!Number.isFinite(n)) {
        throw new Error('Non-finite ' + name);
    }
    return n;
};

export class PolicyTrainer {
    constructor(
        network,
        {
            seed = 1,
            learningRate = 3e-4,
            clip = 0.2,
            valueCoefficient = 0.5,
            entropyCoefficient = 0.01,
            maxGradientNorm = 0.5,
            optimizer,
        } = {},
    ) {
        if (!(network instanceof PolicyNetwork)) {
            throw new Error('PolicyTrainer requires PolicyNetwork');
        }
        this.network = network;
        this.random = new PolicyRandom(seed);
        this.learningRate = learningRate;
        this.clip = clip;
        this.valueCoefficient = valueCoefficient;
        this.entropyCoefficient = entropyCoefficient;
        this.maxGradientNorm = maxGradientNorm;
        const length = network.weights.length;
        this.gradient = new Float64Array(length);
        this.first = new Float64Array(length);
        this.second = new Float64Array(length);
        this.hiddenGradient = new Float64Array(network.hidden);
        this.actorGradient = new Float64Array(network.actionCount);
        this.out = network.createOutput();
        this.updates = 0;
        if (optimizer) {
            if (
                optimizer.first?.length !== length ||
                optimizer.second?.length !== length ||
                !Number.isSafeInteger(optimizer.updates) ||
                optimizer.updates < 0
            ) {
                throw new Error('Invalid optimizer checkpoint');
            }
            this.first.set(optimizer.first);
            this.second.set(optimizer.second);
            this.updates = optimizer.updates;
            this.random.state = optimizer.randomState >>> 0 || 1;
            if (!this.first.every(Number.isFinite) || !this.second.every((x) => Number.isFinite(x) && x >= 0)) {
                throw new Error('Non-finite optimizer checkpoint');
            }
        }
    }

    checkpoint() {
        return {
            first: Array.from(this.first),
            second: Array.from(this.second),
            updates: this.updates,
            randomState: this.random.state,
        };
    }

    behaviorClone(samples, { epochs = 1, batchSize = 128, learningRate = this.learningRate } = {}) {
        return this.#train(samples, { epochs, batchSize, learningRate, ppo: false });
    }

    ppo(samples, { epochs = 3, batchSize = 128, learningRate = this.learningRate } = {}) {
        return this.#train(samples, { epochs, batchSize, learningRate, ppo: true });
    }

    #train(samples, { epochs, batchSize, learningRate, ppo }) {
        const network = this.network;
        if (
            !samples.length ||
            !Number.isInteger(epochs) ||
            epochs < 1 ||
            !Number.isInteger(batchSize) ||
            batchSize < 1
        ) {
            throw new Error('Empty or invalid training batch');
        }
        if (!(learningRate > 0) || !Number.isFinite(learningRate)) {
            throw new Error('Invalid policy learning rate');
        }
        const selected = new Int32Array(samples.length);
        let mean = 0,
            variance = 0;
        // Validate once, outside repeated epochs.
        for (let i = 0; i < samples.length; i++) {
            const sample = samples[i];
            if (
                sample.features.length !== network.featureCount ||
                !sample.features.every(Number.isFinite) ||
                !sample.validIds.length ||
                sample.validIds.some((x) => !Number.isInteger(x) || x < 0 || x >= network.actionCount)
            ) {
                throw new Error('Invalid training observation or mask');
            }
            const index = sample.validIds.indexOf(sample.action);
            if (index < 0 || new Set(sample.validIds).size !== sample.validIds.length) {
                throw new Error('Training action not in unique legal mask');
            }
            selected[i] = index;
            if (ppo) {
                finite(sample.oldLogProb, 'old log probability');
                finite(sample.advantage, 'advantage');
                finite(sample.return, 'return');
                const delta = sample.advantage - mean;
                mean += delta / (i + 1);
                variance += delta * (sample.advantage - mean);
            }
        }
        const deviation = Math.sqrt(variance / samples.length + 1e-8);
        const order = Int32Array.from(samples, (_, i) => i);
        const metrics = {
            samples: samples.length,
            epochs,
            updates: 0,
            loss: 0,
            actorLoss: 0,
            valueLoss: 0,
            entropy: 0,
            approxKL: 0,
            clipFraction: 0,
            accuracy: 0,
            gradientNorm: 0,
        };
        for (let epoch = 0; epoch < epochs; epoch++) {
            for (let i = order.length - 1; i > 0; i--) {
                const j = Math.floor(this.random.next() * (i + 1));
                [order[i], order[j]] = [order[j], order[i]];
            }
            for (let start = 0; start < order.length; start += batchSize) {
                this.gradient.fill(0);
                const end = Math.min(start + batchSize, order.length);
                for (let k = start; k < end; k++) {
                    const i = order[k];
                    this.#sample(samples[i], selected[i], ppo, mean, deviation, metrics);
                }
                metrics.gradientNorm += this.#apply(end - start, learningRate);
                metrics.updates++;
            }
        }
        const count = samples.length * epochs;
        for (const key of ['loss', 'actorLoss', 'valueLoss', 'entropy', 'approxKL', 'clipFraction', 'accuracy']) {
            metrics[key] /= count;
        }
        metrics.gradientNorm /= metrics.updates;
        return metrics;
    }

    #sample(sample, selected, ppo, mean, deviation, metrics) {
        const { features, validIds } = sample;
        const out = this.network.forward(features, this.out);
        const probabilities = PolicyNetwork.distribution(out.logits, validIds);
        const logp = Math.log(probabilities[selected]);
        let entropy = 0,
            best = 0;
        for (let j = 0; j < probabilities.length; j++) {
            entropy -= probabilities[j] * Math.log(probabilities[j]);
            if (probabilities[j] > probabilities[best]) {
                best = j;
            }
        }

        let actorLoss,
            valueLoss = 0,
            logGradient,
            valueGradient = 0;
        if (ppo) {
            const advantage = (sample.advantage - mean) / deviation;
            // Cap the exponent to stay finite. Clipping still applies outside the interval.
            const logRatio = Math.max(-40, Math.min(40, logp - sample.oldLogProb)),
                ratio = Math.exp(logRatio),
                clipped = Math.max(1 - this.clip, Math.min(1 + this.clip, ratio));
            actorLoss = -Math.min(ratio * advantage, clipped * advantage);
            const active = ratio * advantage <= clipped * advantage;
            logGradient = active ? -advantage * ratio : 0;
            const error = out.value - sample.return;
            valueLoss = 0.5 * error * error;
            valueGradient = this.valueCoefficient * error;
            metrics.approxKL += ratio - 1 - logRatio;
            metrics.clipFraction += Math.abs(ratio - 1) > this.clip ? 1 : 0;
        } else {
            actorLoss = -logp;
            logGradient = -1;
        }
        for (let j = 0; j < probabilities.length; j++) {
            const p = probabilities[j],
                entropyGradient = ppo ? this.entropyCoefficient * p * (Math.log(p) + entropy) : 0;
            this.actorGradient[j] = logGradient * ((j === selected ? 1 : 0) - p) + entropyGradient;
        }
        this.network.accumulateGradient(
            features,
            out,
            validIds,
            this.actorGradient,
            valueGradient,
            this.gradient,
            this.hiddenGradient,
        );
        metrics.actorLoss += actorLoss;
        metrics.valueLoss += valueLoss;
        metrics.loss += actorLoss + this.valueCoefficient * valueLoss - (ppo ? this.entropyCoefficient * entropy : 0);
        metrics.entropy += entropy;
        metrics.accuracy += selected === best ? 1 : 0;
    }

    #apply(count, learningRate) {
        const beta1 = 0.9,
            beta2 = 0.999;
        const gradient = this.gradient,
            weights = this.network.weights;
        let squared = 0;
        for (let i = 0; i < gradient.length; i++) {
            gradient[i] /= count;
            squared += gradient[i] * gradient[i];
        }
        const norm = finite(Math.sqrt(squared), 'gradient norm');
        const scale = Math.min(1, this.maxGradientNorm / Math.max(norm, 1e-12));
        this.updates++;
        const correction1 = 1 - Math.pow(beta1, this.updates),
            correction2 = 1 - Math.pow(beta2, this.updates);
        for (let i = 0; i < weights.length; i++) {
            const g = scale * gradient[i];
            this.first[i] = beta1 * this.first[i] + (1 - beta1) * g;
            this.second[i] = beta2 * this.second[i] + (1 - beta2) * g * g;
            weights[i] -=
                (learningRate * (this.first[i] / correction1)) / (Math.sqrt(this.second[i] / correction2) + 1e-8);
            if (!Number.isFinite(weights[i])) {
                throw new Error('Non-finite updated policy');
            }
        }
        return norm;
    }
}
