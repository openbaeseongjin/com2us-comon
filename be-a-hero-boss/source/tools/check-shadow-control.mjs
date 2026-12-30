import assert from 'node:assert/strict';
import { createBattle, stepBattle } from '../src/sim/core.js';
import { STEP_MS } from '../src/sim/frame.js';
import { createPhysics } from '../src/sim/physics.js';
import { createShadow } from '../src/sim/shadow-combat.js';
import { shadowInput } from '../src/sim/shadows.js';
import { createSessionHost } from '../src/session/inputs.js';

// Walk perpendicular to each attack. Check the body in the shared physics
// world, not just the requested motor speed (recovery used to discard it).
function trial(action, pressAt, cancel = false) {
    const battle = createBattle(),
        physics = createPhysics();
    Object.assign(battle.boss, { state: 'recovery', timerMs: 20000, durationMs: 20000 });
    const s = createShadow(battle, 'guest', 1, 0);
    Object.assign(s, { spawning: false, x: 435, y: 406 });
    battle.shadows.push(s);
    let move, next, roll;
    try {
        for (let ms = 0; ms <= 2100; ms += STEP_MS) {
            const value = { moveY: 1, heading: Math.PI / 2 };
            if (!ms) {
                value[action] = true;
            }
            if (s.state === 'recovery' && s.timerMs === pressAt) {
                value[cancel ? 'dodge' : 'attackPressed'] = true;
            }
            shadowInput(s, value, ms / STEP_MS);
            const last = s.y;
            stepBattle(battle, {}, STEP_MS, physics);
            if (s.y > last + 1 && move === undefined) {
                move = ms;
            }
            if (s.dodgeMs) {
                roll ??= ms;
            }
            if (ms && s.state === 'windup' && s.timerMs === s.durationMs) {
                next = ms;
                assert.equal(s.pattern, 'cleave');
                assert.equal(s.buffered, null);
                break;
            }
        }
        return { move, next, roll };
    } finally {
        physics.free();
    }
}
for (const [action, movement, repeat, rollAt] of [
    ['attackPressed', 650, 950, 400],
    ['heavyPressed', 1150, 1600, 650],
    ['parryPressed', 1050, 1450, 600],
]) {
    const result = trial(action, 150);
    assert.equal(result.move, movement);
    assert.equal(result.next, repeat);
    assert.equal(trial(action, 300).next, undefined, 'early press must expire');
    assert.equal(trial(action, rollAt, true).roll, movement, 'dodge cancels only released recovery');
    console.log(action, 'movement / queued strike (ms)', result.move, result.next);
}

// Exercise the spawn edge, same-tick last press, rollback, ownership handoff,
// cooldown and expiration in a four-seat match.
const ids = ['a', 'b', 'c', 'd'];
const game = createSessionHost({ matchId: 'shadow-control', seats: ids.map((id) => ({ id, source: 'local' })) });
function command(value) {
    assert.ok(game.send('local', 'b', { type: 'shadow', intent: 'control', challengeId: 1, value }));
}
const actor = () => game.snapshot('b').snapshot.arena.shadows[0];
try {
    assert.ok(game.send('local', 'a', { type: 'challenge' }));
    game.step();
    game.control('a', { type: 'arrange', boss: { state: 'recovery', timerMs: 60000, durationMs: 60000 } });
    assert.ok(game.send('local', 'b', { type: 'shadow', intent: 'join', challengeId: 1 }));
    game.step();
    const spawn = actor().spawnUntil;
    while (game.tick < spawn - 5) {
        game.step();
    }
    const before = game.save();
    command({ attackPressed: true, moveY: 1 });
    const y = actor().y;
    for (let i = 0; i < 5; i++) {
        game.step();
    }
    assert.equal(actor().state, 'idle', 'an old press must not fire on arrival');
    assert.ok(actor().y > y + 9, 'held movement begins on the first live frame');
    game.load(before);
    game.step();
    game.step();
    command({ heavyPressed: true });
    command({ attackPressed: true });
    command({ aimBoss: true });
    game.step();
    game.step();
    assert.ok(actor().spawning);
    game.step();
    assert.equal(actor().pattern, 'cleave');
    assert.equal(actor().state, 'windup');
    for (let i = 0; i < 30 && !(actor().state === 'recovery' && actor().timerMs === 150); i++) {
        game.step();
    }
    command({ heavyPressed: true });
    game.step();
    assert.equal(actor().buffered.key, 'heavyPressed');
    const queued = game.save();
    game.step();
    game.step();
    assert.equal(actor().pattern, 'smash');
    const out = actor();
    game.load(queued);
    game.step();
    game.step();
    assert.deepEqual(actor(), out, 'restore command during recovery');
    game.load(queued);
    assert.ok(game.transfer('b', 'remote'));
    game.step();
    game.step();
    assert.equal(actor().state, 'idle', 'old controller cannot launch a queued strike');
} finally {
    game.close();
}
