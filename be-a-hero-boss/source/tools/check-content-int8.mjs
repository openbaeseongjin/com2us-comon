import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';
import { performance } from 'node:perf_hooks';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';
import { ContentPolicy } from '../src/sim/policy/content-policy.js';
import { ContentSpace } from '../src/sim/policy/content-space.js';
import { SemanticRaster, SemanticRasterCache } from '../src/sim/policy/semantic-raster.js';
import { SpatialEncoder } from '../src/sim/policy/spatial-encoder.js';
import { DenseCalibration, QuantizedDense } from '../src/sim/policy/quantized-dense.js';
import { PolicyRandom } from '../src/sim/policy/network.js';

// No policy training, no deployment. Representative actual snapshots from the
// existing scripted AI game and disjoint chronological calibration/eval views.
const buckets = { village: [], field: [], castle: [], shadow: [] };
const seats = ['a', 'b', 'c', 'd'].map((id) => ({ id, source: 'ai' }));
const game = createSessionHost({
    matchId: 'int8-natural-preflight',
    seats,
    decide(tick, seat, read, state) {
        const view = read(),
            phase = view.content.world.players[seat].place;
        if (buckets[phase]?.length < 12 && tick % 7 === 0) {
            buckets[phase].push({ tick, view, state });
        }
        return defaultDecisions(tick, seat, () => view, state);
    },
});
try {
    while (!game.ended && game.tick < 2100 && !Object.values(buckets).every((rows) => rows.length >= 12)) {
        game.step();
    }
} finally {
    game.close();
}
assert.ok(buckets.village.length >= 10 && buckets.field.length >= 10 && buckets.castle.length >= 10);
const manifest = ContentPolicyController.createModel({ seed: 719, hybrid: true });
const model = ContentPolicy.from(manifest.policy);
const global = SpatialEncoder.from(manifest.global),
    local = SpatialEncoder.from(manifest.local);
const gw = global.createWorkspace(),
    lw = local.createWorkspace(),
    terrain = new SemanticRasterCache();
const random = new PolicyRandom(631);
const prepare = ({ tick, view, state }) => {
    const { observation, rows } = ContentSpace.prepare(view, state);
    const raster = SemanticRaster.observe(view, terrain);
    const g = global.forward({ cells: raster.global.data, mask: raster.global.mask }, gw);
    const l = local.forward({ cells: raster.local.data, mask: raster.local.mask }, lw);
    observation.spatial = Float32Array.of(...g.context, ...l.context);
    return {
        tick,
        id: view.id,
        view,
        state,
        observation,
        rows,
        uniforms: Array.from({ length: 6 }, () => random.next()),
    };
};
const calibrationRows = [],
    evalRows = [];
for (const rows of Object.values(buckets)) {
    if (rows.length > 1) {
        const middle = Math.floor(rows.length / 2);
        calibrationRows.push(...rows.slice(0, middle).map(prepare));
        evalRows.push(...rows.slice(middle).map(prepare));
    }
}
const sort = (a, b) => a.tick - b.tick || a.id.localeCompare(b.id);
calibrationRows.sort(sort);
evalRows.sort(sort);
const calibration = new DenseCalibration();
const memory = new Map();
for (const row of calibrationRows) {
    const ctx = model.forwardWithDense(row.observation, memory.get(row.id) ?? model.initialHidden(), calibration);
    if (row.rows.length) {
        model.select(ctx, row.rows, row.uniforms);
    }
    memory.set(row.id, ctx.nextHidden);
}
const denseCount = [...model.layout.values()].filter((layer) => layer.input !== undefined).length;
assert.equal(calibration.maxima.size, denseCount);
const js = new QuantizedDense(model, calibration);
const wasm = new QuantizedDense(model, calibration, { backend: 'wasm-simd' });
const errors = {
    rawLogitMax: 0,
    rawLogitSquared: 0,
    logits: 0,
    logProbMax: 0,
    valueMax: 0,
    hiddenMax: 0,
    greedyDisagreements: 0,
    sampleDisagreements: 0,
    inferenceRows: 0,
};
const fixed = [];
for (const row of evalRows) {
    const hidden = memory.get(row.id) ?? model.initialHidden();
    const fp = model.forward(row.observation, hidden);
    const qj = model.forwardWithDense(row.observation, hidden, js);
    const qw = model.forwardWithDense(row.observation, hidden, wasm);
    assert.deepEqual(qj.nextHidden, qw.nextHidden);
    assert.equal(qj.value, qw.value);
    errors.valueMax = Math.max(errors.valueMax, Math.abs(fp.value - qj.value));
    for (let i = 0; i < fp.nextHidden.length; i++) {
        errors.hiddenMax = Math.max(errors.hiddenMax, Math.abs(fp.nextHidden[i] - qj.nextHidden[i]));
    }
    memory.set(row.id, fp.nextHidden);
    if (!row.rows.length) {
        continue;
    }
    fixed.push({ ...row, hidden });
    errors.inferenceRows++;
    const sample = model.select(fp, row.rows, row.uniforms);
    const qSample = model.select(qj, row.rows, row.uniforms);
    const wSample = model.select(qw, row.rows, row.uniforms);
    assert.deepEqual(qSample.factors, wSample.factors);
    assert.equal(qSample.logProb, wSample.logProb);
    assert.deepEqual(qSample.scores, wSample.scores);
    const greedy = model.select(fp, row.rows, row.uniforms, true);
    const qGreedy = model.select(qj, row.rows, row.uniforms, true);
    const wGreedy = model.select(qw, row.rows, row.uniforms, true);
    assert.deepEqual(qGreedy.factors, wGreedy.factors);
    assert.equal(qGreedy.logProb, wGreedy.logProb);
    const differs = (a, b) => a.factors.some((v, i) => v !== b.factors[i]);
    errors.sampleDisagreements += Number(differs(sample, qSample));
    errors.greedyDisagreements += Number(differs(greedy, qGreedy));
    // Compare raw conditional logits on exactly the FP32-selected prefix,
    // even when the quantized greedy/sample decision diverges.
    const qEval = model.evaluate(qj, row.rows, sample.factors);
    const wEval = model.evaluate(qw, row.rows, sample.factors);
    assert.deepEqual(qEval.scores, wEval.scores);
    assert.equal(qEval.logProb, wEval.logProb);
    errors.logProbMax = Math.max(errors.logProbMax, Math.abs(sample.logProb - qEval.logProb));
    for (const [k, score] of sample.scores.entries()) {
        assert.deepEqual(score.keys, qEval.scores[k].keys);
        for (let i = 0; i < score.logits.length; i++) {
            const error = Math.abs(score.logits[i] - qEval.scores[k].logits[i]);
            errors.rawLogitMax = Math.max(errors.rawLogitMax, error);
            errors.rawLogitSquared += error * error;
            errors.logits++;
        }
    }
}
assert.ok(fixed.length > 10);
const evalStats = js.stats();
assert.deepEqual(evalStats, wasm.stats());
errors.rawLogitRmse = Math.sqrt(errors.rawLogitSquared / errors.logits);
delete errors.rawLogitSquared;
const times = {};
for (const [name, backend] of [
    ['fp32', null],
    ['int8-js', js],
    ['int8-wasm-simd', wasm],
]) {
    const measured = [];
    for (let repeat = 0; repeat < 4; repeat++) {
        for (const row of fixed) {
            const begin = performance.now();
            const ctx = backend
                ? model.forwardWithDense(row.observation, row.hidden, backend)
                : model.forward(row.observation, row.hidden);
            model.select(ctx, row.rows, row.uniforms);
            if (repeat > 0) {
                measured.push(performance.now() - begin);
            }
        }
    }
    measured.sort((a, b) => a - b);
    times[name] = {
        calls: measured.length,
        meanMs: measured.reduce((a, b) => a + b, 0) / measured.length,
        p95Ms: measured[Math.ceil(measured.length * 0.95) - 1],
        maxMs: measured.at(-1),
    };
}
console.log(
    JSON.stringify(
        {
            scope: 'untrained research manifest; post-training quant arithmetic preflight only; no gameplay quality claim',
            phases: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, v.length])),
            calibrationRows: calibrationRows.length,
            heldOutRows: evalRows.length,
            denseCount,
            parameterCount: model.parameterCount,
            storage: wasm.storage,
            exactJsWasm: true,
            errors,
            clipping: { values: evalStats.values, clipped: evalStats.clipped, fraction: evalStats.clipFraction },
            times,
            caveats:
                'Prepared actual observations, shared FP32 hidden input, no descriptor cache/physics/raster cost in timed section; spatial encoders/pool/pointer/nonlinear math FP32; resident test still owns FP32 weights and JS packed copies.',
        },
        null,
        2,
    ),
);

// Round-trip actual compact manifest with no FP32 matrices. Separate model
// identity from FP32; exact shared identity across integer JS and WASM kernels.
const packed = ContentPolicyController.createQuantizedModel(manifest, calibration);
assert.equal(packed.policy.weights, undefined);
const roundTrip = JSON.parse(JSON.stringify(packed));
assert.deepEqual(roundTrip, packed);
const quantJs = new ContentPolicyController(roundTrip, {
    seed: 43,
    quantBackend: 'js',
    cacheEntries: 0,
    terrainCache: false,
});
const quantWasm = new ContentPolicyController(roundTrip, { seed: 43, quantBackend: 'wasm-simd' });
const fpCached = new ContentPolicyController(manifest, { seed: 43 });
assert.equal(quantJs.identity, quantWasm.identity);
assert.notEqual(quantWasm.identity, fpCached.identity);
assert.equal(quantJs.quantizationStats().backend, 'js');
assert.equal(quantWasm.quantizationStats().backend, 'wasm-simd');
const tampered = structuredClone(roundTrip);
tampered.quantized.layers[0].activationScale *= 2;
assert.throws(() => new ContentPolicyController(tampered), /manifest\/hash/);
const oldValidate = WebAssembly.validate;
try {
    // Capability failure, NOT a user-facing browser or machine modification.
    WebAssembly.validate = () => false;
    const fallback = new ContentPolicyController(roundTrip, { seed: 43, quantBackend: 'auto' });
    assert.equal(fallback.quantizationStats().backend, 'js');
    assert.equal(fallback.identity, quantJs.identity);
    assert.throws(() => new ContentPolicyController(roundTrip, { quantBackend: 'wasm-simd' }), /SIMD unavailable/);
} finally {
    WebAssembly.validate = oldValidate;
}
const codec = createValueCodec();
const eq = (a, b) => assert.deepEqual(codec.encode(a), codec.encode(b));
const digestDecision = (result) => ({
    command: result.command,
    memory: result.memory,
    selection: result.selection && {
        factors: result.selection.factors,
        scores: result.selection.scores,
        logProb: result.selection.logProb,
        entropy: result.selection.entropy,
        value: result.selection.value,
    },
});
const config = { matchId: 'int8-authority-preflight', seats };
const matches = [
    createSessionHost({ ...config, policyController: quantJs }),
    createSessionHost({ ...config, policyController: quantWasm }),
];
const checkpoints = [];
try {
    for (let i = 1; i <= 48; i++) {
        matches.forEach((g) => g.step());
        eq(matches[0].save(), matches[1].save());
        checkpoints[i] = matches[1].save();
    }
    const mark = checkpoints.findIndex(
        (s, i) => i > 4 && i < 35 && s.streams.some((entry) => entry.policyMemory.remaining > 0),
    );
    assert.ok(mark > 0);
    const cold = createSessionHost({
        ...config,
        policyController: new ContentPolicyController(roundTrip, { seed: 43, quantBackend: 'js' }),
    });
    try {
        cold.load(codec.decode(codec.encode(checkpoints[mark])));
        for (let i = mark + 1; i <= 48; i++) {
            cold.step();
            eq(cold.save(), checkpoints[i]);
        }
    } finally {
        cold.close();
    }
    console.log(
        'INT8 actual authority JS/no-cache vs WASM/cache 4 seats ×48 ticks byte-exact, cold JS fallback replay active macro tick',
        mark,
    );
} finally {
    matches.forEach((g) => g.close());
}
// Full actual snapshot→decision timing: both quantized kernels receive the
// same independently calibrated checkpoint and cache rules, not reused FP32
// embeddings. FPGA/GPU/physics/production render are not measured here.
const fullTimes = {};
const expected = fixed.map(({ tick, view, state }) =>
    digestDecision(quantJs.decide(tick, view, state, quantJs.initial())),
);
for (const [name, spec, opts] of [
    ['fp32-cache', manifest, {}],
    ['int8-js-cache', roundTrip, { quantBackend: 'js' }],
    ['int8-wasm-simd-cache', roundTrip, { quantBackend: 'wasm-simd' }],
]) {
    const controller = new ContentPolicyController(spec, { seed: 43, ...opts });
    const first = [],
        warm = [];
    for (let repeat = 0; repeat < 3; repeat++) {
        for (const [i, { tick, view, state }] of fixed.entries()) {
            const start = performance.now();
            const result = controller.decide(tick, view, state, controller.initial());
            (repeat === 0 ? first : warm).push(performance.now() - start);
            if (name !== 'fp32-cache') {
                eq(digestDecision(result), expected[i]);
            }
        }
    }
    const summary = (data) => {
        data.sort((a, b) => a - b);
        return { mean: data.reduce((a, b) => a + b, 0) / data.length, p95: data[Math.ceil(data.length * 0.95) - 1] };
    };
    fullTimes[name] = { first: summary(first), warm: summary(warm), cache: controller.cacheStats() };
}
const output = resolve(process.argv[2] || 'artifacts/content-policy-int8-preflight.json');
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(roundTrip));
console.log(
    JSON.stringify({
        manifest: output,
        payloadHash: roundTrip.quantized.payloadHash,
        sourceHash: roundTrip.quantized.sourceHash,
        calibrationHash: roundTrip.quantized.calibrationHash,
        manifestJsonBytes: Buffer.byteLength(JSON.stringify(roundTrip)),
        fp32ManifestJsonBytes: Buffer.byteLength(JSON.stringify(manifest)),
        fullControllerTimes: fullTimes,
    }),
);
