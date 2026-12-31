/** Fit only the existing intent and target-query neural heads from real
 * outcome-linked labels. The frozen encoder and lower action heads are never
 * updated. This is a bounded research candidate, not a deployment policy. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { ContentPolicy } from '../src/sim/policy/content-policy.js';
import { PolicyGraph } from '../src/sim/policy/recurrent.js';

const hash = (v) => createHash('sha256').update(v).digest('hex');
const parse = (bytes) => bytes.toString('utf8').trim().split('\n').map(JSON.parse);
const sortedKeys = (values) =>
    [...new Set(values)].sort((a, b) => (a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1));
const tupleRow = ([intent, targetKey, direction, abilityKey, d, variant]) => ({
    intent,
    targetKey,
    direction,
    abilityKey,
    durationTicks: [1, 4, 8][d],
    variant,
});

class GoalBC {
    constructor(manifest) {
        assert.ok(
            !manifest.global && !manifest.local && !manifest.quantized,
            'Probe requires actual structured-only FP32 checkpoint',
        );
        this.manifest = manifest;
        this.policy = ContentPolicy.from(manifest.policy);
        this.weightMask = new Set();
        for (const name of ['intent', 'targetQuery']) {
            const layer = this.policy.layout.get(name);
            for (let i = layer.offset; i < layer.end; i++) {
                this.weightMask.add(i);
            }
        }
        this.initialWeights = this.policy.weights.slice();
    }

    read(projectionPath, goalsPath, certPath, modelHash) {
        const projectionBytes = readFileSync(projectionPath);
        const rows = parse(gunzipSync(projectionBytes));
        const goals = JSON.parse(readFileSync(goalsPath));
        const cert = JSON.parse(readFileSync(certPath, 'utf8').replace(/^\uFEFF/, ''));
        const header = rows.shift(),
            footer = rows.pop();
        assert.equal(goals.schema, 'bearo-outcome-goals-v1');
        assert.equal(goals.projectionSha256, hash(projectionBytes));
        assert.equal(goals.modelSha256, modelHash);
        assert.equal(header.modelSha256, modelHash);
        assert.equal(cert.rawSha256, goals.rawSha256);
        assert.equal(footer.rawSha256, goals.rawSha256);
        assert.equal(cert.verifierCommit, goals.verifierCommit);
        assert.equal(cert.matchId, goals.matchId);
        assert.equal(cert.seed, goals.seed);
        assert.equal(cert.exactPreStates, rows.length);
        assert.equal(cert.exactAllInputs, rows.length);
        const labels = new Map(goals.labels.map((x) => [x.tick, x]));
        assert.equal(labels.size, goals.labels.length);
        const samples = [];
        let hidden = this.policy.initialHidden();
        for (const row of rows) {
            const obs = row.observation;
            const ctx = this.policy.forward(
                {
                    self: Float32Array.from(obs.self),
                    tokens: Float32Array.from(obs.tokens),
                    mask: Uint8Array.from(obs.mask),
                    keys: obs.keys,
                    links: Int32Array.from(obs.links),
                },
                hidden,
            );
            hidden = ctx.nextHidden;
            if (!labels.has(row.tick)) {
                continue;
            }
            const label = labels.get(row.tick),
                [intent, target] = label.factors;
            assert.deepEqual(label.labelMask, [true, label.labelMask[1], false, false, false, false]);
            assert.ok(label.tuples.every((t) => t.length === 6));
            const candidates = label.tuples.map(tupleRow);
            assert.deepEqual(candidates.map(ContentPolicy.factors), label.tuples);
            const actual = this.policy.evaluate(ctx, candidates, label.factors);
            const intentSupport = [...new Set(label.tuples.map((t) => t[0]))].sort((a, b) => a - b);
            const targetKeys = sortedKeys(label.tuples.filter((t) => t[0] === intent).map((t) => t[1]));
            const none = this.policy.pointer.get(1).none;
            const descriptors = targetKeys.map((key) =>
                key === null ? this.policy.weights.slice(none.offset, none.end) : ctx.rows.get(key).data.slice(),
            );
            const prefix = this.policy.prefix.get(0);
            const entry = {
                ...label,
                hidden: hidden.slice(),
                intentSupport,
                targetKeys,
                descriptors,
                intentEmbedding: this.policy.weights.slice(
                    prefix.offset + intent * prefix.width,
                    prefix.offset + (intent + 1) * prefix.width,
                ),
                targetIndex: targetKeys.indexOf(target),
            };
            assert.ok(entry.targetIndex >= 0);
            // Same graph operators and legal sets as live controller. Explicit
            // per-sample logits parity with the existing full factorization.
            const scored = this.score(entry, null);
            assert.deepEqual(scored.intentIds, actual.scores[0].keys);
            assert.deepEqual(targetKeys, actual.scores[1].keys);
            for (const [a, b] of [
                [scored.intentLogits, actual.scores[0].logits],
                [scored.targetLogits, actual.scores[1].logits],
            ]) {
                assert.equal(a.length, b.length);
                assert.ok(
                    a.every((v, i) => Math.abs(v - b[i]) < 1e-7),
                    'Goal-head logit parity',
                );
            }
            samples.push(entry);
        }
        assert.equal(samples.length, labels.size);
        return {
            matchId: goals.matchId,
            seed: goals.seed,
            rawSha256: goals.rawSha256,
            samples,
            verifierCommit: goals.verifierCommit,
            product: header.demonstration.product,
        };
    }

    score(sample, gradient, intentWeight = 0, targetWeight = 0) {
        const graph = new PolicyGraph(this.policy.weights, gradient);
        const hidden = graph.leaf(sample.hidden);
        const intent = graph.dense(hidden, this.policy.layout.get('intent'));
        const term = graph.categorical(intent, sample.intentSupport, sample.factors[0]);
        const prefix = graph.add(hidden, graph.leaf(sample.intentEmbedding));
        const query = graph.dense(prefix, this.policy.layout.get('targetQuery'));
        const targets = sample.descriptors.map((x) => graph.leaf(x)),
            ids = targets.map((_, i) => i);
        const target = graph.pointer(
            graph.leaf(new Float32Array(ids.length)),
            query,
            targets,
            ids.map((i) => [i, i]),
        );
        const other = graph.categorical(target, ids, sample.targetIndex);
        if (gradient) {
            term.node.grad[0] = -intentWeight;
            other.node.grad[0] = -targetWeight;
            graph.backward();
        }
        return {
            intentIds: sample.intentSupport,
            intentLogits: Float32Array.from(sample.intentSupport, (i) => intent.data[i]),
            targetLogits: target.data,
            intentNll: -term.logProb,
            targetNll: -other.logProb,
        };
    }

    evaluate(samples) {
        const totals = {
            intent: { n: 0, correct: 0, nll: 0 },
            targetConditional: { n: 0, correct: 0, nll: 0 },
            joint: { n: 0, correct: 0 },
        };
        const categories = {};
        const argmax = (a) => a.reduce((best, v, i) => (v > a[best] ? i : best), 0);
        for (const s of samples) {
            const q = this.score(s, null);
            const i = q.intentIds[argmax(q.intentLogits)] === s.factors[0],
                t = argmax(q.targetLogits) === s.targetIndex;
            const category = (categories[s.factors[0]] ??= { n: 0, correct: 0 });
            category.n++;
            category.correct += Number(i);
            totals.intent.n++;
            totals.intent.correct += Number(i);
            totals.intent.nll += q.intentNll;
            if (s.labelMask[1] && s.targetKeys.length > 1) {
                totals.targetConditional.n++;
                totals.targetConditional.correct += Number(t);
                totals.targetConditional.nll += q.targetNll;
                totals.joint.n++;
                totals.joint.correct += Number(i && t);
            }
        }
        return { totals, categories };
    }

    fit(samples, epochs = 35) {
        const byIntent = new Map(),
            byTarget = new Map();
        for (const s of samples) {
            const key = s.factors[0];
            byIntent.set(key, (byIntent.get(key) ?? 0) + 1);
            if (s.labelMask[1] && s.targetKeys.length > 1) {
                byTarget.set(key, (byTarget.get(key) ?? 0) + 1);
            }
        }
        const first = new Float64Array(this.policy.parameterCount),
            second = new Float64Array(first.length);
        for (let epoch = 1; epoch <= epochs; epoch++) {
            const gradient = new Float64Array(first.length);
            for (const s of samples) {
                const key = s.factors[0];
                this.score(
                    s,
                    gradient,
                    1 / (byIntent.size * byIntent.get(key)),
                    byTarget.has(key) && s.labelMask[1] && s.targetKeys.length > 1
                        ? 1 / (byTarget.size * byTarget.get(key))
                        : 0,
                );
            }
            for (let i = 0; i < gradient.length; i++) {
                if (!this.weightMask.has(i)) {
                    assert.equal(gradient[i], 0, 'Unexpected non-head gradient');
                    continue;
                }
                assert.ok(Number.isFinite(gradient[i]));
                first[i] = 0.9 * first[i] + 0.1 * gradient[i];
                second[i] = 0.999 * second[i] + 0.001 * gradient[i] * gradient[i];
                this.policy.weights[i] -=
                    (0.001 * (first[i] / (1 - 0.9 ** epoch))) / (Math.sqrt(second[i] / (1 - 0.999 ** epoch)) + 1e-8);
            }
        }
        let changed = 0;
        for (let i = 0; i < this.policy.weights.length; i++) {
            if (this.policy.weights[i] !== this.initialWeights[i]) {
                assert.ok(this.weightMask.has(i));
                changed++;
            }
        }
        assert.ok(changed > 0);
        return changed;
    }
}

const [, , modelPath, outputPrefix, ...episodePaths] = process.argv;
if (!modelPath || !outputPrefix || episodePaths.length !== 9) {
    throw new Error('Usage: model outputPrefix [projection goals cert]x3 (first two train, third held out)');
}
const modelBytes = readFileSync(modelPath),
    modelHash = hash(modelBytes),
    manifest = JSON.parse(modelBytes);
const job = new GoalBC(manifest);
const games = [];
for (let i = 0; i < episodePaths.length; i += 3) {
    games.push(job.read(...episodePaths.slice(i, i + 3), modelHash));
}
for (const key of ['seed', 'rawSha256', 'matchId']) {
    assert.equal(new Set(games.map((g) => g[key])).size, games.length);
}
assert.equal(new Set(games.map((g) => g.verifierCommit)).size, 1);
assert.equal(
    new Set(
        games.map((g) => JSON.stringify(Object.fromEntries(Object.entries(g.product).filter(([k]) => k !== 'build')))),
    ).size,
    1,
);
const train = games.slice(0, 2).flatMap((g) => g.samples),
    validation = games[2].samples;
const beforeTrain = job.evaluate(train),
    beforeValidation = job.evaluate(validation);
const changed = job.fit(train);
const report = {
    schema: 'bearo-goal-prefix-bc-v1',
    modelSha256: modelHash,
    train: games.slice(0, 2).map((g) => ({ matchId: g.matchId, seed: g.seed, n: g.samples.length })),
    validation: { matchId: games[2].matchId, seed: games[2].seed, n: validation.length },
    epochs: 35,
    changed,
    beforeTrain,
    beforeValidation,
    afterTrain: job.evaluate(train),
    afterValidation: job.evaluate(validation),
    promotionEligible: false,
};
const candidate = { ...manifest, policy: job.policy.export() };
writeFileSync(outputPrefix + '.candidate.json', JSON.stringify(candidate), { flag: 'wx' });
report.candidateSha256 = hash(readFileSync(outputPrefix + '.candidate.json'));
writeFileSync(outputPrefix + '.report.json', JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify(report, null, 2));
