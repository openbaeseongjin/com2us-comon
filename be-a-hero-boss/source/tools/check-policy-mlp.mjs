import assert from 'node:assert/strict';
import { MLPPolicy } from '../src/sim/policy/mlp.js';
import { RecurrentPolicy } from '../src/sim/policy/recurrent.js';
import { PolicyRandom } from '../src/sim/policy/network.js';

const full = new MLPPolicy();
const recurrent = new RecurrentPolicy({
    selfDim: 142,
    entityDim: 40,
    maxEntities: 24,
    factorSizes: [16, 48, 9, 7, 3, 4],
});
assert.equal(full.parameterCount, 252768);
assert.ok(Math.abs(full.parameterCount / recurrent.parameterCount - 1) < 0.02);
const options = {
    selfDim: 3,
    entityDim: 2,
    maxEntities: 2,
    factorSizes: [2, 3, 2, 2, 2, 2],
    layers: [4, 5, 3],
    criticWidth: 3,
    seed: 937,
};
const model = new MLPPolicy(options);
const choices = [];
for (let intent = 0; intent < 2; intent++) {
    for (let target = 0; target < 3; target++) {
        for (let j = 0; j < 16; j++) {
            choices.push({
                factors: [intent, target, j & 1, (j >> 1) & 1, (j >> 2) & 1, (j >> 3) & 1],
                ...(target < 2 ? { entity: target } : {}),
                command: null,
            });
        }
    }
}
const obs = (i) => ({
    self: Float32Array.of(0.8 * i, -0.3, 0.6),
    entities: Float32Array.of(0.2, 0.7 * i, -0.5, 0.4),
    mask: Uint8Array.of(1, 1),
});
const steps = [
    {
        observation: obs(1),
        candidates: choices,
        factors: [0, 1, 1, 0, 1, 1],
        logProbGradient: -0.3,
        entropyGradient: 0.1,
        valueGradient: 0.2,
    },
    {
        observation: obs(-1),
        candidates: choices,
        factors: [1, 0, 0, 1, 0, 1],
        logProbGradient: 0.4,
        entropyGradient: -0.07,
        valueGradient: -0.5,
    },
];
const gradient = model.gradientSequence(steps).gradient;
const objective = () =>
    steps.reduce((sum, step) => {
        const ctx = model.forward(step.observation);
        const result = model.evaluate(ctx, step.candidates, step.factors);
        return (
            sum +
            result.logProb * step.logProbGradient +
            result.entropy * step.entropyGradient +
            result.value * step.valueGradient
        );
    }, 0);
let maxError = 0;
for (let i = 0; i < gradient.length; i++) {
    const w = model.weights[i];
    model.weights[i] = w + 0.002;
    const hi = objective(),
        hiW = model.weights[i];
    model.weights[i] = w - 0.002;
    const lo = objective(),
        loW = model.weights[i];
    model.weights[i] = w;
    maxError = Math.max(maxError, Math.abs((hi - lo) / (hiW - loW) - gradient[i]));
}
assert.ok(maxError < 0.00025, 'MLP finite difference error ' + maxError);
const restored = MLPPolicy.from(JSON.parse(JSON.stringify(model.export())));
const ctx = model.forward(steps[0].observation);
const reloaded = restored.forward(steps[0].observation);
const uniform = [0.3, 0.6, 0.1, 0.7, 0.2, 0.8];
const selected = model.select(ctx, choices, uniform);
assert.equal(selected.logProb, restored.select(reloaded, choices, uniform).logProb);
assert.deepEqual(selected.factors, restored.select(reloaded, choices, uniform).factors);
assert.throws(() => MLPPolicy.from(recurrent.export()));
assert.throws(() => model.forward(obs(1), Float32Array.of(0.1)));
const masked = obs(1);
masked.mask[1] = 0;
const altered = { ...masked, entities: Float32Array.of(masked.entities[0], masked.entities[1], NaN, Infinity) };
assert.equal(model.forward(masked).value, model.forward(altered).value);
// The exact same blank observation cannot retain different cue history.
const priorA = model.forward(obs(1)),
    priorB = model.forward(obs(-1));
assert.equal(priorA.nextHidden.length, 0);
assert.deepEqual(
    model.forward(masked, priorA.nextHidden).next.data,
    model.forward(masked, priorB.nextHidden).next.data,
);

// Independent reward learning on a current visible cue.
const learner = new MLPPolicy({ ...options, layers: [8, 8, 8], criticWidth: 4, factorSizes: [2, 1, 1, 1, 1, 1] });
const random = new PolicyRandom(261);
const candidates = [0, 1].map((i) => ({ factors: [i, 0, 0, 0, 0, 0], command: null }));
const cue = (i) => ({
    self: Float32Array.of(i === 0 ? 1 : -1, 1, 0),
    entities: new Float32Array(4),
    mask: new Uint8Array(2),
});
const probability = () =>
    [0, 1].reduce(
        (sum, i) =>
            sum + Math.exp(learner.evaluate(learner.forward(cue(i)), candidates, candidates[i].factors).logProb) / 2,
        0,
    );
const before = probability();
const moments = new Float64Array(learner.parameterCount),
    square = new Float64Array(learner.parameterCount);
for (let iteration = 1; iteration <= 80; iteration++) {
    const samples = [];
    for (let i = 0; i < 12; i++) {
        const observation = cue(i % 2),
            output = learner.forward(observation);
        const sampled = learner.select(output, candidates, [random.next(), 0, 0, 0, 0, 0]);
        const reward = sampled.factors[0] === i % 2 ? 1 : -1;
        samples.push({
            observation,
            candidates,
            factors: sampled.factors,
            logProbGradient: -(reward - output.value) / 12,
            valueGradient: (0.1 * (output.value - reward)) / 12,
        });
    }
    const batch = learner.gradientSequence(samples).gradient;
    for (let k = 0; k < batch.length; k++) {
        moments[k] = 0.9 * moments[k] + 0.1 * batch[k];
        square[k] = 0.999 * square[k] + 0.001 * batch[k] * batch[k];
        learner.weights[k] -=
            (0.012 * moments[k]) / (1 - 0.9 ** iteration) / (Math.sqrt(square[k] / (1 - 0.999 ** iteration)) + 1e-8);
    }
}
const after = probability();
assert.ok(after > 0.93 && after - before > 0.4, 'immediate reward learning failed ' + after);
console.log(
    'MLP3: ' +
        full.parameterCount +
        ' params (entity-GRU ' +
        recurrent.parameterCount +
        '), all ' +
        gradient.length +
        ' analytic gradient max error ' +
        maxError.toExponential(2) +
        '; current-cue sampled reward ' +
        before.toFixed(3) +
        ' -> ' +
        after.toFixed(3) +
        '; no hidden state, conditional mask/export exact.',
);
