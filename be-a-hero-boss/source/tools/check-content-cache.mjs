import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicy, ContentPolicyInference } from '../src/sim/policy/content-policy.js';
import { ContentPolicyController as Controller } from '../src/sim/policy/content-controller.js';

const codec = createValueCodec();
const byteEqual = (a, b) => assert.deepEqual(codec.encode(a), codec.encode(b));
const serialSelection = (selection) =>
    selection && {
        factors: selection.factors,
        action: selection.action,
        value: selection.value,
        logProb: selection.logProb,
        entropy: selection.entropy,
        scores: selection.scores,
    };
const source = new ContentPolicy({
    selfFeatureIds: ['hp', 'x'],
    descriptorFeatureIds: ['kind', 'cost', 'range', 'damage'],
    spatialFeatureIds: ['map'],
    selfWidth: 6,
    entityWidth: 5,
    fusionWidth: 6,
    hidden: 8,
    seed: 73,
});
const manifest = source.export();
const reference = new ContentPolicyInference(manifest, { cacheEntries: 0 });
const cached = new ContentPolicyInference(manifest, { cacheEntries: 16 });
const tiny = new ContentPolicyInference(manifest, { cacheEntries: 2 });
let observation = {
    self: Float32Array.of(0.4, 0.7),
    tokens: Float32Array.of(0.1, 0.2, 0.3, 0.4, 0.7, 0.8, 0.2, 0.1, 0.9, 0.1, 0.6, 0.2, 0.8, 0.3, 0.7, 0.2),
    keys: ['actor', 'target', 'ability', 'backup'],
    mask: Uint8Array.of(1, 1, 1, 1),
    links: Int32Array.of(-1, -1, -1, -1, 0, 1, -1, -1),
    spatial: Float32Array.of(0.3),
};
const candidates = [
    {
        intent: 14,
        targetKey: 'target',
        abilityKey: 'ability',
        direction: 1,
        durationTicks: 4,
        variant: 0,
        command: { type: 'input', attackPressed: true },
    },
    {
        intent: 14,
        targetKey: 'backup',
        abilityKey: 'ability',
        direction: 1,
        durationTicks: 4,
        variant: 0,
        command: { type: 'input', heavyPressed: true },
    },
];
const uniforms = [0.2, 0.4, 0.3, 0.7, 0.1, 0.6];
let state = source.initialHidden();
function compare(ob, current = state) {
    const expected = reference.forward(ob, current);
    for (const policy of [cached, tiny]) {
        const actual = policy.forward(ob, current);
        byteEqual(actual, expected);
        byteEqual(
            serialSelection(policy.select(actual, candidates, uniforms)),
            serialSelection(reference.select(expected, candidates, uniforms)),
        );
    }
    state = expected.nextHidden;
    return expected;
}
compare(observation);
compare(observation);
assert.ok(cached.cacheStats().base.hits >= 4 && cached.cacheStats().relation.hits >= 4);
assert.ok(tiny.cacheStats().base.evictions > 0 && tiny.cacheStats().relation.evictions > 0);
assert.ok(tiny.cacheStats().base.entries <= 2 && tiny.cacheStats().relation.entries <= 2);
const original = observation;
const previousStats = cached.cacheStats();
// Same descriptor key, different actual cost feature: must invalidate base
// and relation outputs depending on that descriptor.
observation = { ...observation, tokens: new Float32Array(observation.tokens) };
observation.tokens[9] += 0.6;
compare(observation);
assert.equal(cached.cacheStats().base.misses - previousStats.base.misses, 1);
assert.ok(cached.cacheStats().relation.misses > previousStats.relation.misses);
const afterCost = cached.cacheStats();
// Same feature row and key, different owner and target relation: only the
// related row's composed embedding should miss, base rows should all hit.
observation = { ...observation, links: new Int32Array(observation.links) };
observation.links[4] = 3;
observation.links[5] = 0;
compare(observation);
assert.equal(cached.cacheStats().base.misses, afterCost.base.misses);
assert.ok(cached.cacheStats().relation.misses > afterCost.relation.misses);
const beforeMask = cached.cacheStats();
observation = {
    ...observation,
    keys: [...observation.keys, 'hidden'],
    mask: Uint8Array.of(...observation.mask, 0),
    tokens: Float32Array.from([...observation.tokens, Infinity, NaN, -Infinity, NaN]),
    links: Int32Array.of(...observation.links, 999, 999),
};
compare(observation);
assert.equal(cached.cacheStats().base.misses, beforeMask.base.misses);
assert.equal(cached.cacheStats().relation.misses, beforeMask.relation.misses);
compare(original);
// Force a 32-bit FNV-word hash collision with a different finite feature row.
const bits = new Uint32Array(original.tokens.slice(0, 4).buffer);
const mix = (hash, word) => {
    const h = Math.imul(hash ^ word, 16777619) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
};
const h1 = mix(2166136261, bits[0]);
let collision;
for (let i = 1; i < 200; i++) {
    const first = bits[0] ^ i;
    const second = h1 ^ mix(2166136261, first) ^ bits[1];
    const probe = new Uint32Array([first, second, bits[2], bits[3]]);
    const vals = new Float32Array(probe.buffer);
    if (vals.every(Number.isFinite)) {
        collision = vals;
        break;
    }
}
assert.ok(collision);
const collided = { ...original, tokens: new Float32Array(original.tokens) };
collided.tokens.set(collision);
const beforeCollision = cached.cacheStats().base.collisions;
compare(collided);
assert.ok(cached.cacheStats().base.collisions > beforeCollision, 'collision must be explicitly detected');
compare(original);
// Source model/manifest mutation cannot alter an immutable inference session.
const stable = cached.forward(original, state);
const stableChoice = serialSelection(cached.select(stable, candidates, uniforms));
source.weights.fill(99);
manifest.weights.fill(-99);
const stableAgain = cached.forward(original, state);
byteEqual(stable, stableAgain);
stableAgain.nextHidden.fill(99);
byteEqual(serialSelection(cached.select(stableAgain, candidates, uniforms)), stableChoice);
assert.equal(stable.graph, undefined);
assert.throws(() => reference.select(stable, candidates, uniforms), /another model/);
console.log(
    'Descriptor cache synthetic: changed feature/cost, changed owner/target, hidden insertion, collision, eviction, immutable weights and opaque state exact.',
);

const model = Controller.createModel({ seed: 271, hybrid: true });
const options = { seed: 43 };
const baseline = new Controller(model, { ...options, cacheEntries: 0, terrainCache: false });
const full = new Controller(model, options);
assert.equal(baseline.identity, full.identity);
const seats = ['a', 'b', 'c', 'd'].map((id) => ({ id, source: 'ai' }));
const config = { matchId: 'content-cache-authority', seats };
const matches = [
    createSessionHost({ ...config, policyController: baseline }),
    createSessionHost({ ...config, policyController: full }),
];
const checkpoints = [];
try {
    for (let i = 1; i <= 48; i++) {
        for (const match of matches) {
            match.step();
        }
        byteEqual(matches[0].save(), matches[1].save());
        checkpoints[i] = matches[1].save();
    }
    const mark = checkpoints.findIndex(
        (s, i) => i > 4 && i < 35 && s.streams.some((entry) => entry.policyMemory.remaining > 0),
    );
    assert.ok(mark > 0);
    // Reload into a newly created, cold cache; cache state is never checkpointed.
    const cold = createSessionHost({ ...config, policyController: new Controller(model, options) });
    try {
        cold.load(codec.decode(codec.encode(checkpoints[mark])));
        for (let i = mark + 1; i <= 48; i++) {
            cold.step();
            byteEqual(cold.save(), checkpoints[i]);
        }
    } finally {
        cold.close();
    }
    console.log(
        'Descriptor/terrain cache: 4-seat actual authority snapshots exact, cold replay from active macro tick',
        mark,
    );
} finally {
    matches.forEach((g) => g.close());
}

// Natural field snapshots from the existing real AI route; no injected
// equipment, synthetic game situation or training. The benchmark does not
// include game physics, only actual snapshot→controller decision.
const rows = [];
const natural = createSessionHost({
    ...config,
    matchId: 'content-cache-natural',
    decide(tick, seat, read, status) {
        const view = read(),
            phase = view.content.world.players[seat].place;
        if (phase === 'field' && rows.length < 20 && tick % 3 === 0) {
            rows.push({ tick, view, status });
        }
        return defaultDecisions(tick, seat, () => view, status);
    },
});
try {
    while (rows.length < 20 && !natural.ended && natural.tick < 1200) {
        natural.step();
    }
} finally {
    natural.close();
}
assert.equal(rows.length, 20);
const structuredModel = { ...model, global: null, local: null };
const variants = [
    ['structured-reference', structuredModel, { cacheEntries: 0, terrainCache: false }],
    ['structured-cached', structuredModel, { cacheEntries: 1024, terrainCache: false }],
    ['hybrid-reference', model, { cacheEntries: 0, terrainCache: false }],
    ['hybrid-policy-cache', model, { cacheEntries: 1024, terrainCache: false }],
    ['hybrid-terrain-cache', model, { cacheEntries: 0, terrainCache: true }],
    ['hybrid-combined-cache', model, { cacheEntries: 1024, terrainCache: true }],
];
const summarize = (times) => {
    times.sort((a, b) => a - b);
    return {
        mean: times.reduce((a, b) => a + b, 0) / times.length,
        p95: times[Math.ceil(times.length * 0.95) - 1],
        max: times.at(-1),
    };
};
const tape = rows.map(({ tick, view, status }) => {
    const result = baseline.decide(tick, view, status, baseline.initial());
    return { command: result.command, memory: result.memory, selection: serialSelection(result.selection) };
});
for (const [name, specification, variantOptions] of variants) {
    const controller = new Controller(specification, { ...options, ...variantOptions });
    const first = [],
        warm = [];
    for (let rep = 0; rep < 3; rep++) {
        for (const [i, { tick, view, status }] of rows.entries()) {
            const t = performance.now();
            const result = controller.decide(tick, view, status, controller.initial());
            (rep === 0 ? first : warm).push(performance.now() - t);
            // Zero-spatial initialization makes structured and hybrid
            // byte-exact as well. Same random stream and selected macros.
            byteEqual(
                { command: result.command, memory: result.memory, selection: serialSelection(result.selection) },
                tape[i],
            );
        }
    }
    console.log(
        JSON.stringify({
            name,
            snapshots: rows.length,
            first: summarize(first),
            warm: summarize(warm),
            cache: controller.cacheStats(),
        }),
    );
}
