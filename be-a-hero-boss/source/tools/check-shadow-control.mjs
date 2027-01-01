import { atCastleGate } from './fixtures/castle.mjs';
import assert from 'node:assert/strict';
import { createBattle, stepBattle } from '../src/sim/core.js';
import { STEP_MS } from '../src/sim/frame.js';
import { createPhysics } from '../src/sim/physics.js';
import { createShadow, shadowHeavyPattern } from '../src/sim/shadow-combat.js';
import { shadowInput } from '../src/sim/shadows.js';
import { createSessionHost } from '../src/session/inputs.js';

// Walk perpendicular to each attack. Check the body in the shared physics
// world, not just the requested motor speed (recovery used to discard it).
function trial(pattern, pressAt, cancel = false) {
    const battle = createBattle(),
        physics = createPhysics();
    Object.assign(battle.boss, { state: 'recovery', timerMs: 20000, durationMs: 20000 });
    const s = createShadow(battle, 'guest', 1, 0);
    Object.assign(s, { spawning: false, x: 435, y: 406 });
    // Aim along X to measure when the perpendicular Y input takes over.
    Object.assign(battle.hero, { x: s.x + (pattern === 'rush' ? 400 : 120), y: s.y + 45 });
    battle.shadows.push(s);
    let move, next, roll;
    try {
        for (let ms = 0; ms <= 3000; ms += STEP_MS) {
            const value = { moveY: 1, heading: Math.PI / 2 };
            if (!ms) {
                value[pattern === 'cleave' ? 'attackPressed' : 'heavyPressed'] = true;
            }
            if (ms === pressAt) {
                value[cancel ? 'dodge' : 'attackPressed'] = true;
            }
            shadowInput(s, value, ms / STEP_MS);
            const last = s.y;
            stepBattle(battle, {}, STEP_MS, physics);
            if (!ms) {
                assert.equal(s.pattern, pattern);
            }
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
for (const [pattern, movement, repeat] of [
    ['cleave', 1100, 1150],
    ['smash', 1500, 2150],
    ['rush', 1650, 2000],
]) {
    const window = pattern === 'cleave' ? 300 : 150;
    const result = trial(pattern, repeat - window);
    assert.equal(result.move, movement);
    assert.equal(result.next, repeat);
    assert.equal(trial(pattern, repeat - window - STEP_MS).next, undefined, 'early press must expire');
    assert.equal(trial(pattern, movement - 50, true).roll, movement, 'dodge cancels only released recovery');
    console.log(pattern, 'movement / queued strike (ms)', result.move, result.next);
}

// Drive the real contacts and replay the buffered finisher from mid-swing.
{
    const b = createBattle(),
        physics = createPhysics();
    b.boss.timerMs = 10000;
    const s = createShadow(b, 'guest', 1, 0);
    Object.assign(s, { spawning: false, x: b.hero.x, y: b.hero.y - 130 });
    b.shadows.push(s);
    let replica, restored;
    try {
        const damages = [];
        for (let t = 0; t <= 78; t++) {
            const input = { aimBoss: true, attackPressed: t === 0 || t === 17, heavyPressed: t === 40 };
            shadowInput(s, input, t);
            stepBattle(b, {}, STEP_MS, physics);
            damages.push(...b.events.filter((e) => e.type === 'hurt').map((e) => e.damage));
            if (t === 23) {
                assert.equal(s.chain, 2);
                assert.equal(s.second, 1);
                assert.equal(s.state, 'windup');
            }
            if (t === 40) {
                assert.equal(s.buffered.key, 'heavyPressed');
                replica = structuredClone(b);
                restored = createPhysics(physics.save());
            } else if (restored) {
                shadowInput(replica.shadows[0], input, t);
                stepBattle(replica, {}, STEP_MS, restored);
                assert.deepEqual(replica, b, 'restored finisher at tick ' + t);
            }
            if (t === 46) {
                assert.equal(s.pattern, 'smash');
                assert.equal(s.finisher, true);
                assert.equal(s.timerMs, 1150);
                assert.equal(s.chain, 0);
            }
        }
        assert.deepEqual(
            damages,
            [17, 17],
            'the second full-strength cut breaks poise; the queued smash cannot bypass knockdown immunity',
        );
        assert.equal(s.hits, 2);
    } finally {
        physics.free();
        restored?.free();
    }
}

// A locked rush must not cause an empty slam. Close targets can still be hit.
{
    const b = createBattle(),
        physics = createPhysics(),
        s = createShadow(b, 'guest', 1, 0);
    Object.assign(s, { spawning: false, x: b.hero.x, y: b.hero.y - 400 });
    b.shadows.push(s);
    try {
        const press = (input) => {
            shadowInput(s, { aimBoss: true, ...input }, 0);
            stepBattle(b, {}, STEP_MS, physics);
        };
        assert.equal(shadowHeavyPattern(s, b.hero), 'rush');
        press({ parryPressed: true });
        assert.equal(s.state, 'idle', 'a hidden third attack must not exist');
        s.rushCooldownMs = 2000;
        press({ heavyPressed: true });
        assert.equal(s.state, 'idle');
        b.hero.y = s.y + 80;
        for (let i = 0; i < 4; i++) {
            press({});
        }
        assert.equal(s.state, 'idle', 'an unavailable rush must not turn into a surprise slam');
        press({ heavyPressed: true });
        assert.equal(s.pattern, 'smash');
        assert.equal(s.finisher, false);
    } finally {
        physics.free();
    }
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
    atCastleGate(game, ['a']);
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
    assert.ok(actor().y > y + 5, 'held movement begins on the first live frame');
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
    for (let i = 0; i < 40 && !(actor().state === 'recovery' && actor().timerMs === 550); i++) {
        game.step();
    }
    const expectedHeavy = shadowHeavyPattern(actor(), game.snapshot('b').snapshot.arena.hero);
    command({ heavyPressed: true });
    game.step();
    assert.equal(actor().buffered.key, 'heavyPressed');
    const queued = game.save();
    game.step();
    game.step();
    assert.equal(actor().pattern, expectedHeavy, 'buffered heavy resolves using the current boss-scale range');
    const out = actor();
    game.load(queued);
    game.step();
    game.step();
    assert.deepEqual(actor(), out, 'restore command during recovery');
    game.load(queued);
    assert.ok(game.transfer('b', 'remote'));
    game.step();
    game.step();
    assert.equal(actor().state, 'recovery', 'old controller cannot launch a queued strike');
} finally {
    game.close();
}
