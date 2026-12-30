import assert from 'node:assert/strict';
import { RecurrentPolicy } from '../src/sim/policy/recurrent.js';
import { PolicyRandom } from '../src/sim/policy/network.js';

const full = new RecurrentPolicy();
assert.equal(full.parameterCount, 245264);
const options = {
    selfDim: 3,
    entityDim: 2,
    maxEntities: 2,
    factorSizes: [2, 3, 2, 2, 2, 2],
    selfWidth: 4,
    entityWidth: 3,
    fusionWidth: 5,
    hidden: 3,
    seed: 937,
};
const model = new RecurrentPolicy(options);
const masks = [];

// Full legal relational tuples exercise attention, target pointer and every
// autoregressive head and prefix; a non-entity target is available as well.
for (let intent = 0; intent < 2; intent++) {
    for (let target = 0; target < 3; target++) {
        for (let k = 0; k < 16; k++) {
            masks.push({
                factors: [intent, target, k & 1, (k >> 1) & 1, (k >> 2) & 1, (k >> 3) & 1],
                ...(target < 2 ? { entity: target } : {}),
                command: null,
            });
        }
    }
}
const observation = (i) => ({
    self: Float32Array.of(0.8 * i, -0.3, 0.6),
    entities: Float32Array.of(0.2, 0.7 * i, -0.5, 0.4),
    mask: Uint8Array.of(1, 1),
});
const steps = [
    {
        observation: observation(1),
        candidates: masks,
        factors: [0, 1, 1, 0, 1, 1],
        logProbGradient: -0.3,
        entropyGradient: 0.1,
        valueGradient: 0.2,
    },
    {
        observation: observation(-1),
        candidates: masks,
        factors: [1, 0, 0, 1, 0, 1],
        logProbGradient: 0.4,
        entropyGradient: -0.07,
        valueGradient: -0.5,
    },
];
const start = Float32Array.of(0.15, -0.2, 0.3);
const gradient = model.gradientSequence(steps, start);
const objective = (initial = start) => {
    let hidden = initial,
        value = 0;
    for (const s of steps) {
        const context = model.forward(s.observation, hidden);
        const result = model.evaluate(context, s.candidates, s.factors);
        value +=
            result.logProb * s.logProbGradient + result.entropy * s.entropyGradient + result.value * s.valueGradient;
        hidden = context.nextHidden;
    }
    return value;
};
let maxError = 0;
for (let i = 0; i < model.weights.length; i++) {
    const previous = model.weights[i];
    model.weights[i] = previous + 0.002;
    const hi = objective(),
        hiW = model.weights[i];
    model.weights[i] = previous - 0.002;
    const lo = objective(),
        loW = model.weights[i];
    model.weights[i] = previous;
    maxError = Math.max(maxError, Math.abs((hi - lo) / (hiW - loW) - gradient.gradient[i]));
}
for (let i = 0; i < start.length; i++) {
    const hi = new Float32Array(start),
        lo = new Float32Array(start);
    hi[i] += 0.002;
    lo[i] -= 0.002;
    maxError = Math.max(
        maxError,
        Math.abs((objective(hi) - objective(lo)) / (hi[i] - lo[i]) - gradient.initialHiddenGradient[i]),
    );
}
assert.ok(maxError < 0.00025, 'recurrent analytic gradient error ' + maxError);
assert.ok(
    gradient.initialHiddenGradient.some((v) => Math.abs(v) > 0.0001),
    'gradient must reach the prior recurrent state',
);

// Exact model round trip and stateless masked sampling.
const restored = RecurrentPolicy.from(JSON.parse(JSON.stringify(model.export())));
const a = model.forward(steps[0].observation, start);
const b = restored.forward(steps[0].observation, start);
assert.deepEqual(a.nextHidden, b.nextHidden);
assert.equal(a.value, b.value);
const uniform = [0.1, 0.4, 0.7, 0.2, 0.6, 0.9];
const chosen = model.select(a, masks, uniform);
const restoredChoice = restored.select(b, masks, uniform);
assert.deepEqual(chosen.factors, restoredChoice.factors);
assert.equal(chosen.logProb, restoredChoice.logProb);
assert.equal(chosen.logProb, model.evaluate(a, masks, chosen.factors).logProb);

const masked = observation(1);
masked.mask[1] = 0;
const padded = {
    ...masked,
    entities: Float32Array.of(masked.entities[0], masked.entities[1], 9000, -9000),
};
assert.deepEqual(model.forward(masked, start).nextHidden, model.forward(padded, start).nextHidden);
const empty = { ...masked, mask: Uint8Array.of(0, 0) };
assert.ok(model.forward(empty, start).nextHidden.every(Number.isFinite));
assert.throws(() => model.forward(empty, Float32Array.of(NaN, 0, 0)));

// Delayed cue task: action decision has precisely the same second observation
// for both rewards. Policy must use the cue retained in the recurrent hidden
// state. Actions are self-sampled and only the scalar reward is returned.
const learner = new RecurrentPolicy({
    ...options,
    selfWidth: 8,
    entityWidth: 4,
    fusionWidth: 8,
    hidden: 8,
    factorSizes: [2, 1, 1, 1, 1, 1],
    seed: 181,
});
const random = new PolicyRandom(261);
const action = (i) => ({ factors: [i, 0, 0, 0, 0, 0], command: null });
const waiting = [action(0)],
    deciding = [action(0), action(1)];
const cue = (i) => ({
    self: Float32Array.of(i === 0 ? 1 : -1, 1, 0),
    entities: new Float32Array(4),
    mask: new Uint8Array(2),
});
const blank = { self: Float32Array.of(0, 0, 1), entities: new Float32Array(4), mask: new Uint8Array(2) };
const probability = () =>
    [0, 1].reduce((s, i) => {
        const first = learner.forward(cue(i));
        const last = learner.forward(blank, first.nextHidden);
        return s + Math.exp(learner.evaluate(last, deciding, action(i).factors).logProb) / 2;
    }, 0);
const before = probability();
const moments = new Float64Array(learner.parameterCount),
    square = new Float64Array(learner.parameterCount);
for (let iteration = 1; iteration <= 90; iteration++) {
    const batch = new Float64Array(learner.parameterCount);
    for (let j = 0; j < 12; j++) {
        const goal = j % 2,
            first = learner.forward(cue(goal)),
            last = learner.forward(blank, first.nextHidden),
            sampled = learner.select(last, deciding, [random.next(), 0, 0, 0, 0, 0]);
        const reward = sampled.factors[0] === goal ? 1 : -1;
        const result = learner.gradientSequence([
            { observation: cue(goal), candidates: waiting, factors: waiting[0].factors },
            {
                observation: blank,
                candidates: deciding,
                factors: sampled.factors,
                logProbGradient: -(reward - last.value),
                valueGradient: 0.1 * (last.value - reward),
            },
        ]);
        for (let k = 0; k < batch.length; k++) {
            batch[k] += result.gradient[k] / 12;
        }
    }
    for (let k = 0; k < batch.length; k++) {
        moments[k] = 0.9 * moments[k] + 0.1 * batch[k];
        square[k] = 0.999 * square[k] + 0.001 * batch[k] * batch[k];
        learner.weights[k] -=
            (0.012 * moments[k]) / (1 - 0.9 ** iteration) / (Math.sqrt(square[k] / (1 - 0.999 ** iteration)) + 1e-8);
    }
}
const after = probability();
assert.ok(after > 0.93 && after - before > 0.4, 'delayed cue did not improve ' + before + ' -> ' + after);
// Without remembered cue, identical observations cannot discriminate reward.
const noMemory = learner.forward(blank, learner.initialHidden());
const chance =
    [0, 1].reduce((s, i) => s + Math.exp(learner.evaluate(noMemory, deciding, action(i).factors).logProb), 0) / 2;
assert.ok(Math.abs(chance - 0.5) < 1e-9);

console.log(
    'Recurrent policy: ' +
        full.parameterCount +
        ' parameters; all ' +
        model.parameterCount +
        ' encoder/GRU/actor/critic weight gradients and initial state max error ' +
        maxError.toExponential(2) +
        '; delayed-cue self-sampled reward ' +
        before.toFixed(3) +
        ' -> ' +
        after.toFixed(3) +
        ' (detached memory ' +
        chance.toFixed(3) +
        '); mask/export deterministic.',
);
