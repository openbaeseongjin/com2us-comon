import { deterministicMath as M } from '../../../vendor/gamekit/deterministic.js';
import { PolicyRandom, PolicyNetwork } from './network.js';

const VERSION = 3;

// Differentiable fixed-order vector operations. The inference graph does not
// retain a tape; the exact same operations record gradients during learning.
export class PolicyGraph {
    constructor(weights, gradient = null, denseBackend = null) {
        if (gradient && denseBackend) {
            throw new Error('Experimental dense backend cannot alter training gradients');
        }
        this.weights = weights;
        this.denseBackend = denseBackend;
        this.gradient = gradient;
        this.tape = gradient ? [] : null;
    }

    leaf(data) {
        return { data, grad: this.tape ? new Float64Array(data.length) : null };
    }

    op(data, backward) {
        const node = this.leaf(data);
        if (this.tape) {
            this.tape.push(() => backward(node.grad));
        }
        return node;
    }

    dense(x, layer) {
        this.denseBackend?.observe?.(x.data, layer);
        if (this.denseBackend?.dense) {
            return this.leaf(this.denseBackend.dense(x.data, layer, this.weights));
        }
        const { input, output, offset, bias } = layer;
        const w = this.weights,
            data = new Float32Array(output);
        for (let j = 0; j < output; j++) {
            let sum = w[bias + j];
            for (let i = 0; i < input; i++) {
                sum += w[offset + j * input + i] * x.data[i];
            }
            data[j] = sum;
        }
        return this.op(data, (grad) => {
            for (let j = 0; j < output; j++) {
                const d = grad[j];
                this.gradient[bias + j] += d;
                for (let i = 0; i < input; i++) {
                    const k = offset + j * input + i;
                    this.gradient[k] += d * x.data[i];
                    x.grad[i] += d * w[k];
                }
            }
        });
    }

    activate(x, kind) {
        const data = Float32Array.from(x.data, (v) => {
            if (kind === 'softsign') {
                return v / (1 + Math.abs(v));
            }
            return kind === 'sigmoid' ? 1 / (1 + M.exp(-Math.max(-40, Math.min(40, v)))) : M.tanh(v);
        });
        return this.op(data, (grad) => {
            for (let i = 0; i < data.length; i++) {
                const y = data[i];
                const derivative =
                    kind === 'softsign'
                        ? 1 / (1 + Math.abs(x.data[i])) ** 2
                        : kind === 'sigmoid'
                          ? y * (1 - y)
                          : 1 - y * y;
                x.grad[i] += grad[i] * derivative;
            }
        });
    }

    add(x, y) {
        const data = Float32Array.from(x.data, (v, i) => v + y.data[i]);
        return this.op(data, (grad) => {
            for (let i = 0; i < grad.length; i++) {
                x.grad[i] += grad[i];
                y.grad[i] += grad[i];
            }
        });
    }

    multiply(x, y) {
        const data = Float32Array.from(x.data, (v, i) => v * y.data[i]);
        return this.op(data, (grad) => {
            for (let i = 0; i < grad.length; i++) {
                x.grad[i] += grad[i] * y.data[i];
                y.grad[i] += grad[i] * x.data[i];
            }
        });
    }

    mix(h, n, z) {
        const data = Float32Array.from(h.data, (v, i) => v + z.data[i] * (n.data[i] - v));
        return this.op(data, (grad) => {
            for (let i = 0; i < grad.length; i++) {
                h.grad[i] += grad[i] * (1 - z.data[i]);
                n.grad[i] += grad[i] * z.data[i];
                z.grad[i] += grad[i] * (n.data[i] - h.data[i]);
            }
        });
    }

    concat(x, y) {
        const data = new Float32Array(x.data.length + y.data.length);
        data.set(x.data);
        data.set(y.data, x.data.length);
        return this.op(data, (grad) => {
            for (let i = 0; i < x.data.length; i++) {
                x.grad[i] += grad[i];
            }
            for (let i = 0; i < y.data.length; i++) {
                y.grad[i] += grad[x.data.length + i];
            }
        });
    }

    embedding(layer, index) {
        if (this.denseBackend?.embedding) {
            return this.leaf(this.denseBackend.embedding(layer, index));
        }
        const begin = layer.offset + index * layer.width,
            data = this.weights.subarray(begin, begin + layer.width);
        return this.op(data, (grad) => {
            for (let i = 0; i < grad.length; i++) {
                this.gradient[begin + i] += grad[i];
            }
        });
    }

    attention(query, rows) {
        const width = query.data.length,
            data = new Float32Array(width);
        const ids = [];
        for (let j = 0; j < rows.length; j++) {
            if (rows[j]) {
                ids.push(j);
            }
        }
        if (!ids.length) {
            return this.leaf(data);
        }
        const scores = new Float32Array(rows.length),
            scale = 1 / Math.sqrt(width);
        for (const j of ids) {
            let dot = 0;
            for (let i = 0; i < width; i++) {
                dot += query.data[i] * rows[j].data[i];
            }
            scores[j] = dot * scale;
        }
        const p = PolicyNetwork.distribution(scores, ids);
        for (let k = 0; k < ids.length; k++) {
            const row = rows[ids[k]].data;
            for (let i = 0; i < width; i++) {
                data[i] += p[k] * row[i];
            }
        }
        return this.op(data, (grad) => {
            for (let k = 0; k < ids.length; k++) {
                const row = rows[ids[k]];
                let scoreGradient = 0;
                for (let i = 0; i < width; i++) {
                    scoreGradient += grad[i] * (row.data[i] - data[i]);
                }
                scoreGradient *= p[k] * scale;
                for (let i = 0; i < width; i++) {
                    row.grad[i] += p[k] * grad[i] + scoreGradient * query.data[i];
                    query.grad[i] += scoreGradient * row.data[i];
                }
            }
        });
    }

    pointer(base, query, rows, mapping) {
        const data = new Float32Array(base.data),
            scale = 1 / Math.sqrt(query.data.length);
        for (const [id, index] of mapping) {
            const row = rows[index];
            let dot = 0;
            for (let i = 0; i < query.data.length; i++) {
                dot += query.data[i] * row.data[i];
            }
            data[id] += dot * scale;
        }
        return this.op(data, (grad) => {
            for (let i = 0; i < data.length; i++) {
                base.grad[i] += grad[i];
            }
            for (const [id, index] of mapping) {
                const row = rows[index],
                    d = grad[id] * scale;
                for (let i = 0; i < query.data.length; i++) {
                    query.grad[i] += d * row.data[i];
                    row.grad[i] += d * query.data[i];
                }
            }
        });
    }

    categorical(logits, ids, action) {
        const probabilities = PolicyNetwork.distribution(logits.data, ids);
        const selected = ids.indexOf(action);
        if (selected < 0) {
            throw new Error('Chosen factor value is not legal');
        }
        let entropy = 0;
        for (const p of probabilities) {
            entropy -= p * M.log(p);
        }
        const logProb = M.log(probabilities[selected]);
        const node = this.op(Float64Array.of(logProb, entropy), (grad) => {
            for (let j = 0; j < ids.length; j++) {
                const p = probabilities[j];
                logits.grad[ids[j]] += grad[0] * ((j === selected ? 1 : 0) - p) - grad[1] * p * (M.log(p) + entropy);
            }
        });
        return { logProb, entropy, node };
    }

    backward() {
        for (let i = this.tape.length - 1; i >= 0; i--) {
            this.tape[i]();
        }
    }
}

export class RecurrentPolicy {
    constructor({
        selfDim = 128,
        entityDim = 40,
        maxEntities = 16,
        factorSizes = [16, 40, 9, 7, 3, 4],
        selfWidth = 128,
        entityWidth = 64,
        fusionWidth = 192,
        hidden = 128,
        seed = 1,
        weights,
    } = {}) {
        for (const n of [
            selfDim,
            entityDim,
            maxEntities,
            selfWidth,
            entityWidth,
            fusionWidth,
            hidden,
            ...factorSizes,
        ]) {
            if (!Number.isSafeInteger(n) || n < 1 || n > 1024) {
                throw new Error('Invalid recurrent policy dimension');
            }
        }
        if (factorSizes.length !== 6) {
            throw new Error('Expected six policy factors');
        }
        this.schema = {
            selfDim,
            entityDim,
            maxEntities,
            factorSizes: [...factorSizes],
            selfWidth,
            entityWidth,
            fusionWidth,
            hidden,
        };
        this.hiddenSize = hidden;
        this.factorSizes = this.schema.factorSizes;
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
        const embedding = (count, width) => {
            const layer = { offset, bias: offset + count * width, scale: 0.05, width };
            offset += count * width;
            layout.push(layer);
            return layer;
        };
        this.encoder = {
            self1: dense(selfDim, selfWidth),
            self2: dense(selfWidth, selfWidth),
            entity1: dense(entityDim, entityWidth),
            entity2: dense(entityWidth, entityWidth),
            attention: dense(selfWidth, entityWidth),
            fusion1: dense(selfWidth + entityWidth, fusionWidth),
            fusion2: dense(fusionWidth, hidden),
        };
        this.gru = {
            zInput: dense(hidden, hidden),
            zHidden: dense(hidden, hidden),
            rInput: dense(hidden, hidden),
            rHidden: dense(hidden, hidden),
            nInput: dense(hidden, hidden),
            nHidden: dense(hidden, hidden),
        };
        this.heads = factorSizes.map((count) => dense(hidden, count, true));
        this.prefix = factorSizes.slice(0, -1).map((count) => embedding(count, hidden));
        this.pointer = dense(hidden, entityWidth);
        // The critic has its own nonlinear head, independent of action prefix.
        this.critic = [dense(hidden, entityWidth), dense(entityWidth, 1)];
        this.weights = new Float32Array(offset);
        this.parameterCount = offset;
        if (weights !== undefined) {
            if (weights.length !== offset) {
                throw new Error('Recurrent policy weight shape mismatch');
            }
            this.weights.set(weights);
            if (!this.weights.every(Number.isFinite)) {
                throw new Error('Non-finite recurrent weights');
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
        if (model?.version !== VERSION) {
            throw new Error('Unsupported recurrent policy version');
        }
        return new this(model);
    }

    export() {
        return { version: VERSION, ...this.schema, weights: Array.from(this.weights) };
    }

    initialHidden() {
        return new Float32Array(this.hiddenSize);
    }

    #encode(observation, hidden, graph) {
        const { selfDim, entityDim, maxEntities } = this.schema;
        const { self, entities, mask } = observation;
        if (
            self.length !== selfDim ||
            entities.length !== entityDim * maxEntities ||
            mask.length !== maxEntities ||
            !self.every(Number.isFinite) ||
            !mask.every((x) => x === 0 || x === 1)
        ) {
            throw new Error('Recurrent policy observation shape mismatch');
        }
        const e = this.encoder,
            g = this.gru;
        const selfEmbed = graph.activate(
            graph.dense(graph.activate(graph.dense(graph.leaf(self), e.self1), 'softsign'), e.self2),
            'softsign',
        );
        const rows = Array.from({ length: maxEntities }, (_, i) => {
            if (!mask[i]) {
                return null;
            }
            const row = entities.subarray(i * entityDim, (i + 1) * entityDim);
            if (!row.every(Number.isFinite)) {
                throw new Error('Non-finite visible entity');
            }
            const input = graph.leaf(row);
            return graph.activate(
                graph.dense(graph.activate(graph.dense(input, e.entity1), 'softsign'), e.entity2),
                'softsign',
            );
        });
        const pooled = graph.attention(graph.dense(selfEmbed, e.attention), rows);
        const fusion = graph.activate(
            graph.dense(graph.activate(graph.dense(graph.concat(selfEmbed, pooled), e.fusion1), 'softsign'), e.fusion2),
            'softsign',
        );
        const z = graph.activate(graph.add(graph.dense(fusion, g.zInput), graph.dense(hidden, g.zHidden)), 'sigmoid');
        const r = graph.activate(graph.add(graph.dense(fusion, g.rInput), graph.dense(hidden, g.rHidden)), 'sigmoid');
        const proposal = graph.activate(
            graph.add(graph.dense(fusion, g.nInput), graph.dense(graph.multiply(r, hidden), g.nHidden)),
            'tanh',
        );
        const next = graph.mix(hidden, proposal, z);
        const value = graph.dense(graph.activate(graph.dense(next, this.critic[0]), 'softsign'), this.critic[1]);
        return { graph, rows, next, critic: value, nextHidden: next.data, value: value.data[0] };
    }

    forward(observation, hidden = this.initialHidden()) {
        if (hidden.length !== this.hiddenSize || !hidden.every(Number.isFinite)) {
            throw new Error('Invalid recurrent policy state');
        }
        const graph = new PolicyGraph(this.weights);
        return this.#encode(observation, graph.leaf(hidden), graph);
    }

    #factorize(ctx, candidates, choose) {
        if (!candidates.length) {
            throw new Error('Policy requires legal candidate rows');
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

    // Backpropagates through all recurrent states in this sequence. A supplied
    // initial state is detached, making explicit truncated-BPTT boundaries.
    gradientSequence(steps, initialHidden = this.initialHidden()) {
        if (!steps.length || initialHidden.length !== this.hiddenSize || !initialHidden.every(Number.isFinite)) {
            throw new Error('Invalid recurrent training sequence');
        }
        const gradient = new Float64Array(this.parameterCount),
            graph = new PolicyGraph(this.weights, gradient),
            trace = [];
        let hidden = graph.leaf(initialHidden);
        const initial = hidden;
        for (const step of steps) {
            const ctx = this.#encode(step.observation, hidden, graph);
            const choice = this.evaluate(ctx, step.candidates, step.factors);
            const log = step.logProbGradient ?? 0,
                entropy = step.entropyGradient ?? 0,
                value = step.valueGradient ?? 0;
            if (![log, entropy, value].every(Number.isFinite)) {
                throw new Error('Non-finite recurrent loss gradient');
            }
            for (const term of choice.terms) {
                term.grad[0] += log;
                term.grad[1] += entropy;
            }
            ctx.critic.grad[0] += value;
            hidden = ctx.next;
            trace.push({ logProb: choice.logProb, entropy: choice.entropy, value: ctx.value });
        }
        graph.backward();
        if (!gradient.every(Number.isFinite)) {
            throw new Error('Non-finite recurrent gradient');
        }
        return { gradient, trace, nextHidden: hidden.data, initialHiddenGradient: initial.grad };
    }
}
