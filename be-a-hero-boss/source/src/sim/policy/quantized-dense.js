import { hashBytes } from '../../../vendor/gamekit/deterministic.js';

/** Research-only INT8 dense kernels. Keep geometry, masks, dynamic pointers,
 * biases, scales, nonlinearities and hidden states in the original FP32 path. */
export class DenseCalibration {
    maxima = new Map();
    counts = new Map();

    observe(values, layer) {
        let max = this.maxima.get(layer.name) ?? 0;
        for (const value of values) {
            max = Math.max(max, Math.abs(value));
        }
        this.maxima.set(layer.name, max);
        this.counts.set(layer.name, (this.counts.get(layer.name) ?? 0) + values.length);
    }

    scale(name) {
        if (!this.maxima.has(name)) {
            throw new Error('Missing activation calibration: ' + name);
        }
        return Math.fround(Math.max(1e-8, this.maxima.get(name) / 127));
    }
}

const uleb = (n) => {
    const result = [];
    do {
        const byte = n & 127;
        n >>>= 7;
        result.push(n ? byte | 128 : byte);
    } while (n);
    return result;
};
const section = (id, bytes) => [id, ...uleb(bytes.length), ...bytes];
const name = (s) => [s.length, ...Array.from(s, (c) => c.charCodeAt(0))];
const get = (i) => [0x20, i],
    set = (i) => [0x21, i],
    constant = (i) => [0x41, i];
const simd = (op) => [0xfd, ...uleb(op)];
const vload = [0xfd, 0, 0, 0];
const block = [0x02, 0x40],
    loop = [0x03, 0x40],
    end = 0x0b;

// Standard Wasm SIMD opcodes:
// https://github.com/WebAssembly/simd/blob/main/proposals/simd/BinarySIMD.md
// Equivalent to a row-major signed int8 matrix×vector dot. Each 16-byte
// chunk is sign-extended in two halves before i32x4.dot_i16x8_s. All lanes
// accumulate exactly in i32 (layer fan-in < 1024*2, under overflow limit).
// Padding bytes must be zero. One call handles every output row.
function matrixModule(pages) {
    const code = [
        2,
        2,
        0x7f,
        3,
        0x7b, // locals 5,6 = i32; 7,8,9 = v128
        ...constant(0),
        ...set(5),
        ...block,
        ...loop,
        ...get(5),
        ...get(3),
        0x4f,
        0x0d,
        1,
        ...simd(0x0c),
        ...new Array(16).fill(0),
        ...set(7),
        ...constant(0),
        ...set(6),
        ...block,
        ...loop,
        ...get(6),
        ...get(2),
        0x4f,
        0x0d,
        1,
        ...get(0),
        ...get(6),
        0x6a,
        ...vload,
        ...set(8),
        ...get(1),
        ...get(5),
        ...get(2),
        0x6c,
        0x6a,
        ...get(6),
        0x6a,
        ...vload,
        ...set(9),
        ...get(7),
        ...get(8),
        ...simd(0x87),
        ...get(9),
        ...simd(0x87),
        ...simd(0xba),
        ...simd(0xae),
        ...set(7),
        ...get(7),
        ...get(8),
        ...simd(0x88),
        ...get(9),
        ...simd(0x88),
        ...simd(0xba),
        ...simd(0xae),
        ...set(7),
        ...get(6),
        ...constant(16),
        0x6a,
        ...set(6),
        0x0c,
        0,
        end,
        end,
        ...get(4),
        ...get(5),
        ...constant(4),
        0x6c,
        0x6a,
        ...get(7),
        ...simd(0x1b),
        0,
        ...get(7),
        ...simd(0x1b),
        1,
        0x6a,
        ...get(7),
        ...simd(0x1b),
        2,
        0x6a,
        ...get(7),
        ...simd(0x1b),
        3,
        0x6a,
        0x36,
        2,
        0,
        ...get(5),
        ...constant(1),
        0x6a,
        ...set(5),
        0x0c,
        0,
        end,
        end,
        end,
    ];
    return Uint8Array.from([
        0,
        97,
        115,
        109,
        1,
        0,
        0,
        0,
        ...section(1, [1, 0x60, 5, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0]),
        ...section(3, [1, 0]),
        ...section(5, [1, 0, ...uleb(pages)]),
        ...section(7, [2, ...name('memory'), 2, 0, ...name('matmul'), 0, 0]),
        ...section(10, [1, ...uleb(code.length), ...code]),
    ]);
}

const quantize = (value, scale) => {
    const rounded = Math.round(Math.abs(value) / scale);
    return Math.sign(value) * Math.min(127, rounded);
};

const CODEC = 'content-w8a8-1';
const textEncoder = new TextEncoder();
const hash = (object) => hashBytes(textEncoder.encode(JSON.stringify(object))).toString(16);
const toBase64 = (bytes) => {
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) {
        text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(text);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const finite32 = (values, count) => {
    if (!Array.isArray(values) || values.length !== count) {
        throw new Error('Invalid quantized float vector');
    }
    const result = Float32Array.from(values);
    if (!result.every(Number.isFinite)) {
        throw new Error('Invalid quantized finite float vector');
    }
    return result;
};

export class QuantizedDense {
    #layers = new Map();
    #retained = new Map();
    #scratch;
    #wasm;
    #clipped = 0;
    #values = 0;
    #manifest;

    static from(model, manifest, options = {}) {
        return new this(model, null, { ...options, manifest });
    }

    constructor(model, calibration, { backend = 'js', manifest } = {}) {
        if (!['js', 'wasm-simd', 'auto'].includes(backend)) {
            throw new Error('Unknown INT8 backend');
        }
        this.backend = backend;
        let denseWeights = 0,
            metadataBytes = 0,
            paddedBytes = 0,
            maxStride = 0,
            maxOutput = 0;
        const source = manifest ? null : model.export();
        const policySchema = { version: 1, architecture: 'ragged-content-gru', ...model.schema };
        if (manifest) {
            const { payloadHash, ...payload } = manifest;
            if (
                payload.schema !== CODEC ||
                hash(payload) !== payloadHash ||
                payload.policySchemaHash !== hash(policySchema) ||
                payload.parameterCount !== model.parameterCount ||
                payload.calibrationHash !== hash(payload.calibration) ||
                !Array.isArray(payload.layers) ||
                !Array.isArray(payload.retained)
            ) {
                throw new Error('Quantized model manifest/hash mismatch');
            }
            this.#manifest = structuredClone(manifest);
        }
        const encoded = new Map(manifest?.layers.map((l) => [l.name, l]) ?? []);
        const retained = new Map(manifest?.retained.map((l) => [l.name, l]) ?? []);
        if (manifest && (encoded.size !== manifest.layers.length || retained.size !== manifest.retained.length)) {
            throw new Error('Duplicate quantized layer');
        }
        for (const layer of model.layout.values()) {
            if (layer.input === undefined) {
                const data = manifest
                    ? finite32(retained.get(layer.name)?.values, layer.end - layer.offset)
                    : model.weights.slice(layer.offset, layer.end);
                if (manifest && retained.get(layer.name)?.width !== layer.width) {
                    throw new Error('Quantized retained embedding shape mismatch');
                }
                this.#retained.set(layer.name, { width: layer.width, values: data });
                continue;
            }
            const { input, output, offset, bias, name: layerName } = layer;
            const stride = Math.ceil(input / 16) * 16;
            const packed = new Int8Array(stride * output);
            let scales, biases, activationScale;
            if (manifest) {
                const saved = encoded.get(layerName);
                if (!saved || saved.input !== input || saved.output !== output) {
                    throw new Error('Quantized matrix schema mismatch');
                }
                scales = finite32(saved.scales, output);
                biases = finite32(saved.biases, output);
                activationScale = Math.fround(saved.activationScale);
                if (!scales.every((v) => v > 0) || !Number.isFinite(activationScale) || activationScale <= 0) {
                    throw new Error('Invalid quantization scales');
                }
                const compact = fromBase64(saved.int8);
                if (compact.length !== input * output || compact.includes(128)) {
                    throw new Error('Invalid symmetric INT8 matrix bytes');
                }
                for (let row = 0; row < output; row++) {
                    new Uint8Array(packed.buffer, row * stride, input).set(
                        compact.subarray(row * input, (row + 1) * input),
                    );
                }
            } else {
                scales = new Float32Array(output);
                biases = model.weights.slice(bias, bias + output);
                activationScale = calibration.scale(layerName);
                for (let j = 0; j < output; j++) {
                    let max = 0;
                    for (let i = 0; i < input; i++) {
                        max = Math.max(max, Math.abs(model.weights[offset + j * input + i]));
                    }
                    scales[j] = Math.fround(max ? max / 127 : 1);
                    for (let i = 0; i < input; i++) {
                        packed[j * stride + i] = quantize(model.weights[offset + j * input + i], scales[j]);
                    }
                }
            }
            this.#layers.set(layerName, {
                packed,
                scales,
                biases,
                stride,
                input,
                output,
                start: paddedBytes,
                activationScale,
                values: 0,
                clipped: 0,
            });
            denseWeights += input * output;
            metadataBytes += scales.byteLength + biases.byteLength + 4;
            paddedBytes += packed.byteLength;
            maxStride = Math.max(maxStride, stride);
            maxOutput = Math.max(maxOutput, output);
        }
        if (manifest && (encoded.size !== this.#layers.size || retained.size !== this.#retained.size)) {
            throw new Error('Unexpected quantized layer count');
        }
        const denseBiases = [...this.#layers.values()].reduce((sum, l) => sum + l.output, 0);
        const retainedBytes = 4 * (model.parameterCount - denseWeights - denseBiases);
        this.storage = {
            fp32Bytes: model.parameterCount * 4,
            packedBytes: denseWeights + metadataBytes + retainedBytes,
            paddedBytes: paddedBytes + metadataBytes + retainedBytes,
            int8Weights: denseWeights,
            fp32BiasCount: denseBiases,
            retainedFloat32Bytes: retainedBytes,
        };
        if (!manifest) {
            const calibrationManifest = [...this.#layers.keys()].map((name) => ({
                name,
                maxAbs: calibration.maxima.get(name),
                count: calibration.counts.get(name),
            }));
            const payload = {
                schema: CODEC,
                policySchemaHash: hash(policySchema),
                sourceHash: hash(source),
                calibrationHash: hash(calibrationManifest),
                calibration: calibrationManifest,
                parameterCount: model.parameterCount,
                layers: [...this.#layers.entries()].map(([name, l]) => {
                    const compact = new Uint8Array(l.input * l.output);
                    for (let row = 0; row < l.output; row++) {
                        compact.set(
                            new Uint8Array(l.packed.buffer, l.packed.byteOffset + row * l.stride, l.input),
                            row * l.input,
                        );
                    }
                    return {
                        name,
                        input: l.input,
                        output: l.output,
                        int8: toBase64(compact),
                        scales: Array.from(l.scales),
                        biases: Array.from(l.biases),
                        activationScale: l.activationScale,
                    };
                }),
                retained: [...this.#retained.entries()].map(([name, l]) => ({
                    name,
                    width: l.width,
                    values: Array.from(l.values),
                })),
            };
            this.#manifest = { ...payload, payloadHash: hash(payload) };
        }
        if (backend !== 'js') {
            const outputStart = Math.ceil((paddedBytes + maxStride) / 16) * 16;
            const pages = Math.ceil((outputStart + maxOutput * 4) / 65536);
            const bytes = matrixModule(pages);
            let instance;
            try {
                if (WebAssembly.validate(bytes)) {
                    instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
                }
            } catch (error) {
                if (backend === 'wasm-simd') {
                    throw error;
                }
            }
            if (instance) {
                const memory = instance.exports.memory;
                for (const l of this.#layers.values()) {
                    const view = new Int8Array(memory.buffer, l.start, l.packed.length);
                    view.set(l.packed);
                    l.packed = view; // release duplicate JS matrix storage
                }
                this.#wasm = {
                    matmul: instance.exports.matmul,
                    inputStart: paddedBytes,
                    outputStart,
                    sums: new Int32Array(memory.buffer, outputStart, maxOutput),
                };
                this.#scratch = new Int8Array(memory.buffer, paddedBytes, maxStride);
                this.storage.wasmMemoryBytes = memory.buffer.byteLength;
                this.storage.wasmModuleBytes = bytes.byteLength;
                this.backend = 'wasm-simd';
            } else if (backend === 'wasm-simd') {
                throw new Error('WebAssembly SIMD unavailable or kernel invalid');
            }
        }
        if (!this.#wasm) {
            this.backend = 'js';
            this.#scratch = new Int8Array(maxStride);
        }
    }

    export() {
        return structuredClone(this.#manifest);
    }

    embedding(layer, index) {
        const saved = this.#retained.get(layer.name);
        if (
            !saved ||
            saved.width !== layer.width ||
            !Number.isInteger(index) ||
            index < 0 ||
            (index + 1) * layer.width > saved.values.length
        ) {
            throw new Error('Quantized retained embedding mismatch');
        }
        return saved.values.subarray(index * saved.width, (index + 1) * saved.width);
    }

    dense(values, layer) {
        const stored = this.#layers.get(layer.name);
        if (!stored || values.length !== stored.input || layer.output !== stored.output) {
            throw new Error('Quantized dense shape mismatch');
        }
        const { packed, scales, biases, stride, input, output, activationScale } = stored;
        const scratch = this.#scratch;
        scratch.fill(0, 0, stride);
        let clipped = 0;
        const bound = activationScale * 127;
        for (let i = 0; i < input; i++) {
            clipped += Number(Math.abs(values[i]) > bound);
            scratch[i] = quantize(values[i], activationScale);
        }
        this.#values += input;
        this.#clipped += clipped;
        stored.values += input;
        stored.clipped += clipped;
        const result = new Float32Array(output);
        if (this.#wasm) {
            const w = this.#wasm;
            w.matmul(w.inputStart, stored.start, stride, output, w.outputStart);
            for (let j = 0; j < output; j++) {
                result[j] = biases[j] + w.sums[j] * scales[j] * activationScale;
            }
        } else {
            for (let j = 0; j < output; j++) {
                let sum = 0;
                for (let i = 0; i < input; i++) {
                    sum += packed[j * stride + i] * scratch[i];
                }
                result[j] = biases[j] + sum * scales[j] * activationScale;
            }
        }
        return result;
    }

    stats() {
        return {
            values: this.#values,
            clipped: this.#clipped,
            clipFraction: this.#values ? this.#clipped / this.#values : 0,
            layers: [...this.#layers.entries()].map(([name, l]) => ({
                name,
                values: l.values,
                clipped: l.clipped,
                activationScale: l.activationScale,
            })),
        };
    }
}
