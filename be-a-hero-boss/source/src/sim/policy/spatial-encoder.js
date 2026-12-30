import { PolicyRandom } from './network.js';

const VERSION = 1;
const KIND = 'semantic-depthwise-stride2';

class SpatialLayer {
    constructor(width, height, input, output, offset) {
        this.inputWidth = width;
        this.inputHeight = height;
        this.width = Math.ceil(width / 2);
        this.height = Math.ceil(height / 2);
        this.input = input;
        this.output = output;
        this.cells = this.width * this.height;
        this.depth = offset;
        this.point = offset + 9 * input;
        this.bias = this.point + input * output;
        this.end = this.bias + output;
        // Geometry never depends on the game map. Precompute row-major
        // receptive-field cell indices; -1 denotes out-of-domain padding.
        this.neighbors = new Int32Array(this.cells * 9);
        let validTaps = 0;
        for (let y = 0; y < this.height; y++) {
            for (let x = 0; x < this.width; x++) {
                const cell = y * this.width + x;
                for (let ky = 0; ky < 3; ky++) {
                    for (let kx = 0; kx < 3; kx++) {
                        const sx = x * 2 + kx - 1,
                            sy = y * 2 + ky - 1;
                        const valid = sx >= 0 && sx < width && sy >= 0 && sy < height;
                        this.neighbors[cell * 9 + ky * 3 + kx] = valid ? sy * width + sx : -1;
                        validTaps += Number(valid);
                    }
                }
            }
        }
        this.maxMultiplyAdds = validTaps * input + this.cells * input * output;
    }

    createBuffer() {
        return {
            cells: new Float32Array(this.cells * this.output),
            mask: new Uint8Array(this.cells),
            depth: new Float64Array(this.input),
        };
    }

    forward(cells, mask, weights, buffer) {
        const { input, output, depth, point, bias, neighbors } = this;
        const values = buffer.cells,
            visible = buffer.mask,
            scratch = buffer.depth;
        for (let cell = 0; cell < this.cells; cell++) {
            scratch.fill(0);
            let observed = false;
            for (let tap = 0; tap < 9; tap++) {
                const source = neighbors[cell * 9 + tap];
                // Unknown cells contribute neither value nor learned bias.
                // Masked NaN/Infinity is ignored, not propagated.
                if (source < 0 || !mask[source]) {
                    continue;
                }
                observed = true;
                const begin = source * input,
                    kernel = depth + tap * input;
                for (let c = 0; c < input; c++) {
                    scratch[c] += cells[begin + c] * weights[kernel + c];
                }
            }
            visible[cell] = Number(observed);
            const start = cell * output;
            if (!observed) {
                values.fill(0, start, start + output);
                continue;
            }
            for (let c = 0; c < output; c++) {
                const kernel = point + c * input;
                let sum = weights[bias + c];
                for (let i = 0; i < input; i++) {
                    sum += weights[kernel + i] * scratch[i];
                }
                values[start + c] = sum / (1 + Math.abs(sum));
            }
        }
    }
}

/**
 * Two learnable depthwise/pointwise convolutions and explicit support mask.
 *
 * Inputs are Float32 cell-major [height,width,channels] and Uint8 support mask.
 * The caller owns semantic raster construction, visible information and geometry.
 * No map IDs, position heuristics, time, actions or simulation data are imported.
 */
export class SpatialEncoder {
    constructor({ width, height, channelIds, hiddenChannels = 16, featureChannels = 32, seed = 1, weights } = {}) {
        if (
            !Array.isArray(channelIds) ||
            !channelIds.length ||
            channelIds.some((id) => typeof id !== 'string' || !id) ||
            new Set(channelIds).size !== channelIds.length ||
            [width, height, hiddenChannels, featureChannels, channelIds.length].some(
                (n) => !Number.isSafeInteger(n) || n < 1 || n > 256,
            )
        ) {
            throw new Error('Invalid spatial encoder schema');
        }
        this.schema = { width, height, channelIds: [...channelIds], hiddenChannels, featureChannels };
        this.first = new SpatialLayer(width, height, channelIds.length, hiddenChannels, 0);
        this.second = new SpatialLayer(
            this.first.width,
            this.first.height,
            hiddenChannels,
            featureChannels,
            this.first.end,
        );
        this.parameterCount = this.second.end;
        this.maxMultiplyAdds = this.first.maxMultiplyAdds + this.second.maxMultiplyAdds;
        this.outputSize = 2 * featureChannels;
        // Coarse position-sensitive summaries of learned channels. Unlike
        // global mean/max, these distinguish left/right and upper/lower.
        this.binChannels = Math.min(8, featureChannels);
        this.contextSize = this.outputSize + 9 * this.binChannels;
        this.weights = new Float32Array(this.parameterCount);
        if (weights !== undefined) {
            if (weights.length !== this.weights.length) {
                throw new Error('Spatial weight shape mismatch');
            }
            this.weights.set(weights);
            if (!this.weights.every(Number.isFinite)) {
                throw new Error('Non-finite spatial encoder weights');
            }
        } else {
            const random = new PolicyRandom(seed);
            for (const layer of [this.first, this.second]) {
                const depthScale = Math.sqrt(6 / 10);
                const pointScale = Math.sqrt(6 / (layer.input + layer.output));
                for (let i = layer.depth; i < layer.point; i++) {
                    this.weights[i] = (random.next() * 2 - 1) * depthScale;
                }
                for (let i = layer.point; i < layer.bias; i++) {
                    this.weights[i] = (random.next() * 2 - 1) * pointScale;
                }
            }
        }
    }

    static from(model) {
        if (model?.version !== VERSION || model.kind !== KIND) {
            throw new Error('Unsupported spatial encoder schema');
        }
        return new this(model);
    }

    export() {
        return { version: VERSION, kind: KIND, ...this.schema, weights: Array.from(this.weights) };
    }

    createWorkspace() {
        return {
            first: this.first.createBuffer(),
            second: this.second.createBuffer(),
            sum: new Float64Array(this.schema.featureChannels),
            embedding: new Float32Array(this.outputSize),
            binSum: new Float64Array(9 * this.binChannels),
            binCount: new Uint32Array(9),
            bins: new Float32Array(9 * this.binChannels),
            context: new Float32Array(this.contextSize),
        };
    }

    /**
     * The return buffers are owned by workspace. Supply a separate workspace
     * per simultaneous inference, or copy output before reusing it.
     */
    forward({ cells, mask }, workspace = this.createWorkspace()) {
        const { width, height, featureChannels, channelIds } = this.schema,
            channels = channelIds.length;
        if (cells.length !== width * height * channels || mask.length !== width * height) {
            throw new Error('Spatial raster shape mismatch');
        }
        for (let cell = 0; cell < mask.length; cell++) {
            const observed = mask[cell];
            if (observed !== 0 && observed !== 1) {
                throw new Error('Invalid spatial support mask');
            }
            if (observed) {
                const begin = cell * channels;
                for (let c = 0; c < channels; c++) {
                    if (!Number.isFinite(cells[begin + c])) {
                        throw new Error('Non-finite visible raster cell');
                    }
                }
            }
        }
        this.first.forward(cells, mask, this.weights, workspace.first);
        this.second.forward(workspace.first.cells, workspace.first.mask, this.weights, workspace.second);
        const features = workspace.second.cells,
            support = workspace.second.mask,
            { embedding, sum, binSum, binCount, bins, context } = workspace;
        sum.fill(0);
        binSum.fill(0);
        binCount.fill(0);
        bins.fill(0);
        embedding.fill(-Infinity, featureChannels);
        let count = 0;
        for (let cell = 0; cell < support.length; cell++) {
            if (!support[cell]) {
                continue;
            }
            count++;
            const start = cell * featureChannels;
            const x = cell % this.second.width,
                y = Math.floor(cell / this.second.width);
            const bin = Math.floor((3 * y) / this.second.height) * 3 + Math.floor((3 * x) / this.second.width);
            binCount[bin]++;
            for (let c = 0; c < this.binChannels; c++) {
                binSum[bin * this.binChannels + c] += features[start + c];
            }
            for (let c = 0; c < featureChannels; c++) {
                const value = features[start + c];
                sum[c] += value;
                embedding[featureChannels + c] = Math.max(embedding[featureChannels + c], value);
            }
        }
        if (!count) {
            embedding.fill(0);
        } else {
            for (let c = 0; c < featureChannels; c++) {
                embedding[c] = sum[c] / count;
            }
        }
        for (let bin = 0; bin < binCount.length; bin++) {
            if (binCount[bin]) {
                for (let c = 0; c < this.binChannels; c++) {
                    bins[bin * this.binChannels + c] = binSum[bin * this.binChannels + c] / binCount[bin];
                }
            }
        }
        context.set(embedding);
        context.set(bins, this.outputSize);
        return {
            embedding,
            bins,
            context,
            features,
            mask: support,
            width: this.second.width,
            height: this.second.height,
            count,
        };
    }

    /**
     * Preserve learned channels by semantic identity, not by raster index.
     * New channels have zero output weights (no effect until trained); dropping old
     * semantics requires explicit permission. Existing layers stay identical.
     */
    remapChannels(channelIds, { allowNew = false, allowDrop = false } = {}) {
        const old = this.schema.channelIds;
        if (
            (!allowNew && channelIds.some((id) => !old.includes(id))) ||
            (!allowDrop && old.some((id) => !channelIds.includes(id)))
        ) {
            throw new Error('Spatial semantic migration requires explicit new/drop approval');
        }
        const next = new SpatialEncoder({ ...this.schema, channelIds });
        const a = this.first,
            b = next.first;
        // Retain initialized depth kernels for new semantics, but zero their
        // output columns. This preserves the function and allows learning
        // (zeroing both factors would make their gradients vanish).
        next.weights.fill(0, b.point, b.bias);
        for (const [index, id] of channelIds.entries()) {
            const source = old.indexOf(id);
            if (source < 0) {
                continue;
            }
            for (let tap = 0; tap < 9; tap++) {
                next.weights[b.depth + tap * b.input + index] = this.weights[a.depth + tap * a.input + source];
            }
            for (let c = 0; c < a.output; c++) {
                next.weights[b.point + c * b.input + index] = this.weights[a.point + c * a.input + source];
            }
        }
        next.weights.set(this.weights.subarray(a.bias), b.bias);
        return next;
    }
}
