import assert from 'node:assert/strict';
import { ARENA, BOSS_ATTACKS, createBattle, equip, stepBattle } from '../src/sim/core.js';
import { createPhysics } from '../src/sim/physics.js';
import { createShadow, SHADOW_ATTACKS } from '../src/sim/shadow-combat.js';
import { STEP_MS } from '../src/sim/frame.js';

for (const [pattern, damage] of Object.entries({ cleave: 17, rush: 23, smash: 25, wave: 16 })) {
    assert.deepEqual(SHADOW_ATTACKS[pattern], { ...BOSS_ATTACKS[pattern], damage });
}

// Even at the rim, all three interveners can reach the challenger in
// one rush without materialising in the warden, a wall or one another.
for (const side of [-1, 1]) {
    const b = createBattle();
    b.hero.y = ARENA.y + side * (ARENA.radius - b.hero.radius);
    b.boss.y = b.hero.y - side * SHADOW_ATTACKS.rush.range;
    for (let seat = 1; seat <= 3; seat++) {
        const s = createShadow(b, 'owner-' + seat, seat, 10);
        const distance = (a) => Math.hypot(a.x - s.x, a.y - s.y);
        assert.ok(distance(b.hero) <= SHADOW_ATTACKS.rush.range + 0.01);
        assert.ok(distance(b.hero) >= b.hero.radius + s.radius);
        assert.equal(s.radius, b.boss.radius);
        assert.equal(s.hp, b.boss.maxHp);
        assert.equal(s.poise, b.boss.maxPoise);
        assert.ok(distance(ARENA) + s.radius <= ARENA.radius + 0.01);
        for (const body of [b.boss, ...b.shadows]) {
            assert.ok(distance(body) >= body.radius + s.radius);
        }
        b.shadows.push(s);
    }
}

function scene(checkpoint) {
    const b = checkpoint ? structuredClone(checkpoint.b) : createBattle();
    const physics = createPhysics(checkpoint?.physics);
    if (!checkpoint) {
        // Script the same close-quarters encounters independently of the arena entrance.
        b.hero.y = 588;
        b.boss.y = 300;
        b.boss.timerMs = 10000;
    }
    function summon(seat, x, y, input = {}) {
        const s = createShadow(b, 'owner-' + seat, seat, 10);
        Object.assign(s, { x, y, input, spawning: false });
        b.shadows.push(s);
        return s;
    }
    return {
        b,
        summon,
        tick(input = {}) {
            stepBattle(b, input, STEP_MS, physics);
            return b.events;
        },
        save: () => ({ b: structuredClone(b), physics: physics.save() }),
        close: physics.free,
    };
}

for (const [key, pattern, y] of [
    ['attackPressed', 'cleave', 430],
    ['heavyPressed', 'smash', 430],
    ['heavyPressed', 'rush', 170],
]) {
    const game = scene();
    try {
        const s = game.summon(1, 560, y, { [key]: true, aimBoss: true });
        const events = [];
        const spec = SHADOW_ATTACKS[pattern];
        game.tick();
        assert.equal(s.state, 'windup');
        assert.equal(s.pattern, pattern);
        assert.equal(s.input[key], false);
        for (let tick = 1; tick <= 80; tick++) {
            events.push(...game.tick());
            if (tick * STEP_MS < spec.windupMs) {
                assert.equal(game.b.hero.hp, 100);
            }
        }
        const hurt = events.filter((e) => e.type === 'hurt');
        assert.equal(hurt.length, 1);
        assert.equal(hurt[0].shadowId, s.id);
        assert.equal(hurt[0].damage, spec.damage);
        assert.equal(s.hits, 1);
        assert.equal(s.damageDealt, spec.damage);
        assert.equal(game.b.hero.hp, 100 - spec.damage);
        assert.equal(s.state, 'idle');
    } finally {
        game.close();
    }
}

// A parried shadow cannot stagger the real boss or put the other shadows in recovery.
{
    const g = scene();
    try {
        equip(g.b.hero, 0);
        const s = g.summon(1, 560, 430, { attackPressed: true, aimBoss: true });
        const other = g.summon(2, 650, 410);
        for (let i = 0; i < 22; i++) {
            g.tick({ parryPressed: i === 17, aimX: 560, aimY: 400 });
        }
        assert.equal(g.b.parries, 1);
        assert.equal(g.b.hero.hp, 100);
        assert.equal(s.parried, true);
        assert.equal(other.parried, false);
        assert.equal(g.b.boss.state, 'idle');
    } finally {
        g.close();
    }
}

// A wide cut contacts a nearer shadow one tick before reaching the boss.
// Both must take one hit. The shadow must not consume the boss's damage window.
{
    const g = scene();
    try {
        equip(g.b.hero, 1);
        g.b.boss.y = g.b.hero.y - g.b.boss.radius - 46;
        const s = g.summon(1, 590, 490);
        const hits = [];
        for (let i = 0; i < 11; i++) {
            for (const e of g.tick({ attackPressed: i === 0, aimX: 560, aimY: 400 })) {
                if (e.type === 'hit') {
                    hits.push({ tick: i, target: e.shadowId ?? 'boss' });
                }
            }
        }
        assert.deepEqual(
            hits.map((e) => e.target),
            [s.id, 'boss'],
        );
        assert.ok(hits[0].tick < hits[1].tick);
        assert.equal(s.hp, s.maxHp - 30);
        assert.equal(s.poise, s.maxPoise - 30);
        assert.equal(g.b.boss.poise, g.b.boss.maxPoise - 30);
    } finally {
        g.close();
    }
}

// A slam catches every body in range. One dies, one is still materialising
// and one is in a dodge. Only a subsequent kill of the real boss can win.
{
    const g = scene();
    try {
        const { hero, boss } = g.b;
        const a = g.summon(1, 560, 525);
        const b = g.summon(2, 560, 525);
        const c = g.summon(3, 560, 525, { dodge: true });
        b.spawning = true;
        a.hp = 1;
        Object.assign(hero, { air: 2, z: 0.01, vz: -4 });
        const events = g.tick();
        assert.equal(a.hp, 0);
        assert.equal(b.hp, b.maxHp);
        assert.equal(c.hp, c.maxHp);
        assert.ok(events.some((e) => e.type === 'shadow-death' && e.shadowId === a.id));
        assert.equal(g.b.status, 'fighting');
        assert.equal(g.b.damageDealt, 0);
        assert.equal(boss.hp, boss.maxHp);
        b.spawning = false;
        Object.assign(boss, { hp: 1, x: 560, y: hero.y - boss.radius - 30 });
        Object.assign(hero, { air: 2, z: 0.01, vz: -4, hitAir: false, hitAirShadows: 0 });
        g.tick();
        assert.equal(g.b.status, 'won');
        assert.ok(b.hp > 0 && b.hp < b.maxHp);
        assert.equal(b.poise, b.maxPoise - (b.maxHp - b.hp));
    } finally {
        g.close();
    }
}

// A body directly between the boss and the hero must not block the boss's charge.
function rush(withShadows) {
    const g = scene();
    try {
        const { boss, hero } = g.b;
        Object.assign(boss, {
            state: 'active',
            pattern: 'rush',
            originX: 560,
            originY: 300,
            targetX: 560,
            targetY: 628,
            timerMs: 400,
            durationMs: 400,
        });
        if (withShadows) {
            for (let i = 1; i <= 3; i++) {
                g.summon(i, 560, 320 + i * 50);
            }
        }
        for (let i = 0; i < 10; i++) {
            g.tick();
        }
        assert.equal(hero.hp, 100 - BOSS_ATTACKS.rush.damage);
        return boss.y;
    } finally {
        g.close();
    }
}
assert.ok(Math.abs(rush(false) - rush(true)) < 0.01);

// Restore while the third shadow's physical blade is mid-swing.
{
    const source = scene();
    let copy;
    try {
        source.summon(1, 560, 430, { attackPressed: true, aimBoss: true });
        source.summon(2, 618, 588, { attackPressed: true, aimBoss: true });
        source.summon(3, 502, 588, { attackPressed: true, aimBoss: true });
        for (let i = 0; i < 9; i++) {
            source.tick();
        }
        copy = scene(source.save());
        for (let i = 0; i < 20; i++) {
            source.tick();
            copy.tick();
            assert.deepEqual(copy.b, source.b);
        }
        assert.equal(source.b.hero.hp, 83, 'overlapping hits respect the same invulnerability');
    } finally {
        source.close();
        copy?.close();
    }
}
console.log('Shadows: contact, dodge, parry, boss independence, death, victory and rollback passed.');
