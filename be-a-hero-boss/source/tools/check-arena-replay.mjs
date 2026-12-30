/** Audit the frozen actor separately from the offline search. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { StrategyController } from './strategy-controller.mjs';
import { Options } from './strategy-options.mjs';
import { ArenaPolicy } from './arena-policy.mjs';

const [base, path, ...files] = process.argv.slice(2);
const bytes = readFileSync(base);
const manifest = JSON.parse(readFileSync(path));
const { arena, ...rest } = manifest;
assert.deepEqual(rest, JSON.parse(bytes), 'Frozen model changed');
const policy = new ArenaPolicy(arena);
const argmax = (values) => values.indexOf(Math.max(...values));
assert.ok(files.length > 0);
const reference = [];
let count = 0;
for (const file of files) {
    const batch = JSON.parse(readFileSync(file));
    assert.equal(batch.sha256, createHash('sha256').update(bytes).digest('hex'));
    reference.push({ name: file.split(/[\\/]/).at(-1), samples: batch.samples, same: 0, prefix: 0 });
    for (const sample of batch.samples) {
        const { control, scores } = policy.forward(sample);
        assert.equal(argmax(control), sample.control, 'JS control mismatch at ' + count);
        if (sample.pointer !== -1) {
            assert.equal(argmax(scores), sample.pointer, 'JS pointer mismatch at ' + count);
        }
        count++;
    }
}
console.log('Training choices verified in JS:', count);
const matchId = process.env.ARENA_AUDIT_MATCH ?? 'goal-ice';
const seed = hashBytes(new TextEncoder().encode(matchId));
const codec = createValueCodec();
class Run {
    decisions = [];
    actor = new StrategyController(manifest, { seed });
    memory = this.actor.initial();
    game = createSessionHost({
        matchId,
        seats: [...'abcd'].map((id) => ({ id, source: 'ai' })),
        decide: (t, i, read, state) => {
            if (i !== 0) {
                return defaultDecisions(t, i, read, state);
            }
            const view = read();
            const result = this.actor.decide(t, view, state, this.memory);
            if (result.memory.option?.phase === 'castle') {
                const space = Options.read(view, state);
                const features = ArenaPolicy.features(view, space, this.memory.option);
                const row = Options.match(space, result.memory.option);
                this.decisions.push(ArenaPolicy.label(features, row, this.memory.option));
            }
            this.memory = result.memory;
            return result.command;
        },
    });
    save() {
        return codec.encode({ world: this.game.save(), memory: this.memory, identity: this.actor.identity });
    }
    restore(payload) {
        const saved = codec.decode(payload);
        assert.equal(saved.identity, this.actor.identity);
        assert.ok(this.actor.validate(saved.memory, saved.world.match.tick));
        this.game.load(saved.world);
        this.memory = saved.memory;
    }
}
const original = new Run(),
    replica = new Run();
try {
    while (
        !original.game.ended &&
        original.game.tick < 2400 &&
        !(original.memory.option?.phase === 'castle' && original.memory.option.held >= 3)
    ) {
        original.game.step();
    }
    const start = original.game.tick;
    assert.equal(original.memory.option.phase, 'castle');
    const payload = original.save();
    const invalid = codec.decode(payload);
    invalid.memory.option.held = -1;
    assert.throws(() => replica.restore(codec.encode(invalid)));
    replica.restore(payload);
    let changes = 0;
    for (let i = 0; i < 120; i++) {
        original.game.step();
        replica.game.step();
        changes += Number(original.memory.option.held === 1);
        assert.deepEqual(original.save(), replica.save(), 'Different replay at ' + original.game.tick);
    }
    assert.ok(changes > 0);
    console.log({ start, end: original.game.tick, changes });
    while (!original.game.ended && original.game.tick < 5200) {
        original.game.step();
    }
    // Compare only after the game. Labels and stored observations are not
    // available to the controller when a decision is made.
    for (const [i, decision] of original.decisions.entries()) {
        for (const ref of reference) {
            if (JSON.stringify(decision) === JSON.stringify(ref.samples[i])) {
                ref.same++;
                if (ref.prefix === i) {
                    ref.prefix++;
                }
            }
        }
    }
    console.log(
        JSON.stringify({
            matchId,
            tick: original.game.tick,
            winner: original.game.summary(false).winner,
            decisions: original.decisions.length,
            reference: reference.map(({ name, samples, same, prefix }) => ({
                name,
                total: samples.length,
                same,
                prefix,
            })),
        }),
    );
} finally {
    original.game.close();
    replica.game.close();
}
