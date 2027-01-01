import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { ARENA, WARDEN_HALF_HEIGHT, createBattle, equip, stepBattle } from '../src/sim/core.js';
import { STEP_MS } from '../src/sim/frame.js';
import { createPhysics } from '../src/sim/physics.js';
import { UNARMED } from '../src/sim/gear.js';
import { groundHeight } from '../src/sim/world-map.js';

const ids = ['a', 'b', 'c', 'd'];
const jump = (forward, heavy) => (t) => ({ jump: t === 1, moveY: t <= forward ? -1 : 0, heavyPressed: t === heavy });
const combo = (lights, heavy, move) => (t) => ({
    attackPressed: lights.includes(t),
    heavyPressed: t === heavy,
    moveY: t >= move && t < move + 7 ? -1 : 0,
});
const cases = [
    { name: 'aerial link', gap: 165, input: jump(8, 8), variant: 3 },
    { name: 'jump', gap: 125, input: jump(7), spawn: 4 },
    { name: 'slam', gap: 135, input: jump(8, 10), variant: 1 },
    { name: 'clear dash', gap: 175, input: jump(8, 9), variant: 2 },
    { name: 'sword hit', gap: 74, input: combo([1, 7, 13], 20, 28) },
    { name: 'sword knockdown', gap: 74, input: combo([1, 7, 13], 20, 28) },
    { name: 'fist hit', gap: 74, input: combo([1, 6, 11], 17, 25), weapon: UNARMED },
];

function gameFor(source, decide) {
    return createSessionHost({ matchId: 'air-landing', seats: ids.map((id) => ({ id, source })), decide });
}
function fieldStart() {
    const game = gameFor('local');
    try {
        for (let t = 0; t < 46; t++) {
            assert.ok(game.send('local', 'a', { type: 'move', x: 0, y: -1 }));
            game.step();
        }
        const state = game.save();
        assert.equal(state.match.content.world.players[0].place, 'field');
        return state;
    } finally {
        game.close();
    }
}
function trace(start, scenario, source = 'local', expected, offset = 0) {
    const action = (t) => ({ type: 'input', value: { aimBoss: true, ...scenario.input(t) } });
    const game = gameFor(source, (tick, seat) => (seat === 0 ? action(tick - start.match.tick + 1 + offset) : null));
    const frames = [];
    let contact;
    try {
        game.load({ ...start, streams: start.streams.map((s) => ({ ...s, source })) });
        for (let t = offset + 1; t <= 54; t++) {
            if (source !== 'ai') {
                assert.ok(game.send(source, 'a', action(t)));
            }
            game.step();
            const view = game.snapshot('a').snapshot;
            const hero = view.content.world.players[0].battle.hero;
            if (hero.stepOff && !contact) {
                contact = { saved: game.save(), tick: t };
            }
            if (expected) {
                assert.deepEqual(view, expected[t - 1], scenario.name + ' ' + source + ' tick ' + t);
            }
            frames.push(view);
        }
    } finally {
        game.close();
    }
    return { frames, contact };
}

const field = fieldStart();
for (const scenario of cases) {
    // Use the gentler approach for the landing fixtures.
    const { gap, spawn = 8, weapon = 0, variant = 1, name } = scenario;
    const start = structuredClone(field);
    const world = start.match.content.world,
        player = world.players[0],
        enemy = world.hunt.monsters[spawn];
    // Start during recovery so the explosion overlaps the airborne part of each combo.
    if (enemy.kind === 'ember') {
        const delay = weapon === UNARMED ? 500 : 650;
        Object.assign(enemy, { state: 'recovery', timerMs: delay, durationMs: delay });
    }
    if (weapon === 0) {
        player.gear.levels.sword = 0;
    }
    player.weapon = weapon;
    player.battle.variant = variant;
    Object.assign(equip(player.battle.hero, weapon), { x: enemy.x, y: enemy.y + gap, angle: -Math.PI / 2 });
    if (name.endsWith('hit')) {
        // Isolate light hit stun. The knockdown case keeps the hero's normal poise.
        player.battle.hero.poise = enemy.damage + 1;
    }
    const { frames, contact } = trace(start, scenario);
    const heroes = frames.map((v) => v.content.world.players[0].battle.hero);
    const hits = frames.flatMap((v) => v.events.filter((e) => e.type === 'hunt-hit'));
    const peak = heroes.findIndex((h) => h.z > 1);
    assert.ok(peak >= 0, name);
    const land = heroes.findIndex((h, i) => i > peak && h.z === 0);
    assert.ok(land > peak && land < heroes.length - 3, name + ' must return to ground');
    for (let i = peak + 1; i <= land + 3; i++) {
        const a = heroes[i - 1],
            b = heroes[i];
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 45, name + ' jumped at tick ' + (i + 1));
        if (i > land) {
            assert.equal(b.z, 0);
        }
    }
    if (name === 'aerial link') {
        const floor = (actor) => groundHeight(actor.x, actor.y, world.hunt.seed);
        assert.ok(Math.abs(floor(player.battle.hero) - floor(enemy)) > 0.15, 'exercise an actual slope');
        assert.ok(contact);
        for (const other of ['remote', 'ai', 'replay']) {
            trace(start, scenario, other, frames);
        }
        trace(contact.saved, scenario, 'local', frames, contact.tick);
    }
    if (name === 'sword knockdown') {
        const struck = heroes.findIndex((h) => h.hp < 100 && h.z > 1);
        assert.ok(struck > 0 && land - struck <= 20);
        assert.equal(hits.length, 4);
    } else if (name.endsWith('hit')) {
        const struck = heroes.findIndex((h) => h.hp < 100 && h.z > 1);
        assert.ok(struck > 0 && land - struck <= 14, name + ' must keep falling through hit stun');
        assert.equal(hits.length, 4);
    } else if (name === 'clear dash') {
        assert.equal(contact, undefined);
        assert.equal(hits.length, 0);
        assert.ok(heroes[land].y < enemy.y - 100);
    } else {
        assert.ok(contact && land + 1 - contact.tick <= 12, name + ' must not ride the target');
        if (name === 'slam') {
            assert.equal(hits.length, 1);
            assert.ok(frames[land].events.some((e) => e.type === 'hunt-hit'));
        }
    }
    console.log(name, 'landing tick', land + 1, 'hits', hits.length);
}

// Exact centre and the blocked radial exit at the rim. Keep stepping after
// landing: stale floor impulses used to move the body on the NEXT tick.
for (const wall of [false, true]) {
    const b = createBattle(),
        physics = createPhysics(),
        h = b.hero,
        boss = b.boss;
    Object.assign(boss, { x: ARENA.x, y: wall ? ARENA.y - ARENA.radius + boss.radius + 17 : ARENA.y, timerMs: 30000 });
    Object.assign(h, { x: boss.x, y: boss.y - (wall ? 30 : 0), air: 5, z: 2 * WARDEN_HALF_HEIGHT + 0.6, vz: -5 });
    let landed = 0;
    try {
        for (let t = 1; t <= 24; t++) {
            const { x, y } = h;
            stepBattle(b, {}, STEP_MS, physics);
            assert.ok(Math.hypot(h.x - x, h.y - y) < 35);
            assert.ok(Math.hypot(h.x - ARENA.x, h.y - ARENA.y) <= ARENA.radius - h.radius + 1);
            landed += b.events.filter((e) => e.type === 'land').length;
        }
        assert.equal(landed, 1);
        assert.equal(h.z, 0);
        assert.ok(Math.hypot(h.x - boss.x, h.y - boss.y) >= h.radius + boss.radius - 1);
    } finally {
        physics.free();
    }
}
