import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { FastMemory } from './fast-memory.mjs';
import { PolicyRandom } from '../src/sim/policy/network.js';
const [mode, base, output, ...inputs] = process.argv.slice(2);
const read = (p) => JSON.parse(readFileSync(p));
const write = (p, v) => writeFileSync(p, JSON.stringify(v) + '\n');
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
function packageReadout() {
    const model = read(base);
    if (mode === 'extract') {
        const { plastic, ...frozen } = model;
        new FastMemory(plastic);
        write(output, { frozenHash: hash(frozen), plastic });
    } else {
        const { frozenHash, plastic } = read(inputs[0]);
        if (hash(model) !== frozenHash || model.plastic) {
            throw new Error('Wrong frozen policy');
        }
        new FastMemory(plastic);
        write(output, { ...model, plastic });
    }
}
function initial() {
    const timing = {};
    const sha = createHash('sha256').update(readFileSync(base)).digest('hex');
    if (read(base).arena?.schema !== 'challenger-1' || !inputs.length) {
        throw new Error('Expected frozen arena and reference samples');
    }
    for (const file of inputs) {
        const data = read(file);
        if (data.schema !== 'challenger-1') {
            throw new Error('Unknown training data');
        }
        for (const { x } of data.samples) {
            if (!x[93]) {
                continue;
            }
            const key = FastMemory.key(x);
            const values = (timing[key] ??= []);
            if (!values.includes(x[76])) {
                values.push(x[76]);
            }
        }
    }
    const plastic = { schema: FastMemory.schema, projection: Array(FastMemory.size).fill(0), timing };
    new FastMemory(plastic);
    write(output, { ...read(base), plastic });
    console.log({ sha, keys: Object.keys(timing).length });
}
function skills() {
    const model = read(base);
    model.plastic.skills = inputs.map((file) => {
        const { schema, samples } = read(file);
        if (schema !== 'challenger-1' || !samples.length || samples[0].control === 66) {
            throw new Error('Invalid winning skill sample');
        }
        // Empirical log odds relative to uniform motor choices, with one
        // pseudo-count per feature. Expand repeats only inside each episode.
        const frequency = Array(FastMemory.width).fill(1);
        let control, pointer;
        for (const r of samples) {
            if (r.control !== 66) {
                control = r.control;
                pointer = r.pointer;
            }
            if (control >= 63) {
                continue;
            }
            frequency[control % 7]++;
            frequency[7 + Math.floor(control / 7)]++;
            if (pointer === 0) {
                frequency[17]++;
            }
        }
        const prior = frequency.map((n, i) =>
            i === 16 ? 0 : Math.log((n * (i < 7 ? 7 : i < 16 ? 9 : 2)) / (samples.length + 1)),
        );
        return { context: samples[0].x.slice(35, 45), prior };
    });
    model.plastic.params = [0, 0, 1];
    write(output, model);
    const policies = [model.plastic.params];
    for (const strength of [6, 16, 32, 64]) {
        for (const feedback of [0, 35, 100]) {
            policies.push([strength, feedback, 0.04]);
        }
    }
    write(output + '.grid', { field: 'params', policies, base: hash(model) });
}
function population() {
    const { plastic } = read(base);
    const [count, noise, seed] = inputs.map(Number);
    if (!Number.isSafeInteger(count) || count < 1 || !(noise > 0) || !Number.isSafeInteger(seed)) {
        throw new Error('Invalid search configuration');
    }
    const rng = new PolicyRandom(seed);
    const normal = () => Math.sqrt(-2 * Math.log(rng.next())) * Math.cos(2 * Math.PI * rng.next());
    const policies = [plastic.projection];
    for (let i = 0; i < count; i++) {
        const perturbation = plastic.projection.map(() => normal() * noise);
        for (const sign of [1, -1]) {
            policies.push(plastic.projection.map((w, j) => Math.fround(w + sign * perturbation[j])));
        }
    }
    write(output, { policies, base: hash(read(base)) });
}
function select() {
    const model = read(base);
    const population = read(inputs.shift());
    const tasks = inputs.map(read);
    if (!tasks.length || population.base !== hash(model) || !tasks.every((x) => x.id === hash(population))) {
        throw new Error('Population mismatch');
    }
    if (
        tasks.some(
            (t) => t.metrics.length !== population.policies.length || !t.metrics.every((m) => Number.isFinite(m.score)),
        )
    ) {
        throw new Error('Partial or invalid fitness report');
    }
    const scores = population.policies
        .map((_, i) => {
            const deltas = tasks.map((t) => t.metrics[i].score - t.metrics[0].score);
            return { i, delta: deltas.reduce((a, b) => a + b, 0) / tasks.length, deltas };
        })
        .sort((a, b) => b.delta - a.delta);
    if (mode === 'specialize') {
        if (population.field !== 'params') {
            throw new Error('Expected readout gain candidates');
        }
        for (const skill of model.plastic.skills) {
            const tasksForSkill = tasks.filter((t) => t.context.slice(1).every((v, j) => skill.context[j] === v));
            if (!tasksForSkill.length) {
                throw new Error('Missing training data for a move descriptor');
            }
            const value = population.policies.map((_, i) =>
                tasksForSkill.reduce((sum, r) => sum + r.metrics[i].score, 0),
            );
            const index = value.indexOf(Math.max(...value));
            skill.params = population.policies[index];
            console.log(index, skill.params, value[index] - value[0]);
        }
        new FastMemory(model.plastic);
        write(output, model);
        return;
    }
    if (mode === 'bank') {
        // One expert per experience cluster. No scenario names, seats, or
        // fixture parameters are included in an exported model.
        const groups = new Map();
        for (const t of tasks) {
            const key = JSON.stringify(t.context);
            if (!key) {
                throw new Error('Missing observed context');
            }
            if (!groups.has(key)) {
                groups.set(key, []);
            }
            groups.get(key).push(t);
        }
        model.plastic.bank = Array.from(groups.values(), (rows) => {
            const values = population.policies.map(
                (_, i) => rows.reduce((s, t) => s + t.metrics[i].score, 0) / rows.length,
            );
            const index = values.indexOf(Math.max(...values));
            console.log(rows[0].matchId, index, values[index] - values[0]);
            return { context: rows[0].context, projection: population.policies[index] };
        });
        new FastMemory(model.plastic);
        write(output, model);
        return;
    }
    console.log(scores.slice(0, 4));
    model.plastic[population.field ?? 'projection'] = population.policies[scores[0].i];
    write(output, model);
}
if (mode === 'ablate-reward') {
    const model = read(base);
    for (const skill of model.plastic.skills) {
        skill.params[1] = 0;
    }
    write(output, model);
} else if (['extract', 'attach'].includes(mode)) {
    packageReadout();
} else if (mode === 'innovation') {
    const model = read(base);
    model.plastic.innovation = true;
    write(output, model);
} else if (mode === 'skills') {
    skills();
} else if (mode === 'init') {
    initial();
} else if (mode === 'population') {
    population();
} else if (mode === 'select' || mode === 'bank' || mode === 'specialize') {
    select();
} else {
    throw new Error('Expected init, population, skills, bank, select, specialize, innovation, extract or attach');
}
