import { PolicyGraph } from './recurrent.js';
import { PolicyNetwork, PolicyRandom } from './network.js';

const VERSION = 3;
const ARCHITECTURE = 'mlp3';

// Matched-capacity feed-forward baseline. Flattening the same visible entity
// rows and mask intentionally removes the recurrent state and shared pooling.
export class MLPPolicy {
    constructor({
        selfDim = 142,
        entityDim = 40,
        maxEntities = 24,
        factorSizes = [16, 48, 9, 7, 3, 4],
        layers = [160, 128, 128],
        criticWidth = 64,
        seed = 1,
        weights,
    } = {}) {
        if (
            factorSizes.length !== 6 ||
            layers.length !== 3 ||
            [selfDim, entityDim, maxEntities, criticWidth, ...factorSizes, ...layers].some(
                (x) => !Number.isSafeInteger(x) || x < 1 || x > 1024,
            )
        ) {
            throw new Error('Invalid MLP policy dimensions');
        }
        this.schema = {
            selfDim,
            entityDim,
            maxEntities,
            factorSizes: [...factorSizes],
            layers: [...layers],
            criticWidth,
        };
        this.hiddenSize = 0;
        this.factorSizes = this.schema.factorSizes;
        const width = layers.at(-1);
        const layout = [];
        let offset = 0;
        const dense = (input, output, small = false) => {
            const layer = {
                input,
                output,
                offset,
                bias: offset + input * output,
                scale: small ? 0.01 : Math.sqrt(6 / (input + output)),
            };
            offset += input * output + output;
            layout.push(layer);
            return layer;
        };
        const embedding = (count) => {
            const layer = { offset, bias: offset + count * width, width, scale: 0.05 };
            offset += count * width;
            layout.push(layer);
            return layer;
        };
        const input = selfDim + maxEntities * (entityDim + 1);
        this.encoder = [dense(input, layers[0]), dense(layers[0], layers[1]), dense(layers[1], width)];
        this.heads = factorSizes.map((count) => dense(width, count, true));
        this.prefix = factorSizes.slice(0, -1).map(embedding);
        // Target factor uses the same pointer contract, but dots with raw
        // masked entity features rather than learned recurrent embeddings.
        this.pointer = dense(width, entityDim);
        this.critic = [dense(width, criticWidth), dense(criticWidth, 1)];
        this.weights = new Float32Array(offset);
        this.parameterCount = offset;
        if (weights !== undefined) {
            if (weights.length !== offset) {
                throw new Error('MLP policy weight shape mismatch');
            }
            this.weights.set(weights);
            if (!this.weights.every(Number.isFinite)) {
                throw new Error('Non-finite MLP weights');
            }
        } else {
            const random = new PolicyRandom(seed);
            for (const layer of layout) {
                for (let i = layer.offset; i < layer.bias; i++) {
                    this.weights[i] = (random.next() * 2 - 1) * layer.scale;
                }
            }
        }
    }

    static from(model) {
        if (model?.version !== VERSION || model.architecture !== ARCHITECTURE) {
            throw new Error('Unsupported MLP model schema');
        }
        return new this(model);
    }

    export() {
        return { version: VERSION, architecture: ARCHITECTURE, ...this.schema, weights: Array.from(this.weights) };
    }

    initialHidden() {
        return new Float32Array(0);
    }

    #encode(observation, graph) {
        const { selfDim, entityDim, maxEntities } = this.schema,
            { self, entities, mask } = observation;
        if (
            self.length !== selfDim ||
            entities.length !== entityDim * maxEntities ||
            mask.length !== maxEntities ||
            !self.every(Number.isFinite) ||
            !mask.every((v) => v === 0 || v === 1)
        ) {
            throw new Error('MLP policy observation shape mismatch');
        }
        const flattened = new Float32Array(selfDim + maxEntities * (entityDim + 1));
        flattened.set(self);
        flattened.set(mask, selfDim + entityDim * maxEntities);
        const rows = Array.from({ length: maxEntities }, (_, i) => {
            if (!mask[i]) {
                return null;
            }
            const row = entities.subarray(i * entityDim, (i + 1) * entityDim);
            if (!row.every(Number.isFinite)) {
                throw new Error('Non-finite visible entity');
            }
            flattened.set(row, selfDim + i * entityDim);
            return graph.leaf(row);
        });
        let encoded = graph.leaf(flattened);
        for (const layer of this.encoder) {
            encoded = graph.activate(graph.dense(encoded, layer), 'softsign');
        }
        const critic = graph.dense(graph.activate(graph.dense(encoded, this.critic[0]), 'softsign'), this.critic[1]);
        return { graph, rows, next: encoded, critic, value: critic.data[0], nextHidden: this.initialHidden() };
    }

    forward(observation, hidden = this.initialHidden()) {
        if (hidden.length !== 0) {
            throw new Error('Feed-forward policy does not accept recurrent state');
        }
        return this.#encode(observation, new PolicyGraph(this.weights));
    }

    #factorize(ctx, candidates, choose) {
        if (!candidates.length) {
            throw new Error('MLP requires legal candidate rows');
        }
        const graph = ctx.graph,
            factors = [],
            terms = [];
        let legal = candidates,
            prefix = ctx.next,
            logProb = 0,
            entropy = 0;
        for (let k = 0; k < this.factorSizes.length; k++) {
            const ids = [...new Set(legal.map((c) => c.factors[k]))].sort((a, b) => a - b);
            let logits = graph.dense(prefix, this.heads[k]);
            if (k === 1) {
                const mapping = new Map();
                for (const candidate of legal) {
                    const entity = candidate.entity ?? candidate.entityIndex;
                    if (entity === undefined || entity < 0) {
                        continue;
                    }
                    const id = candidate.factors[k];
                    if (
                        !Number.isInteger(entity) ||
                        !ctx.rows[entity] ||
                        (mapping.has(id) && mapping.get(id) !== entity)
                    ) {
                        throw new Error('Inconsistent entity pointer');
                    }
                    mapping.set(id, entity);
                }
                if (mapping.size) {
                    logits = graph.pointer(logits, graph.dense(prefix, this.pointer), ctx.rows, mapping);
                }
            }
            const action = choose(logits.data, ids, k);
            const term = graph.categorical(logits, ids, action);
            factors.push(action);
            terms.push(term.node);
            logProb += term.logProb;
            entropy += term.entropy;
            legal = legal.filter((candidate) => candidate.factors[k] === action);
            if (k < this.prefix.length) {
                prefix = graph.add(prefix, graph.embedding(this.prefix[k], action));
            }
        }
        if (legal.length !== 1) {
            throw new Error('Candidate factor tuple must be unique');
        }
        return { candidate: legal[0], action: legal[0].command, factors, logProb, entropy, value: ctx.value, terms };
    }

    select(ctx, candidates, uniforms, greedy = false) {
        return this.#factorize(
            ctx,
            candidates,
            (logits, ids, k) =>
                (greedy ? PolicyNetwork.greedy(logits, ids) : PolicyNetwork.sample(logits, ids, uniforms[k])).action,
        );
    }

    evaluate(ctx, candidates, factors) {
        return this.#factorize(ctx, candidates, (_logits, _ids, k) => factors[k]);
    }

    // Same training contract as recurrent, but no state carry or BPTT.
    // Each observation contributes independently to a shared weight gradient.
    gradientSequence(steps, initialHidden = this.initialHidden()) {
        if (!steps.length || initialHidden.length !== 0) {
            throw new Error('Invalid feed-forward training sequence');
        }
        const gradient = new Float64Array(this.parameterCount),
            trace = [];
        for (const step of steps) {
            const graph = new PolicyGraph(this.weights, gradient);
            const ctx = this.#encode(step.observation, graph);
            const choice = this.evaluate(ctx, step.candidates, step.factors);
            const log = step.logProbGradient ?? 0,
                entropy = step.entropyGradient ?? 0,
                value = step.valueGradient ?? 0;
            if (![log, entropy, value].every(Number.isFinite)) {
                throw new Error('Non-finite MLP loss gradient');
            }
            for (const term of choice.terms) {
                term.grad[0] += log;
                term.grad[1] += entropy;
            }
            ctx.critic.grad[0] += value;
            trace.push({ logProb: choice.logProb, entropy: choice.entropy, value: ctx.value });
            graph.backward();
        }
        if (!gradient.every(Number.isFinite)) {
            throw new Error('Non-finite MLP gradient');
        }
        return { gradient, trace, nextHidden: this.initialHidden(), initialHiddenGradient: new Float64Array(0) };
    }
}
