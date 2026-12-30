import { PolicyGraph } from './recurrent.js';
import { PolicyNetwork, PolicyRandom } from './network.js';
import { ContentSpace } from './content-space.js';
import { QuantizedDense } from './quantized-dense.js';

const VERSION = 1;
const ARCHITECTURE = 'ragged-content-gru';
const DURATION = [1, 4, 8];
const DEFAULT_SPATIAL_IDS = ['global', 'local'].flatMap((scope) => [
    ...Array.from({ length: 64 }, (_, i) => scope + ':pool:' + i),
    ...Array.from({ length: 72 }, (_, i) => scope + ':bin:' + i),
]);
const sortedKeys = (keys) =>
    [...keys].sort((a, b) => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1));

// Module-private inference entry point. Mutable training models always run
// the reference graph, never a cache of stale embeddings.
const CACHED_FORWARD = Symbol('content-inference');

class EmbeddingCache {
    #entries = new Map();
    #hits = 0;
    #misses = 0;
    #evictions = 0;
    #collisions = 0;

    constructor(limit) {
        this.limit = limit;
    }

    read(parts, compute) {
        // Hash IEEE-754 bit patterns, not descriptor keys. The collision
        // check compares all words, including +0/-0; hashes are not identity.
        const words = parts.map((part) => new Uint32Array(part.buffer, part.byteOffset, part.length));
        let hash = 2166136261,
            length = 0;
        for (const part of words) {
            length += part.length;
            for (let i = 0; i < part.length; i++) {
                hash = Math.imul(hash ^ part[i], 16777619) >>> 0;
                hash = (hash ^ (hash >>> 16)) >>> 0;
            }
        }
        const entry = this.#entries.get(hash);
        if (entry && entry.key.length === length) {
            let offset = 0,
                equal = true;
            for (const part of words) {
                for (let i = 0; i < part.length; i++, offset++) {
                    if (part[i] !== entry.key[offset]) {
                        equal = false;
                        break;
                    }
                }
                if (!equal) {
                    break;
                }
            }
            if (equal) {
                this.#hits++;
                return entry.value;
            }
        }
        this.#misses++;
        const value = compute();
        const key = new Uint32Array(length);
        let offset = 0;
        for (const part of words) {
            key.set(part, offset);
            offset += part.length;
        }
        if (entry) {
            this.#collisions++;
        } else if (this.#entries.size >= this.limit) {
            this.#entries.delete(this.#entries.keys().next().value);
            this.#evictions++;
        }
        this.#entries.set(hash, { key, value });
        return value;
    }

    stats() {
        let bytes = 0;
        for (const entry of this.#entries.values()) {
            bytes += entry.key.byteLength + entry.value.byteLength;
        }
        return {
            entries: this.#entries.size,
            bytes,
            hits: this.#hits,
            misses: this.#misses,
            evictions: this.#evictions,
            collisions: this.#collisions,
        };
    }
}

/**
 * Content descriptors are an unordered visible set. Identities are used only
 * to resolve relation edges and legal commands, never as neural features or
 * learned ID embeddings. Number of descriptors/abilities does not resize the
 * model. Semantic feature manifests are explicit migration contracts.
 */
export class ContentPolicy {
    constructor({
        selfFeatureIds = ContentSpace.selfFeatureIds,
        descriptorFeatureIds = ContentSpace.featureIds,
        spatialFeatureIds = DEFAULT_SPATIAL_IDS,
        selfWidth = 80,
        entityWidth = 40,
        fusionWidth = 160,
        hidden = 128,
        seed = 1,
        weights,
    } = {}) {
        const ids = [selfFeatureIds, descriptorFeatureIds, spatialFeatureIds];
        if (
            ids.some(
                (list) =>
                    !Array.isArray(list) ||
                    list.some((id) => typeof id !== 'string' || !id) ||
                    new Set(list).size !== list.length,
            ) ||
            !selfFeatureIds.length ||
            !descriptorFeatureIds.length ||
            [selfWidth, entityWidth, fusionWidth, hidden].some((n) => !Number.isSafeInteger(n) || n < 1 || n > 1024)
        ) {
            throw new Error('Invalid content feature manifest');
        }
        this.schema = {
            selfFeatureIds: [...selfFeatureIds],
            descriptorFeatureIds: [...descriptorFeatureIds],
            spatialFeatureIds: [...spatialFeatureIds],
            selfWidth,
            entityWidth,
            fusionWidth,
            hidden,
        };
        this.hiddenSize = hidden;
        this.layout = new Map();
        let offset = 0;
        const dense = (name, input, output, small = false) => {
            const layer = {
                name,
                input,
                output,
                offset,
                bias: offset + input * output,
                end: offset + input * output + output,
                scale: small ? 0.01 : Math.sqrt(6 / (input + output)),
            };
            offset = layer.end;
            this.layout.set(name, layer);
            return layer;
        };
        const embedding = (name, count, width) => {
            const layer = {
                name,
                offset,
                bias: offset + count * width,
                end: offset + count * width,
                width,
                scale: 0.05,
            };
            offset = layer.end;
            this.layout.set(name, layer);
            return layer;
        };
        this.encoder = {
            self1: dense('self1', selfFeatureIds.length, selfWidth),
            self2: dense('self2', selfWidth, selfWidth),
            entity1: dense('entity1', descriptorFeatureIds.length, entityWidth),
            entity2: dense('entity2', entityWidth, entityWidth),
            relation: dense('relation', entityWidth * 3, entityWidth),
            attention: dense('attention', selfWidth, entityWidth),
            fusion1: dense('fusion1', selfWidth + entityWidth + spatialFeatureIds.length, fusionWidth),
            fusion2: dense('fusion2', fusionWidth, hidden),
        };
        this.gru = {
            zi: dense('zi', hidden, hidden),
            zh: dense('zh', hidden, hidden),
            ri: dense('ri', hidden, hidden),
            rh: dense('rh', hidden, hidden),
            ni: dense('ni', hidden, hidden),
            nh: dense('nh', hidden, hidden),
        };
        this.heads = new Map([
            [0, dense('intent', hidden, 16)],
            [2, dense('direction', hidden, 9)],
            [4, dense('duration', hidden, DURATION.length)],
            [5, dense('variant', hidden, 4)],
        ]);
        this.prefix = new Map([
            [0, embedding('intentPrefix', 16, hidden)],
            [2, embedding('directionPrefix', 9, hidden)],
            [4, embedding('durationPrefix', DURATION.length, hidden)],
        ]);
        this.pointer = new Map([
            [
                1,
                {
                    query: dense('targetQuery', hidden, entityWidth),
                    prefix: dense('targetPrefix', entityWidth, hidden),
                    none: embedding('targetNone', 1, entityWidth),
                },
            ],
            [
                3,
                {
                    query: dense('abilityQuery', hidden, entityWidth),
                    prefix: dense('abilityPrefix', entityWidth, hidden),
                    none: embedding('abilityNone', 1, entityWidth),
                },
            ],
        ]);
        this.critic = [dense('critic1', hidden, entityWidth), dense('critic2', entityWidth, 1)];
        this.parameterCount = offset;
        this.weights = new Float32Array(this.parameterCount);
        if (weights !== undefined) {
            if (weights.length !== offset) {
                throw new Error('Content policy weight shape mismatch');
            }
            this.weights.set(weights);
            if (!this.weights.every(Number.isFinite)) {
                throw new Error('Non-finite content policy weights');
            }
        } else {
            const random = new PolicyRandom(seed);
            for (const layer of this.layout.values()) {
                for (let i = layer.offset; i < layer.bias; i++) {
                    this.weights[i] = (random.next() * 2 - 1) * layer.scale;
                }
            }
            // Function-preserving bridge: structured-only and hybrid use the
            // SAME layout; spatial columns are initially zero, not random.
            const layer = this.encoder.fusion1,
                begin = selfWidth + entityWidth;
            for (let row = 0; row < layer.output; row++) {
                this.weights.fill(0, layer.offset + row * layer.input + begin, layer.offset + (row + 1) * layer.input);
            }
        }
    }

    static from(model) {
        if (model?.version !== VERSION || model.architecture !== ARCHITECTURE) {
            throw new Error('Unsupported content policy architecture');
        }
        return new this(model);
    }

    export() {
        return { version: VERSION, architecture: ARCHITECTURE, ...this.schema, weights: Array.from(this.weights) };
    }

    initialHidden() {
        return new Float32Array(this.hiddenSize);
    }

    #encode(observation, hidden, graph, cache = null) {
        const { selfFeatureIds, descriptorFeatureIds, spatialFeatureIds, entityWidth } = this.schema;
        const { self, tokens, mask, keys, links } = observation;
        const width = descriptorFeatureIds.length;
        const spatial = observation.spatial ?? new Float32Array(spatialFeatureIds.length);
        if (
            self.length !== selfFeatureIds.length ||
            tokens.length !== mask.length * width ||
            keys.length !== mask.length ||
            links.length !== mask.length * 2 ||
            spatial.length !== spatialFeatureIds.length ||
            !self.every(Number.isFinite) ||
            !spatial.every(Number.isFinite) ||
            !mask.every((v) => v === 0 || v === 1)
        ) {
            throw new Error('Invalid content observation shape or features');
        }
        const e = this.encoder,
            g = this.gru;
        const own = graph.activate(
            graph.dense(graph.activate(graph.dense(graph.leaf(self), e.self1), 'softsign'), e.self2),
            'softsign',
        );
        const base = new Map(),
            source = new Map();
        for (let i = 0; i < mask.length; i++) {
            if (!mask[i]) {
                continue;
            }
            const key = keys[i];
            if (typeof key !== 'string' || !key || base.has(key)) {
                throw new Error('Duplicate or invalid visible descriptor key');
            }
            const row = tokens.subarray(i * width, (i + 1) * width);
            if (!row.every(Number.isFinite)) {
                throw new Error('Non-finite visible descriptor');
            }
            const encodeRow = () =>
                graph.activate(
                    graph.dense(graph.activate(graph.dense(graph.leaf(row), e.entity1), 'softsign'), e.entity2),
                    'softsign',
                );
            base.set(key, cache ? graph.leaf(cache.base.read([row], () => encodeRow().data)) : encodeRow());
            source.set(key, i);
        }
        const zero = graph.leaf(new Float32Array(entityWidth));
        const gather = (index) => {
            if (!Number.isInteger(index) || index < -1 || index >= keys.length) {
                throw new Error('Invalid descriptor relation index');
            }
            return index < 0 || !mask[index] ? zero : base.get(keys[index]);
        };
        const rows = new Map();
        // Canonical key order makes pooling independent of storage order.
        for (const key of sortedKeys(base.keys())) {
            const index = source.get(key),
                row = base.get(key);
            const owner = gather(links[index * 2]),
                target = gather(links[index * 2 + 1]);
            const encodeRelation = () => {
                const linked = graph.concat(graph.concat(row, owner), target);
                return graph.add(row, graph.activate(graph.dense(linked, e.relation), 'softsign'));
            };
            rows.set(
                key,
                cache
                    ? graph.leaf(cache.relation.read([row.data, owner.data, target.data], () => encodeRelation().data))
                    : encodeRelation(),
            );
        }
        const pooled = graph.attention(graph.dense(own, e.attention), [...rows.values()]);
        const fused = graph.concat(graph.concat(own, pooled), graph.leaf(spatial));
        const f = graph.activate(
            graph.dense(graph.activate(graph.dense(fused, e.fusion1), 'softsign'), e.fusion2),
            'softsign',
        );
        const z = graph.activate(graph.add(graph.dense(f, g.zi), graph.dense(hidden, g.zh)), 'sigmoid');
        const r = graph.activate(graph.add(graph.dense(f, g.ri), graph.dense(hidden, g.rh)), 'sigmoid');
        const n = graph.activate(graph.add(graph.dense(f, g.ni), graph.dense(graph.multiply(r, hidden), g.nh)), 'tanh');
        const next = graph.mix(hidden, n, z);
        const critic = graph.dense(graph.activate(graph.dense(next, this.critic[0]), 'softsign'), this.critic[1]);
        return { graph, rows, next, critic, value: critic.data[0], nextHidden: next.data };
    }

    forward(observation, hidden = this.initialHidden()) {
        return this[CACHED_FORWARD](observation, hidden, null);
    }

    // Research-only alternate dense arithmetic. No descriptor cache and
    // explicitly excluded from gradientSequence and controller deployment.
    forwardWithDense(observation, hidden, backend) {
        if (hidden.length !== this.hiddenSize || !hidden.every(Number.isFinite) || !backend) {
            throw new Error('Invalid experimental dense inference');
        }
        const graph = new PolicyGraph(this.weights, null, backend);
        return this.#encode(observation, graph.leaf(hidden), graph);
    }

    [CACHED_FORWARD](observation, hidden, cache, backend = null) {
        if (hidden.length !== this.hiddenSize || !hidden.every(Number.isFinite)) {
            throw new Error('Invalid content recurrent state');
        }
        const graph = new PolicyGraph(this.weights, null, backend);
        return this.#encode(observation, graph.leaf(hidden), graph, cache);
    }

    static factors(row) {
        // Dynamic target/ability keys are pointers, not enum slots.
        return [
            row.intent,
            row.targetKey ?? null,
            row.direction,
            row.abilityKey ?? null,
            DURATION.indexOf(row.durationTicks),
            row.variant,
        ];
    }

    #factorize(ctx, legalRows, choose) {
        if (!legalRows.length) {
            throw new Error('Content policy requires legal commands');
        }
        const graph = ctx.graph,
            factors = [],
            terms = [],
            scores = [];
        let legal = legalRows.map((row) => ({ row, tuple: ContentPolicy.factors(row) })),
            prefix = ctx.next,
            logProb = 0,
            entropy = 0;
        for (let k = 0; k < 6; k++) {
            const values = [...new Set(legal.map((entry) => entry.tuple[k]))];
            const dynamic = this.pointer.get(k);
            let chosen, logits, ids, term, selectedDescriptor;
            if (dynamic) {
                const keys = sortedKeys(values);
                const descriptors = keys.map((key) => {
                    if (key === null) {
                        return graph.embedding(dynamic.none, 0);
                    }
                    const row = ctx.rows.get(key);
                    if (!row) {
                        throw new Error('Legal pointer references hidden/missing descriptor: ' + key);
                    }
                    return row;
                });
                ids = keys.map((_, i) => i);
                logits = graph.pointer(
                    graph.leaf(new Float32Array(ids.length)),
                    graph.dense(prefix, dynamic.query),
                    descriptors,
                    ids.map((i) => [i, i]),
                );
                chosen = choose(logits.data, ids, k, keys);
                term = graph.categorical(logits, ids, chosen);
                selectedDescriptor = descriptors[chosen];
                scores.push({ keys, logits: new Float32Array(logits.data) });
                chosen = keys[chosen];
            } else {
                ids = values.sort((a, b) => a - b);
                logits = graph.dense(prefix, this.heads.get(k));
                chosen = choose(logits.data, ids, k);
                term = graph.categorical(logits, ids, chosen);
                scores.push({ keys: ids, logits: Float32Array.from(ids, (id) => logits.data[id]) });
            }
            factors.push(chosen);
            terms.push(term.node);
            logProb += term.logProb;
            entropy += term.entropy;
            legal = legal.filter((entry) => entry.tuple[k] === chosen);
            if (dynamic) {
                prefix = graph.add(prefix, graph.dense(selectedDescriptor, dynamic.prefix));
            } else if (this.prefix.has(k)) {
                prefix = graph.add(prefix, graph.embedding(this.prefix.get(k), chosen));
            }
        }
        if (legal.length !== 1) {
            throw new Error('Content factor tuple must uniquely select one command');
        }
        const candidate = legal[0].row;
        return { candidate, action: candidate.command, factors, logProb, entropy, value: ctx.value, terms, scores };
    }

    select(ctx, legalRows, uniforms, greedy = false) {
        return this.#factorize(
            ctx,
            legalRows,
            (logits, ids, k) =>
                (greedy ? PolicyNetwork.greedy(logits, ids) : PolicyNetwork.sample(logits, ids, uniforms[k])).action,
        );
    }

    evaluate(ctx, legalRows, factors) {
        return this.#factorize(ctx, legalRows, (_logits, _ids, k, keys) =>
            keys ? keys.indexOf(factors[k]) : factors[k],
        );
    }

    gradientSequence(steps, initialHidden = this.initialHidden()) {
        if (!steps.length || initialHidden.length !== this.hiddenSize || !initialHidden.every(Number.isFinite)) {
            throw new Error('Invalid content training sequence');
        }
        const gradient = new Float64Array(this.parameterCount),
            graph = new PolicyGraph(this.weights, gradient);
        const initial = graph.leaf(initialHidden),
            trace = [];
        let hidden = initial;
        for (const step of steps) {
            const ctx = this.#encode(step.observation, hidden, graph);
            const result = this.evaluate(ctx, step.candidates, step.factors);
            const log = step.logProbGradient ?? 0,
                entropy = step.entropyGradient ?? 0,
                value = step.valueGradient ?? 0;
            if (![log, entropy, value].every(Number.isFinite)) {
                throw new Error('Non-finite content loss gradient');
            }
            for (const term of result.terms) {
                term.grad[0] += log;
                term.grad[1] += entropy;
            }
            ctx.critic.grad[0] += value;
            hidden = ctx.next;
            trace.push({ logProb: result.logProb, entropy: result.entropy, value: ctx.value });
        }
        graph.backward();
        if (!gradient.every(Number.isFinite)) {
            throw new Error('Non-finite content gradient');
        }
        return { gradient, trace, nextHidden: hidden.data, initialHiddenGradient: initial.grad };
    }

    /** Function-preserving named-column surgery for feature expansion/reorder. */
    remapFeatures(
        {
            selfFeatureIds = this.schema.selfFeatureIds,
            descriptorFeatureIds = this.schema.descriptorFeatureIds,
            spatialFeatureIds = this.schema.spatialFeatureIds,
        },
        { allowNew = false, allowDrop = false } = {},
    ) {
        const lists = [
            [this.schema.selfFeatureIds, selfFeatureIds],
            [this.schema.descriptorFeatureIds, descriptorFeatureIds],
            [this.schema.spatialFeatureIds, spatialFeatureIds],
        ];
        if (
            lists.some(
                ([old, next]) =>
                    (!allowNew && next.some((id) => !old.includes(id))) ||
                    (!allowDrop && old.some((id) => !next.includes(id))),
            )
        ) {
            throw new Error('Content semantic surgery requires explicit new/drop approval');
        }
        const next = new ContentPolicy({ ...this.schema, selfFeatureIds, descriptorFeatureIds, spatialFeatureIds });
        const remap = (name, oldIds, newIds, prefix = 0) => {
            const a = this.layout.get(name),
                b = next.layout.get(name);
            next.weights.fill(0, b.offset, b.bias);
            for (let row = 0; row < a.output; row++) {
                const from = a.offset + row * a.input,
                    to = b.offset + row * b.input;
                for (let j = 0; j < prefix; j++) {
                    next.weights[to + j] = this.weights[from + j];
                }
                for (const [j, id] of newIds.entries()) {
                    const i = oldIds.indexOf(id);
                    if (i >= 0) {
                        next.weights[to + prefix + j] = this.weights[from + prefix + i];
                    }
                }
                next.weights[b.bias + row] = this.weights[a.bias + row];
            }
        };
        remap('self1', lists[0][0], lists[0][1]);
        remap('entity1', lists[1][0], lists[1][1]);
        remap('fusion1', lists[2][0], lists[2][1], this.schema.selfWidth + this.schema.entityWidth);
        for (const [name, layer] of this.layout) {
            if (!['self1', 'entity1', 'fusion1'].includes(name)) {
                next.weights.set(this.weights.subarray(layer.offset, layer.end), next.layout.get(name).offset);
            }
        }
        return next;
    }
}

/** Immutable-by-ownership inference session; no public weight/graph references.
 * Cached bytes are derived scratch state, never authoritative or serialized.
 * Instantiate a new session for every deployed model version. */
export class ContentPolicyInference {
    #model;
    #cache;
    #quantized;
    #contexts = new WeakMap();

    constructor(manifest, { cacheEntries = 1024, quantized = null, quantBackend = 'auto' } = {}) {
        if (!Number.isSafeInteger(cacheEntries) || cacheEntries < 0 || cacheEntries > 8192) {
            throw new Error('Invalid descriptor cache capacity');
        }
        if (quantized) {
            if (
                manifest.weights !== undefined ||
                manifest.version !== VERSION ||
                manifest.architecture !== ARCHITECTURE
            ) {
                throw new Error('Quantized inference requires policy metadata, not duplicate FP32 weights');
            }
            this.#model = new ContentPolicy(manifest);
            this.#quantized = QuantizedDense.from(this.#model, quantized, { backend: quantBackend });
            // The sealed backend owns all dense bytes and retained embeddings.
            // Do not keep the layout constructor's temporary FP32 parameter array.
            this.#model.weights = new Float32Array(0);
        } else {
            this.#model = ContentPolicy.from(manifest);
        }
        this.#cache = cacheEntries
            ? { base: new EmbeddingCache(cacheEntries), relation: new EmbeddingCache(cacheEntries) }
            : null;
        this.hiddenSize = this.#model.hiddenSize;
        this.schema = Object.freeze({
            ...this.#model.schema,
            selfFeatureIds: Object.freeze([...this.#model.schema.selfFeatureIds]),
            descriptorFeatureIds: Object.freeze([...this.#model.schema.descriptorFeatureIds]),
            spatialFeatureIds: Object.freeze([...this.#model.schema.spatialFeatureIds]),
        });
        Object.freeze(this);
    }

    forward(observation, hidden = this.#model.initialHidden()) {
        const internal = this.#model[CACHED_FORWARD](observation, hidden, this.#cache, this.#quantized);
        const context = Object.freeze({ nextHidden: new Float32Array(internal.nextHidden), value: internal.value });
        this.#contexts.set(context, internal);
        return context;
    }

    select(context, candidates, uniforms, greedy = false) {
        const internal = this.#contexts.get(context);
        if (!internal) {
            throw new Error('Inference context belongs to another model');
        }
        return this.#model.select(internal, candidates, uniforms, greedy);
    }

    evaluate(context, candidates, factors) {
        const internal = this.#contexts.get(context);
        if (!internal) {
            throw new Error('Inference context belongs to another model');
        }
        return this.#model.evaluate(internal, candidates, factors);
    }

    quantizationStats() {
        return this.#quantized
            ? { backend: this.#quantized.backend, storage: { ...this.#quantized.storage }, ...this.#quantized.stats() }
            : null;
    }

    cacheStats() {
        return this.#cache ? { base: this.#cache.base.stats(), relation: this.#cache.relation.stats() } : null;
    }
}
