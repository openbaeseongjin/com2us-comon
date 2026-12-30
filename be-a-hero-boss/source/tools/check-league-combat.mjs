import assert from 'node:assert/strict';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';
import { createSessionHost } from '../src/session/inputs.js';
import { ContentPolicyController as Controller } from '../src/sim/policy/content-controller.js';
import { ContentPolicy } from '../src/sim/policy/content-policy.js';
import { ContentSpace } from '../src/sim/policy/content-space.js';
import { INTENT } from '../src/sim/policy/world-space.js';
import { collectNaturalCheckpoints } from './evaluate-policy-skills.mjs';

const codec = createValueCodec();
const { captures } = collectNaturalCheckpoints({ seeds: ['combat-options'], skills: ['encounter'], captureTicks: 96 });
const { id, seat, seats, checkpoint, matchId } = captures[0];
const base = Controller.createModel({ seed: 78 });
const legacy = new Controller(base, { seed: 33 });
const actor = new Controller({ ...base, combatOptions: true }, { seed: 33 });
// The training runner supplies its own memory through the public decide
// callback. Keep it alongside the world for an independent mid-option replay.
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
const game = host(live);
const replay = host(copy);
try {
    // Transfer all four seats from a natural encounter into fresh policy memory.
    game.load(checkpoint);
    const view = game.snapshot(id).snapshot;
    const trace = actor.trace(game.tick, view, view.state, actor.initial());
    const old = legacy.trace(game.tick, view, view.state, legacy.initial());
    const support = (rows) => {
        const options = new Map();
        for (const row of rows) {
            const f = ContentPolicy.factors(row);
            const [intent, target, direction, button, duration] = f;
            if (intent !== INTENT.combat) {
                continue;
            }
            const key = JSON.stringify([target, direction, button]);
            if (!options.has(key)) {
                options.set(key, []);
            }
            options.get(key).push(duration);
        }
        return options;
    };
    const before = support(old.rows),
        after = support(trace.rows);
    assert.deepEqual(new Set(after.keys()), new Set(before.keys()));
    for (const [key, spans] of after) {
        assert.deepEqual(spans, [0, 1, 2]);
        assert.deepEqual(before.get(key), JSON.parse(key)[2] === 'ability:move' ? [0, 1, 2] : [0]);
    }
    // Test the actual sampled attack, without injecting an action or priority.
    const { memory } = trace;
    assert.equal(memory.duration, 36);
    assert.equal(memory.remaining, 35);
    assert.ok(trace.command.value.heavyPressed);
    assert.ok(!legacy.validate(memory));
    assert.ok(!actor.validate({ ...memory, phase: 'village' }));
    assert.ok(!actor.validate({ ...memory, remaining: 36 }));
    assert.deepEqual(trace.selection.scores[4].keys, [0, 1, 2]);
    const target = memory.lastFactors[1];
    const absent = structuredClone(view);
    const monster = absent.content.world.hunt.monsters.find((m) => 'monster:' + m.id === target);
    assert.ok(monster);
    monster.hp = 0;
    const replanned = actor.trace(game.tick + 1, absent, absent.state, memory);
    assert.ok(replanned.selection);
    assert.notEqual(replanned.memory.lastFactors[1], target);
    const last = game.tick + memory.duration;
    game.step();
    assert.deepEqual(live[seat], memory);
    const saved = codec.decode(codec.encode({ world: game.save(), memories: live }));
    replay.load(saved.world);
    copy.splice(0, copy.length, ...saved.memories);
    const headings = new Set();
    let repeated = 0;
    while (game.tick <= last) {
        const now = game.snapshot(id).snapshot;
        const stored = live[seat];
        const result = actor.trace(game.tick, now, now.state, stored);
        if (!result.selection && result.memory.lastFactors[1] === target) {
            assert.equal(result.memory.remaining, stored.remaining - 1);
            assert.deepEqual(result.memory.lastFactors, memory.lastFactors);
            assert.ok(result.command.value.heavyPressed);
            assert.equal(
                result.observation.self[ContentSpace.selfFeatureIds.indexOf('macroRemaining')],
                Math.fround(stored.remaining / 36),
            );
            headings.add(result.command.value.heading);
            repeated++;
        }
        if (game.tick === last) {
            assert.equal(stored.remaining, 0);
            assert.ok(result.selection);
        }
        game.step();
        replay.step();
        assert.deepEqual(codec.encode(game.save()), codec.encode(replay.save()));
        assert.deepEqual(live, copy);
    }
    assert.equal(repeated, 35);
    assert.ok(headings.size > 1);
    console.log({ legalCombinations: after.size, repeated, headings: headings.size, replayTicks: memory.duration });
} finally {
    game.close();
    replay.close();
}
