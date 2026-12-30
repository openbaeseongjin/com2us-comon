import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FastMemory } from './fast-memory.mjs';
import { StrategyController } from './strategy-controller.mjs';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';

const read = (p) => JSON.parse(readFileSync(p));
const [path, prior, ...trials] = process.argv.slice(2);
const { plastic, ...model } = read(path);
assert.deepEqual(model, read(prior), 'Long-term parameters changed');
const actor = new StrategyController({ ...model, plastic });
const codec = createValueCodec();
const zero = actor.initial();
const fresh = actor.initial();
const memory = new FastMemory(plastic);
const x = Array(158).fill(0);
const [pattern, dates] = Object.entries(plastic.timing)[0];
for (const [i, k] of [46, 78, 47, 79].entries()) {
    x[k] = Number(pattern.split('/')[i]) / 1000;
}
x[76] = dates[0];
const update = (m, type, extra = {}) =>
    memory.update(m, { events: [{ id: 2, type, pattern: 'cue', ...extra }] }, { x }, undefined);
const warning = update(zero.plastic, 'warning');
assert.equal(warning.pending.delta, 0);
assert.equal(update(warning, 'release').magnitude, 0);
x[76] *= 0.8;
const cue = update(zero.plastic, 'warning');
assert.equal(cue.count, 0);
assert.equal(update(cue, 'release', { shadowId: 'b' }).count, 0);
assert.equal(update(cue, 'release', { pattern: 'other' }).count, 0);
assert.equal(update(zero.plastic, 'release').count, 0);
const after = update(cue, 'release');
assert.ok(after.mean < 0 && after.magnitude > 0 && after.count === 1);
const loaded = codec.decode(codec.encode(after));
assert.equal(FastMemory.valid(loaded, 0), false);
assert.equal(FastMemory.valid(loaded, 1), true);
assert.deepEqual(update(loaded, 'hit', { damage: 21 }), update(after, 'hit', { damage: 21 }));
loaded.association[0] = Infinity;
assert.equal(FastMemory.valid(loaded), false);
assert.deepEqual(zero, fresh, 'Shared mutable fast state');
assert.ok(actor.validate(fresh, 0));
assert.equal(actor.validate({ ...zero, plastic: undefined }, 0), false);
for (const f of trials) {
    const [oldRun, newRun] = f.split('|').map(read);
    assert.equal(oldRun.races.length, newRun.races.length);
    for (const [i, r] of oldRun.races.entries()) {
        const next = newRun.races[i];
        for (const key of ['seed', 'seat', 'initialHash', 'events', 'trace', 'metrics']) {
            assert.deepEqual(next[key], r[key], 'Base regression: ' + r.seed + ' ' + key);
        }
    }
}
console.log('Frozen parameters, cue matching, reset, invalid memory, replay and original races passed');
