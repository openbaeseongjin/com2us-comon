import assert from 'node:assert/strict';
import { ARENA, BOSS_ATTACKS, createBattle, equip, stepBattle } from '../src/sim/core.js';
import { createHunt, disposeHunt, stepHunt } from '../src/sim/hunt.js';
import { createPhysics, PHYSICS_HZ, SUBSTEPS } from '../src/sim/physics.js';
import { STEP_MS } from '../src/sim/frame.js';
import { WALLS } from '../src/sim/world-map.js';

assert.equal(PHYSICS_HZ, 60);
assert.equal(SUBSTEPS, 3);
const solid = { shortcut: false, treasure: false };
// Rapier permits contact slop. At 40px/m, 1px is 2.5cm.
const slop = 1;
const worlds = new Set();

function player(id, x, y) {
    const battle = createBattle();
    Object.assign(battle.hero, { x, y });
    return { id, battle, bag: { fang: 0, shard: 0, heart: 0 }, input: {} };
}
function run(hunt, players) {
    worlds.add(hunt);
    const events = [];
    let tick = 0;
    function advance(input = {}) {
        players[0].input = input;
        stepHunt(hunt, players, ++tick, (event) => events.push(event), solid);
    }
    return { advance, events };
}
function charge(wolf, target, x, y, tx, ty, durationMs = 400) {
    Object.assign(wolf, {
        x,
        y,
        originX: x,
        originY: y,
        targetX: tx,
        targetY: ty,
        victim: target.id,
        angle: Math.atan2(ty - y, tx - x),
        state: 'active',
        attackHit: false,
        timerMs: durationMs,
        durationMs,
    });
}
function apart(a, b, label) {
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    assert.ok(distance >= a.radius + b.radius - slop, `${label}: distance ${distance} < ${a.radius + b.radius}`);
}
function ordered(a, b, label) {
    apart(a, b, label);
    assert.ok(a.y < b.y, `${label}: crossed from y=${a.y} to y=${b.y}`);
}
function fieldDuel(mode) {
    const hunt = createHunt();
    const wolf = hunt.monsters.find((m) => m.kind === 'wolf');
    const origin = wolf.y;
    const target = player('A', wolf.x, origin + 125 + wolf.halfLength);
    const h = target.battle.hero;
    equip(h, 0);
    const { advance, events } = run(hunt, [target]);
    let incoming = false,
        nearest = Infinity,
        maxAdvance = 0;
    for (let i = 0; i < 34; i++) {
        const incomingNow = wolf.state === 'windup' && wolf.timerMs === 50;
        incoming ||= incomingNow;
        const roll = mode === 'dodge' && incomingNow;
        advance({
            aimBoss: true,
            dodge: roll,
            moveY: roll ? -1 : 0,
            parryPressed: mode === 'parry' && wolf.state === 'active' && wolf.timerMs === 350,
        });
        if (roll) {
            assert.ok(h.invulnerableMs > 0 && h.dodgeMs > 0);
        }
        nearest = Math.min(nearest, Math.hypot(wolf.x - h.x, wolf.y - h.y));
        maxAdvance = Math.max(maxAdvance, wolf.y - origin);
        assert.ok(h.y - wolf.y >= wolf.radius + wolf.halfLength + h.radius - slop, 'muzzle overlap');
        ordered(wolf, h, `wolf ${mode} tick ${i + 1}`);
    }
    assert.ok(incoming && maxAdvance > (mode === 'dodge' ? 20 : 45), 'wolf must actually approach: ' + mode);
    assert.ok(nearest < wolf.radius + wolf.halfLength + h.radius + 3, `wolf ${mode}: nearest approach ${nearest}px`);
    assert.equal(events.filter((e) => e.type === 'hunt-hurt').length, mode === 'hit' ? 1 : 0);
    assert.equal(events.filter((e) => e.type === 'hunt-parry').length, mode === 'parry' ? 1 : 0);
    assert.equal(h.hp, mode === 'hit' ? 100 - wolf.damage : 100);
}
function bossDuel(mode) {
    const b = createBattle();
    const physics = createPhysics();
    const { hero: h, boss: m } = b;
    equip(h, 0);
    Object.assign(h, { x: 560, y: 480 });
    Object.assign(m, {
        x: 560,
        y: 360,
        originX: 560,
        originY: 360,
        angle: Math.PI / 2,
        targetX: 560,
        targetY: 606,
        pattern: 'rush',
        state: 'active',
        durationMs: 300,
        timerMs: 300,
        rushDistance: 246,
    });
    let hits = 0;
    try {
        for (let i = 0; i < 6; i++) {
            const roll = i === 0 && mode === 'dodge';
            stepBattle(
                b,
                { aimX: 560, aimY: 360, moveY: roll ? -1 : 0, dodge: roll, parryPressed: i === 0 && mode === 'parry' },
                STEP_MS,
                physics,
            );
            if (roll) {
                assert.ok(h.invulnerableMs > 0 && h.dodgeMs > 0);
            }
            hits += b.events.filter((e) => e.type === 'hurt').length;
            ordered(m, h, `boss ${mode} tick ${i + 1}`);
        }
        assert.ok(m.y > 375);
        assert.equal(hits, mode === 'hit' ? 1 : 0);
        assert.equal(b.parries, mode === 'parry' ? 1 : 0);
        assert.equal(h.hp, mode === 'hit' ? 100 - BOSS_ATTACKS.rush.damage : 100);
    } finally {
        physics.free();
    }
}
try {
    for (const mode of ['hit', 'dodge', 'parry']) {
        fieldDuel(mode);
        bossDuel(mode);
    }
    {
        // Attack immunity must not remove body collisions in normal movement either.
        for (const kind of ['wolf', 'challenger', 'ember']) {
            const hunt = createHunt(),
                enemy = hunt.monsters.find((m) => m.kind === kind);
            const target = player('A', enemy.x, enemy.y + 68),
                hero = target.battle.hero;
            const { advance } = run(hunt, [target]);
            for (let i = 0; i < 5; i++) {
                advance({ dodge: i === 0, moveY: -1 });
                assert.ok(hero.invulnerableMs > 0, 'roll stayed invulnerable');
                ordered(enemy, hero, 'roll into ' + kind);
            }
            assert.equal(hero.hp, 100);
        }
    }
    {
        // The second player is a solid obstacle to a monster even when not its victim.
        const hunt = createHunt(),
            wolf = hunt.monsters[0];
        const rear = player('target', 560, 1220),
            front = player('other', 560, 1140);
        charge(wolf, rear, 560, 1050, 560, 1265, STEP_MS);
        const { advance } = run(hunt, [rear, front]);
        advance();
        ordered(wolf, front.battle.hero, 'bystander');
        ordered(wolf, rear.battle.hero, 'target behind bystander');
        assert.equal(front.battle.hero.hp, 100);
        assert.equal(rear.battle.hero.hp, 100, 'rush cannot strike through the first body');
    }
    {
        // Two attackers run the same lane. The first must not be forced through the victim
        // and the back attacker must not pass through the front one.
        const hunt = createHunt();
        const [first, second] = hunt.monsters;
        const west = WALLS.find((w) => w.kind === 'ridge');
        const y = west.y + 130;
        const pinned = player('A', west.x - 12, y);
        const h = pinned.battle.hero;
        charge(first, pinned, west.x - 105, y, west.x + 110, y);
        charge(second, pinned, west.x - 175, y, west.x + 40, y);
        const { advance } = run(hunt, [pinned]);
        for (let i = 0; i < 8; i++) {
            advance();
            assert.ok(h.x <= west.x - h.radius + slop, 'hero pushed through cliff');
            assert.ok(second.x < first.x && first.x < h.x, 'wall pile-up reordered');
            apart(first, second, 'simultaneous rush');
            apart(first, h, 'pinned hero');
        }
    }
    {
        // A one-tick displacement longer than the entire cliff width must not jump across it.
        const hunt = createHunt(),
            wolf = hunt.monsters[0];
        const wall = WALLS.find((w) => w.kind === 'seal');
        const y = wall.y + wall.h / 2;
        const target = player('A', wall.x + wall.w + 52, y);
        charge(wolf, target, wall.x - 48, y, wall.x + wall.w + 80, y, STEP_MS);
        const { advance } = run(hunt, [target]);
        advance();
        assert.ok(wolf.x > wall.x - 48, 'charge moved toward the seal');
        assert.ok(wolf.x <= wall.x - wolf.radius + slop, 'wall tunnelling');
        assert.equal(target.battle.hero.hp, 100);
    }
    {
        const hunt = createHunt();
        const a = player('A', 530, 1350),
            b = player('B', 590, 1350);
        const { advance } = run(hunt, [a, b]);
        for (let i = 0; i < 14; i++) {
            advance({ moveX: 1 });
        }
        assert.ok(a.battle.hero.x > b.battle.hero.x + 24);
        assert.ok(Math.abs(b.battle.hero.x - 590) < 0.01, 'no horizontal push between heroes');
        assert.equal(b.battle.hero.hp, 100);
    }
    {
        const hunt = createHunt(),
            wolf = hunt.monsters[0];
        const target = player('A', 560, 1175);
        const h = target.battle.hero;
        const { advance } = run(hunt, [target]);
        for (let i = 0; i < 33; i++) {
            advance({ jump: wolf.state === 'windup' && wolf.timerMs === 200 });
        }
        assert.equal(h.hp, 100, 'a jump clears the wolf');
        assert.ok(wolf.y > h.y, 'actual vertical clearance permits crossing');
    }
    {
        // The same static collider must be removed as soon as the shortcut opens.
        const hunt = createHunt();
        const wall = WALLS.find((w) => w.kind === 'seal');
        const target = player('A', wall.x - 25, wall.y + wall.h / 2);
        const hero = target.battle.hero;
        target.input = { moveX: 1 };
        worlds.add(hunt);
        const open = { ...solid };
        for (let tick = 1; tick <= 24; tick++) {
            if (tick === 6) {
                open.shortcut = true;
            }
            stepHunt(hunt, [target], tick, () => {}, open);
            if (!open.shortcut) {
                assert.ok(hero.x <= wall.x - hero.radius + slop, 'closed seal');
            }
        }
        assert.ok(hero.x > wall.x + wall.w + hero.radius, 'opened seal');
    }
    {
        // Catch rush trajectories that are projected onto the rim after the hero has
        // already been pushed out. The boss and hero must still fit on the same side.
        const battle = createBattle(),
            physics = createPhysics();
        const { boss, hero } = battle;
        const edge = ARENA.y + ARENA.radius;
        Object.assign(hero, { x: ARENA.x, y: edge - hero.radius });
        Object.assign(boss, {
            x: ARENA.x,
            y: edge - 145,
            originX: ARENA.x,
            originY: edge - 145,
            targetX: ARENA.x,
            targetY: edge - boss.radius,
            angle: Math.PI / 2,
            pattern: 'rush',
            state: 'active',
            durationMs: 150,
            timerMs: 150,
            rushDistance: 145 - boss.radius,
        });
        try {
            for (let tick = 0; tick < 6; tick++) {
                stepBattle(battle, {}, STEP_MS, physics);
                ordered(boss, hero, 'boss pins player at arena rim');
                assert.ok(hero.y <= edge - hero.radius + slop);
            }
            assert.equal(hero.hp, 100 - BOSS_ATTACKS.rush.damage);
        } finally {
            physics.free();
        }
    }
    {
        const hunt = createHunt(),
            wolf = hunt.monsters[0];
        const camper = player('A', wolf.x, wolf.y);
        const { advance } = run(hunt, [camper]);
        wolf.hp = 0;
        wolf.state = 'dead';
        wolf.timerMs = STEP_MS;
        advance();
        assert.equal(hunt.monsters[0].hp, 0, 'do not spawn a live wolf inside a player');
        for (let i = 0; i < 20 && !hunt.monsters[0].hp; i++) {
            advance({ moveX: 1 });
        }
        assert.ok(hunt.monsters[0].hp > 0, 'release the spawn after the player leaves');
        apart(hunt.monsters[0], camper.battle.hero, 'respawn');
    }
} finally {
    for (const hunt of worlds) {
        disposeHunt(hunt);
    }
}
console.log(
    'Rigid combat: wolf & boss charge contact, parry, dodge, walls, crowd, vertical clearance and non-PvP passed.',
);
// The same material pair must transfer momentum, not just stay separated.
function collision(durationMs, lateral) {
    const hunt = createHunt(),
        wolf = hunt.monsters[0];
    const target = player('A', wolf.x + lateral, wolf.y + 125);
    const hero = target.battle.hero;
    charge(wolf, target, wolf.x, wolf.y, wolf.x, wolf.y + 215, durationMs);
    const { advance, events } = run(hunt, [target]);
    try {
        for (let i = 0; i < 24 && hero.hp === 100; i++) {
            advance();
        }
        const hit = events.find((e) => e.type === 'hunt-hurt');
        assert.ok(hit && hit.impulseZ > 0);
        assert.ok(Math.abs(wolf.rigImpulseX + hero.rigImpulseX) < 0.0001);
        assert.ok(Math.abs(wolf.rigImpulseZ + hero.rigImpulseZ) < 0.0001);
        assert.ok(wolf.rigLeanZ < 0 && hero.rigLeanZ > 0);
        return { x: hero.pushX, y: hero.pushY, force: hero.rigImpulseZ };
    } finally {
        disposeHunt(hunt);
    }
}
const fast = collision(200, 0),
    slow = collision(800, 0);
assert.ok(fast.force > slow.force * 3 && fast.y > slow.y * 3);
const left = collision(400, -22),
    right = collision(400, 22);
assert.ok(left.x < 0 && right.x > 0);
console.log('Rush impulse scales with speed, reverses lateral direction and affects both bodies.');

// A restored wall must transfer the same momentum as the original wall,
// even when the backend attaches a stale parent wrapper to its collider.
{
    const battle = createBattle();
    battle.hero.y = ARENA.y + ARENA.radius - battle.hero.radius - 4;
    const source = createPhysics();
    let copy;
    try {
        stepBattle(battle, {}, STEP_MS, source);
        copy = createPhysics(source.save());
        const replay = structuredClone(battle);
        for (let i = 0; i < 5; i++) {
            const action = { moveY: 1, dodge: i === 0 };
            stepBattle(battle, action, STEP_MS, source);
            stepBattle(replay, action, STEP_MS, copy);
            assert.deepEqual(replay, battle, 'wall impulse after restore');
            if (i === 0) {
                assert.ok(battle.hero.rigImpulseZ < 0, 'arena wall resists the roll');
            }
        }
    } finally {
        source.free();
        copy?.free();
    }
}
