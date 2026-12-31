// Evaluation-only prefix retention vs exact full-tuple retention. Uses a
// natural encounter from the real game, not synthetic action training examples.
import assert from 'node:assert/strict';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';
import { createSessionHost } from '../src/session/inputs.js';
import { ContentPolicyController as Controller } from '../src/sim/policy/content-controller.js';
import { ContentPolicy } from '../src/sim/policy/content-policy.js';
import { collectNaturalCheckpoints } from './evaluate-policy-skills.mjs';
import { INTENT } from '../src/sim/policy/world-space.js';

const codec = createValueCodec();
const { captures } = collectNaturalCheckpoints({ seeds: ['combat-options'], skills: ['encounter'], captureTicks: 96 });
const { id, seat, seats, checkpoint, matchId } = captures[0];
const base = { ...Controller.createModel({ seed: 78 }), combatOptions: true };
const actor = new Controller({ ...base, goalPrefixOptions: true }, { seed: 33 });
const old = new Controller(base, { seed: 33 });
assert.throws(() => new Controller({ ...base, combatOptions: false, goalPrefixOptions: true }), /Invalid/);
const live = seats.map(() => actor.initial());
const copy = seats.map(() => actor.initial());
function host(memories) {
    return createSessionHost({
        matchId,
        seats,
        decide(tick, i, read, state) {
            const result = actor.decide(tick, read(), state, memories[i]);
            memories[i] = result.memory;
            return result.command;
        },
    });
}
const game = host(live),
    replay = host(copy);
try {
    game.load(checkpoint);
    const view = game.snapshot(id).snapshot;
    const first = actor.trace(game.tick, view, view.state, actor.initial());
    const baseline = old.trace(game.tick, view, view.state, old.initial());
    assert.deepEqual(first.memory, baseline.memory);
    assert.deepEqual(first.command, baseline.command);
    assert.equal(first.memory.lastFactors[0], INTENT.combat);
    assert.equal(first.memory.duration, 36);
    const target = first.memory.lastFactors[1];
    const gone = structuredClone(view);
    gone.content.world.hunt.monsters.find((m) => 'monster:' + m.id === target).hp = 0;
    const absent = actor.trace(game.tick + 1, gone, gone.state, first.memory);
    assert.ok(absent.selection && !absent.goalReactive);
    assert.notEqual(absent.memory.lastFactors[1], target);
    game.step();
    const stored = codec.decode(codec.encode({ world: game.save(), memories: live }));
    replay.load(stored.world);
    copy.splice(0, copy.length, ...stored.memories);
    const controls = new Set();
    let reactive = 0;
    for (let j = 0; j < 36; j++) {
        const v = game.snapshot(id).snapshot,
            memory = live[seat];
        const trace = actor.trace(game.tick, v, v.state, memory);
        if (trace.goalReactive) {
            assert.equal(trace.memory.remaining, memory.remaining - 1);
            assert.equal(trace.memory.duration, memory.duration);
            for (const f of [0, 1, 4]) {
                assert.equal(trace.memory.lastFactors[f], memory.lastFactors[f]);
            }
            assert.ok(
                trace.rows.some((row) => ContentPolicy.factors(row).every((x, i) => x === trace.memory.lastFactors[i])),
            );
            assert.ok(!trace.selection);
            controls.add(
                JSON.stringify([trace.memory.lastFactors[2], trace.memory.lastFactors[3], trace.memory.lastFactors[5]]),
            );
            reactive++;
        }
        game.step();
        replay.step();
        assert.deepEqual(codec.encode(game.save()), codec.encode(replay.save()));
        assert.deepEqual(live, copy);
    }
    assert.ok(reactive > 0 && controls.size > 1);
    console.log({ reactive, distinctLowerControls: controls.size, exactReplayTicks: 36 });
} finally {
    game.close();
    replay.close();
}
