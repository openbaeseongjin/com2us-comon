import assert from 'node:assert/strict';
import { SpatialEncoder } from '../src/sim/policy/spatial-encoder.js';
import { PolicyRandom } from '../src/sim/policy/network.js';

const channelIds = [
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
];
const random = new PolicyRandom(283);
function raster(width, height, channels, coverage = 1) {
    return {
        cells: Float32Array.from({ length: width * height * channels }, () => random.next()),
        mask: Uint8Array.from({ length: width * height }, () => Number(random.next() < coverage)),
    };
}

// Independent plain nested loop, no shared geometry cache. Compare complete
// feature maps and support against both tested shapes and odd dimensions.
function reference(input, meta, layerWeights) {
    const [w, h, channels, outputs] = meta;
    const ow = Math.ceil(w / 2),
        oh = Math.ceil(h / 2);
    const depthCount = 9 * channels,
        bias = depthCount + channels * outputs;
    const values = new Float32Array(ow * oh * outputs),
        mask = new Uint8Array(ow * oh);
    for (let y = 0; y < oh; y++) {
        for (let x = 0; x < ow; x++) {
            const accum = new Float64Array(channels);
            for (let ky = 0; ky < 3; ky++) {
                for (let kx = 0; kx < 3; kx++) {
                    const sx = 2 * x + kx - 1,
                        sy = 2 * y + ky - 1;
                    if (sx < 0 || sx >= w || sy < 0 || sy >= h || !input.mask[sy * w + sx]) {
                        continue;
                    }
                    mask[y * ow + x] = 1;
                    for (let c = 0; c < channels; c++) {
                        accum[c] +=
                            input.cells[(sy * w + sx) * channels + c] * layerWeights[(3 * ky + kx) * channels + c];
                    }
                }
            }
            if (!mask[y * ow + x]) {
                continue;
            }
            for (let c = 0; c < outputs; c++) {
                let z = layerWeights[bias + c];
                for (let i = 0; i < channels; i++) {
                    z += accum[i] * layerWeights[depthCount + c * channels + i];
                }
                values[(y * ow + x) * outputs + c] = z / (1 + Math.abs(z));
            }
        }
    }
    return { cells: values, mask };
}
const global = new SpatialEncoder({ width: 56, height: 40, channelIds, seed: 27 });
const local = new SpatialEncoder({ width: 48, height: 48, channelIds, seed: 27 });
for (const model of [global, local, new SpatialEncoder({ width: 17, height: 13, channelIds, seed: 27 })]) {
    const { width, height, hiddenChannels, featureChannels } = model.schema;
    const input = raster(width, height, channelIds.length, 0.63);
    const work = model.createWorkspace();
    const actual = model.forward(input, work);
    const first = reference(
        input,
        [width, height, channelIds.length, hiddenChannels],
        model.weights.subarray(0, model.first.end),
    );
    const second = reference(
        first,
        [Math.ceil(width / 2), Math.ceil(height / 2), hiddenChannels, featureChannels],
        model.weights.subarray(model.first.end),
    );
    assert.deepEqual(actual.features, second.cells);
    assert.deepEqual(actual.mask, second.mask);
    const reloaded = SpatialEncoder.from(JSON.parse(JSON.stringify(model.export())));
    assert.deepEqual(reloaded.forward(input).embedding, actual.embedding);
    const expected = new Float32Array(actual.embedding);
    const hidden = { cells: new Float32Array(input.cells), mask: input.mask };
    for (let i = 0; i < input.mask.length; i++) {
        if (!input.mask[i]) {
            hidden.cells.fill(NaN, i * channelIds.length, (i + 1) * channelIds.length);
        }
    }
    assert.deepEqual(model.forward(hidden, work).embedding, expected);
    const empty = {
        cells: new Float32Array(input.cells.length).fill(Infinity),
        mask: new Uint8Array(input.mask.length),
    };
    const cleared = model.forward(empty, work);
    assert.ok(cleared.features.every((v) => v === 0) && cleared.mask.every((v) => v === 0));
    assert.deepEqual(cleared.embedding, new Float32Array(model.outputSize));
    assert.deepEqual(cleared.context, new Float32Array(model.contextSize));
    input.mask[0] = 1;
    input.cells[0] = NaN;
    assert.throws(() => model.forward(input), /Non-finite/);
}

// Exact geometry equivariance for phase-preserving translation away from
// domain padding. Two stride-2 layers map a +4,+4 input shift to +1,+1 output.
const shiftA = { cells: new Float32Array(56 * 40 * 10), mask: new Uint8Array(56 * 40) };
const shiftB = { cells: new Float32Array(shiftA.cells.length), mask: new Uint8Array(shiftA.mask.length) };
for (let y = 8; y < 19; y++) {
    for (let x = 9; x < 25; x++) {
        const a = y * 56 + x,
            b = (y + 4) * 56 + x + 4;
        shiftA.mask[a] = shiftB.mask[b] = 1;
        for (let c = 0; c < 10; c++) {
            shiftA.cells[a * 10 + c] = shiftB.cells[b * 10 + c] = random.next();
        }
    }
}
const a = global.forward(shiftA),
    b = global.forward(shiftB);
for (let y = 0; y < a.height - 1; y++) {
    for (let x = 0; x < a.width - 1; x++) {
        const i = y * a.width + x,
            j = (y + 1) * a.width + x + 1;
        assert.equal(a.mask[i], b.mask[j]);
        assert.deepEqual(a.features.subarray(i * 32, (i + 1) * 32), b.features.subarray(j * 32, (j + 1) * 32));
    }
}
assert.deepEqual(a.embedding, b.embedding);
assert.ok(a.count > 0 && a.count === b.count);

// Semantic ID migration: permutation + an arbitrary new input channel must
// preserve the old function, not silently map weights by index.
const ids = [...channelIds].reverse().concat('new-semantic');
assert.throws(() => global.remapChannels(ids), /explicit/);
assert.throws(() => global.remapChannels(channelIds.slice(1)), /explicit/);
const expanded = global.remapChannels(ids, { allowNew: true });
const original = raster(56, 40, 10, 0.8);
const changed = {
    cells: Float32Array.from({ length: 56 * 40 * 11 }, (_, i) =>
        i % 11 === 10 ? random.next() : original.cells[Math.floor(i / 11) * 10 + (9 - (i % 11))],
    ),
    mask: original.mask,
};
assert.deepEqual(expanded.forward(changed).context, global.forward(original).context);
assert.ok(Array.from({ length: 9 }, (_, k) => expanded.weights[k * 11 + 10]).some((v) => v !== 0));
for (let c = 0; c < expanded.first.output; c++) {
    assert.equal(expanded.weights[expanded.first.point + c * 11 + 10], 0);
}
const report = {
    architecture: 'two stride-2 depthwise-separable 3x3 layers',
    inputChannels: 10,
    hiddenChannels: 16,
    featureChannels: 32,
    outputChannels: global.outputSize,
    parametersPerRaster: global.parameterCount,
    multiplyAdds: { global: global.maxMultiplyAdds, local: local.maxMultiplyAdds },
};
// Controlled personal-PC CPU measurement, no game, no training.
for (const [label, coverage] of [
    ['fully-observed', 1],
    ['10%-observed', 0.1],
]) {
    const x = raster(56, 40, 10, coverage),
        y = raster(48, 48, 10, coverage);
    const wx = global.createWorkspace(),
        wy = local.createWorkspace();
    for (let i = 0; i < 50; i++) {
        global.forward(x, wx);
        local.forward(y, wy);
    }
    const times = [];
    for (let i = 0; i < 200; i++) {
        const start = performance.now();
        global.forward(x, wx);
        local.forward(y, wy);
        times.push(performance.now() - start);
    }
    times.sort((m, n) => m - n);
    report[label] = {
        calls: times.length,
        meanMs: times.reduce((sum, v) => sum + v, 0) / times.length,
        p95Ms: times[189],
        maxMs: times.at(-1),
    };
}
console.log(
    'Spatial encoder: reference, geometry translation, masked purity, semantic remap, empty/finite/export PASS',
    JSON.stringify(report),
);
