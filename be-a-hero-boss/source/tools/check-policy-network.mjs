import assert from 'node:assert/strict';
import { PolicyNetwork, PolicyRandom } from '../src/sim/policy/network.js';
import { PolicyTrainer } from './policy-trainer.mjs';

// The actor and value heads share a differentiable encoder. Check both heads'
// contributions against finite differences, away from a ReLU kink.
const derivative = new PolicyNetwork({ featureCount: 3, actionCount: 3, hidden: 4, seed: 421 });
const features = Float32Array.of(0.7, -0.9, 0.1);
const mask = [0, 2];
const g = new Float64Array(derivative.weights.length);
const gd = [0.25, -0.9],
    dv = 0.3;
derivative.accumulateGradient(
    features,
    derivative.forward(features),
    mask,
    gd,
    dv,
    g,
    new Float64Array(derivative.hidden),
);
const objective = () => {
    const { logits, value } = derivative.forward(features);
    return logits[0] * gd[0] + logits[2] * gd[1] + value * dv;
};
let maxError = 0;
for (let i = 0; i < g.length; i++) {
    const old = derivative.weights[i];
    derivative.weights[i] = old + 0.001;
    const high = objective(),
        highWeight = derivative.weights[i];
    derivative.weights[i] = old - 0.001;
    const low = objective(),
        lowWeight = derivative.weights[i];
    derivative.weights[i] = old;
    const actual = (high - low) / (highWeight - lowWeight);
    maxError = Math.max(maxError, Math.abs(actual - g[i]));
}
assert.ok(maxError < 0.0001, 'actor/value gradient finite difference: ' + maxError);

// Deterministic network export and legal-action sampling, including ties.
const restored = PolicyNetwork.from(JSON.parse(JSON.stringify(derivative.export())));
assert.deepEqual(restored.forward(features), derivative.forward(features));
for (const u of [0, 0.01, 0.25, 0.5, 0.99999]) {
    assert.deepEqual(
        PolicyNetwork.sample(restored.forward(features).logits, mask, u),
        PolicyNetwork.sample(derivative.forward(features).logits, mask, u),
    );
}
assert.equal(PolicyNetwork.greedy(Float32Array.of(1, 20, 1), [2, 0]).action, 0);
assert.throws(() => PolicyNetwork.sample(Float32Array.of(0), [], 0.5));
assert.throws(() => PolicyNetwork.sample(Float32Array.of(0), [0], 1));

const observation = (i) => Float32Array.of(i === 0 ? 1 : -1, 1);
const validIds = [0, 1];
function correctness(model) {
    return [0, 1].reduce(
        (p, i) => p + PolicyNetwork.distribution(model.forward(observation(i)).logits, validIds)[i] / 2,
        0,
    );
}

// Teacher warm-up, if used, must actually fit observations rather than just one bias.
const teacher = new PolicyNetwork({ featureCount: 2, actionCount: 3, hidden: 16, seed: 17 });
const supervised = Array.from({ length: 100 }, (_, i) => ({
    features: observation(i % 2),
    validIds,
    action: i % 2,
}));
const clone = new PolicyTrainer(teacher, { seed: 42, learningRate: 0.02 });
const cloned = clone.behaviorClone(supervised, { epochs: 20, batchSize: 25 });
assert.ok(correctness(teacher) > 0.97, 'behavior cloning failed');
assert.ok(cloned.gradientNorm > 0);

// Independently test real policy-gradient learning. There is no expert action:
// the agent samples its own action, sees only reward, and collects a new rollout
// each iteration. This contextual bandit is a numeric unit test, not game evidence.
const network = new PolicyNetwork({ featureCount: 2, actionCount: 3, hidden: 16, seed: 98 });
const trainer = new PolicyTrainer(network, { seed: 45, learningRate: 0.01 });
const random = new PolicyRandom(727);
const initial = correctness(network);
const rollouts = [];
for (let iteration = 0; iteration < 10; iteration++) {
    const samples = Array.from({ length: 512 }, (_, i) => {
        const features = observation(i % 2);
        const { logits, value } = network.forward(features);
        const { action, logProb: oldLogProb } = PolicyNetwork.sample(logits, validIds, random.next());
        const reward = action === i % 2 ? 1 : -1;
        return { features, validIds, action, oldLogProb, advantage: reward - value, return: reward };
    });
    rollouts.push(trainer.ppo(samples, { epochs: 4, batchSize: 64 }));
}
const trained = correctness(network);
assert.ok(trained - initial > 0.4 && trained > 0.95, 'PPO did not improve: ' + trained);
assert.ok(
    rollouts.some((m) => m.clipFraction > 0),
    'test should exercise clipped updates',
);
assert.ok(rollouts.every((m) => Object.values(m).every(Number.isFinite)));

// Resume optimizer and shuffle stream exactly from a serialized checkpoint.
const copy = PolicyNetwork.from(network.export());
const resume = new PolicyTrainer(copy, { learningRate: 0.01, optimizer: trainer.checkpoint() });
const resumedBatch = supervised.map((s) => {
    const { logits, value } = network.forward(s.features);
    return {
        ...s,
        advantage: 1 - value,
        return: 1,
        oldLogProb: Math.log(PolicyNetwork.distribution(logits, validIds)[s.action]),
    };
});
assert.deepEqual(
    resume.ppo(resumedBatch, { epochs: 2, batchSize: 16 }),
    trainer.ppo(resumedBatch, { epochs: 2, batchSize: 16 }),
);
assert.deepEqual(copy.export(), network.export());
assert.deepEqual(resume.checkpoint(), trainer.checkpoint());

console.log(
    'Policy network: masked sampling, export, analytic gradient (max error ' +
        maxError.toExponential(2) +
        '), clone, PPO reward learning (' +
        initial.toFixed(3) +
        ' -> ' +
        trained.toFixed(3) +
        '), exact optimizer resume passed.',
);
