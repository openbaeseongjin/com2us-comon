import assert from 'node:assert/strict';
import { ContentPolicy } from '../src/sim/policy/content-policy.js';
import { SpatialEncoder } from '../src/sim/policy/spatial-encoder.js';

const options = {
    selfFeatureIds: ['hp', 'x', 'alert'],
    descriptorFeatureIds: ['kind', 'distance', 'value', 'active'],
    spatialFeatureIds: ['left', 'right'],
    selfWidth: 4,
    entityWidth: 3,
    fusionWidth: 5,
    hidden: 4,
    seed: 193,
};
const model = new ContentPolicy(options);
const obs = (i = 1) => ({
    self: Float32Array.of(0.5 * i, -0.2, 0.7),
    tokens: Float32Array.of(0.2, 0.5, 0.6, 0.1, 0.4, -0.8, 0.3, 0.1, 0.9, 0.1, 0.2, 0.7, -0.5, 0.3, 0.9, 0.8),
    mask: Uint8Array.of(1, 1, 1, 1),
    keys: ['self', 'enemy:A', 'enemy:B', 'ability:A'],
    links: Int32Array.of(-1, -1, -1, -1, -1, -1, 0, 1),
    spatial: Float32Array.of(0.8 * i, -0.3),
});
const row = (targetKey, abilityKey = 'ability:A', direction = 1, durationTicks = 4, variant = 0) => ({
    intent: 14,
    targetKey,
    abilityKey,
    direction,
    durationTicks,
    variant,
    command: { type: 'input' },
});
const choices = [
    row('enemy:A'),
    row('enemy:B'),
    row('enemy:A', null),
    row('enemy:A', 'ability:A', 2),
    row('enemy:A', 'ability:A', 1, 8),
];
const factors = ContentPolicy.factors(choices[0]);
const context = model.forward(obs());
const noMap = { ...obs() };
delete noMap.spatial;
assert.deepEqual(
    model.forward(noMap).nextHidden,
    context.nextHidden,
    'zero-initialized spatial bridge preserves function',
);
assert.equal(
    model.evaluate(model.forward(noMap), choices, factors).logProb,
    model.evaluate(context, choices, factors).logProb,
);

// Give each spatial column a detectable influence before gradient testing.
const fusion = model.encoder.fusion1;
model.weights[fusion.offset + options.selfWidth + options.entityWidth] = 0.2;
assert.notDeepEqual(model.forward(noMap).nextHidden, model.forward(obs()).nextHidden);
const steps = [
    {
        observation: obs(),
        candidates: choices,
        factors,
        logProbGradient: -0.3,
        entropyGradient: 0.07,
        valueGradient: 0.4,
    },
    {
        observation: obs(-1),
        candidates: choices,
        factors: ContentPolicy.factors(choices[1]),
        logProbGradient: 0.2,
        entropyGradient: -0.03,
        valueGradient: -0.5,
    },
];
const gradient = model.gradientSequence(steps, Float32Array.of(0.1, 0.2, -0.2, 0.3));
function objective() {
    let hidden = Float32Array.of(0.1, 0.2, -0.2, 0.3),
        value = 0;
    for (const step of steps) {
        const output = model.forward(step.observation, hidden);
        const choice = model.evaluate(output, step.candidates, step.factors);
        value +=
            step.logProbGradient * choice.logProb +
            step.entropyGradient * choice.entropy +
            step.valueGradient * choice.value;
        hidden = output.nextHidden;
    }
    return value;
}
let maxError = 0;
for (let i = 0; i < model.weights.length; i++) {
    const w = model.weights[i];
    model.weights[i] = w + 0.002;
    const hi = objective(),
        hiW = model.weights[i];
    model.weights[i] = w - 0.002;
    const lo = objective(),
        loW = model.weights[i];
    model.weights[i] = w;
    maxError = Math.max(maxError, Math.abs((hi - lo) / (hiW - loW) - gradient.gradient[i]));
}
assert.ok(maxError < 0.00025, 'dynamic pointer/relations BPTT error ' + maxError);

const original = obs();
const invisible = {
    ...original,
    tokens: Float32Array.from([...original.tokens, NaN, Infinity, -Infinity, NaN]),
    mask: Uint8Array.of(...original.mask, 0),
    keys: [...original.keys, '000-new-unseen-catalog-entry'],
    links: Int32Array.of(...original.links, 99, 99), // hidden links never read
};
const base = model.forward(original),
    hidden = model.forward(invisible);
assert.deepEqual(base.nextHidden, hidden.nextHidden);
assert.equal(base.value, hidden.value);
const sampled = model.select(base, choices, [0.4, 0.3, 0.8, 0.1, 0.6, 0.2]);
const expanded = model.select(hidden, choices, [0.4, 0.3, 0.8, 0.1, 0.6, 0.2]);
assert.deepEqual(sampled.factors, expanded.factors);
assert.equal(sampled.logProb, expanded.logProb);
assert.equal(model.parameterCount, model.weights.length);
assert.throws(() => model.evaluate(base, [row('not-visible')], ContentPolicy.factors(row('not-visible'))));

// Storage permutation preserves key-linked relations and pooling order.
const order = [3, 1, 0, 2];
const permuted = {
    ...original,
    keys: order.map((i) => original.keys[i]),
    mask: Uint8Array.from(order, (i) => original.mask[i]),
    tokens: Float32Array.from(order.flatMap((i) => Array.from(original.tokens.subarray(i * 4, (i + 1) * 4)))),
    links: Int32Array.from(
        order.flatMap((i) =>
            Array.from(original.links.subarray(i * 2, i * 2 + 2), (j) => (j < 0 ? -1 : order.indexOf(j))),
        ),
    ),
};
assert.deepEqual(model.forward(permuted).nextHidden, base.nextHidden);

// When only legal candidate set expands (same observed context), old raw
// pointer score is identical; probability normalization changes legitimately.
const only = model.evaluate(base, [choices[0]], factors);
const two = model.evaluate(base, [choices[0], choices[1]], factors);
assert.equal(only.scores[1].logits[0], two.scores[1].logits[two.scores[1].keys.indexOf('enemy:A')]);
assert.ok(two.logProb < only.logProb);
const reloaded = ContentPolicy.from(JSON.parse(JSON.stringify(model.export())));
assert.deepEqual(reloaded.forward(original).nextHidden, base.nextHidden);

const newIds = {
    selfFeatureIds: ['alert', 'hp', 'x', 'new-self'],
    descriptorFeatureIds: ['value', 'active', 'distance', 'kind', 'new-descriptor'],
    spatialFeatureIds: ['right', 'left', 'new-map'],
};
assert.throws(() => model.remapFeatures(newIds), /explicit/);
const migrated = model.remapFeatures(newIds, { allowNew: true });
const newObs = {
    ...original,
    self: Float32Array.of(original.self[2], original.self[0], original.self[1], 8),
    tokens: Float32Array.from(
        Array.from({ length: 4 }, (_, i) => [
            original.tokens[i * 4 + 2],
            original.tokens[i * 4 + 3],
            original.tokens[i * 4 + 1],
            original.tokens[i * 4],
            -9,
        ]).flat(),
    ),
    spatial: Float32Array.of(original.spatial[1], original.spatial[0], 99),
};
const migratedContext = migrated.forward(newObs);
assert.ok(migratedContext.nextHidden.every((value, i) => Math.abs(value - base.nextHidden[i]) < 1e-7));
assert.ok(
    Math.abs(
        migrated.evaluate(migratedContext, choices, factors).logProb - model.evaluate(base, choices, factors).logProb,
    ) < 1e-7,
);

// Same tokens/identical pooled raster features, warning on left versus right.
// Coarse bins retain location when a configured spatial bridge uses them.
const map = new SpatialEncoder({
    width: 48,
    height: 48,
    channelIds: [
        'valid',
        'blocked',
        'self',
        'rival',
        'hostile',
        'resource',
        'portal',
        'interact',
        'warning-origin',
        'warning-target',
        'warning-area',
    ],
    seed: 37,
});
const left = { cells: new Float32Array(48 * 48 * 11), mask: new Uint8Array(48 * 48).fill(1) };
const right = { cells: new Float32Array(left.cells.length), mask: left.mask };
for (let y = 20; y < 25; y++) {
    for (let x = 5; x < 10; x++) {
        left.cells[(y * 48 + x) * 11 + 10] = 1;
        right.cells[(y * 48 + x + 28) * 11 + 10] = 1;
    }
}
const l = map.forward(left),
    r = map.forward(right);
assert.deepEqual(l.embedding, r.embedding);
assert.notDeepEqual(l.bins, r.bins);
const spatialIds = Array.from({ length: 2 * map.contextSize }, (_, i) => 'map:' + i);
const hybrid = new ContentPolicy({ ...options, spatialFeatureIds: spatialIds });
const withMap = (context) => ({
    ...original,
    spatial: Float32Array.of(...new Float32Array(map.contextSize), ...context),
});
const leftObs = withMap(l.context),
    rightObs = withMap(r.context);
assert.deepEqual(hybrid.forward(leftObs).nextHidden, hybrid.forward(rightObs).nextHidden);
const different = l.context.findIndex((v, i) => v !== r.context[i]);
assert.ok(different >= map.outputSize);
hybrid.weights[hybrid.encoder.fusion1.offset + options.selfWidth + options.entityWidth + map.contextSize + different] =
    5;
assert.notDeepEqual(hybrid.forward(leftObs).nextHidden, hybrid.forward(rightObs).nextHidden);
console.log(
    'Content policy: relation/pointer BPTT max error ' +
        maxError.toExponential(2) +
        '; hidden descriptor/permutation/feature surgery exact; legal expansion raw score preserved; positional bins distinguish warnings only with enabled bridge.',
);
