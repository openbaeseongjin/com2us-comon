import assert from 'node:assert/strict';
import { createBattle, equip, stepBattle } from '../src/sim/core.js';
import { BossPatterns, NORMAL_PATTERNS, SPECIAL_PATTERNS, BURST_MS } from '../src/sim/boss-patterns.js';
import { STEP_MS, FRAME_BYTES, TRAIL_SIZE, createView, readFrame, writeFrame } from '../src/sim/frame.js';
import { createPhysics } from '../src/sim/physics.js';
import { UNARMED } from '../src/sim/gear.js';

// The real authority and physical scene, not a separate mock implementation.
function runPattern(pattern, evasive = false) {
    const b = createBattle(),
        physics = createPhysics(),
        { boss, hero } = b;
    Object.assign(boss, { x: 560, y: 300, plan: { pattern, forward: 0, side: 0 }, timerMs: 0 });
    Object.assign(hero, { x: 560, y: pattern === 'donut' ? 565 : pattern === 'rush' ? 510 : 410 });
    let release = false,
        marker,
        clone,
        replica,
        checks = 0,
        hadHazard = false;
    try {
        for (let i = 0; i < 150 && b.status === 'fighting'; i++) {
            const input = { aimX: boss.x, aimY: boss.y };
            if (evasive && boss.state === 'windup' && boss.timerMs <= 450) {
                if (pattern === 'donut') {
                    input.moveY = -1;
                } else if (['slam', 'beam', 'marks'].includes(pattern)) {
                    input.moveY = 1;
                } else {
                    input.moveX = 1;
                }
                input.dodge = boss.timerMs <= 300 && !hero.dodgeCooldownMs;
            }
            stepBattle(b, input, STEP_MS, physics);
            if (replica) {
                stepBattle(clone, input, STEP_MS, replica);
                assert.deepEqual(clone, b, pattern + ' diverged at tick ' + i);
                checks++;
            }
            if (b.events.some((e) => e.type === 'warning')) {
                assert.equal(boss.pattern, pattern);
                assert.ok(boss.durationMs >= 650);
                marker = [
                    boss.originX,
                    boss.originY,
                    boss.targetX,
                    boss.targetY,
                    boss.angle,
                    boss.patternGap,
                    boss.patternDirection,
                ];
                boss.normalCooldownMs = boss.specialCooldownMs = 10000;
                // Clone after the fixture's explicit cooldown lock, during the warning.
                clone = structuredClone(b);
                replica = createPhysics(physics.save());
            }
            if (boss.state === 'windup') {
                assert.deepEqual(
                    [
                        boss.originX,
                        boss.originY,
                        boss.targetX,
                        boss.targetY,
                        boss.angle,
                        boss.patternGap,
                        boss.patternDirection,
                    ],
                    marker,
                );
            }
            if (b.events.some((e) => e.type === 'release')) {
                release = true;
            }
            if (b.hazards.length) {
                hadHazard = true;
                const bytes = new Uint8Array(FRAME_BYTES),
                    view = createView();
                writeFrame(bytes, {
                    sequence: i,
                    sampleTimeMs: i * STEP_MS,
                    state: 'playing',
                    stateTimeMs: 0,
                    hitStopMs: 0,
                    battle: b,
                    trail: new Float64Array(TRAIL_SIZE),
                });
                readFrame(bytes, view);
                assert.equal(view.boss.pattern, boss.pattern);
                assert.equal(view.hazards.length, b.hazards.length);
                assert.deepEqual(
                    view.hazards.map((h) => [h.type, h.x, h.y, h.radius]),
                    b.hazards.map((h) => [h.type, h.x, h.y, h.radius]),
                );
            }
            if (release && boss.state === 'idle' && !b.hazards.length) {
                break;
            }
        }
        assert.ok(release, pattern + ' never released');
        assert.ok(checks > 5, pattern + ' replay too short');
        if (['volley', 'wave', 'wall'].includes(pattern)) {
            assert.ok(hadHazard, pattern + ' did not create persistent hazard');
        }
        return { hp: hero.hp, checks };
    } finally {
        replica?.free();
        physics.free();
    }
}
const stationary = {};
for (const pattern of [...NORMAL_PATTERNS, ...SPECIAL_PATTERNS]) {
    stationary[pattern] = runPattern(pattern);
}
for (const pattern of [
    'jab',
    'cleave',
    'rush',
    'smash',
    'cross',
    'slam',
    'donut',
    'double',
    'beam',
    'marks',
    'volley',
    'wave',
]) {
    assert.ok(stationary[pattern].hp < 100, pattern + ' missed its stationary target');
}
for (const pattern of ['jab', 'rush', 'donut', 'smash', 'marks']) {
    const safe = runPattern(pattern, true);
    assert.ok(safe.hp > stationary[pattern].hp, pattern + ' response must change the outcome');
}
const b = createBattle(),
    phy = createPhysics();
try {
    const { boss, hero } = b;
    hero.hp = hero.maxHp = 10000; // Coverage fixture only; ordinary matches retain 100 HP.
    hero.invulnerableMs = 100000;
    const starts = [],
        specials = [];
    for (let i = 0; i < 1600 && specials.length < SPECIAL_PATTERNS.length; i++) {
        const d = Math.hypot(boss.x - hero.x, boss.y - hero.y);
        stepBattle(
            b,
            { moveX: d > 100 ? boss.x - hero.x : 0, moveY: d > 100 ? boss.y - hero.y : 0, aimX: boss.x, aimY: boss.y },
            STEP_MS,
            phy,
        );
        if (b.events.some((e) => e.type === 'warning')) {
            starts.push([b.timeMs, boss.pattern]);
            if (SPECIAL_PATTERNS.includes(boss.pattern)) {
                specials.push(boss.pattern);
            }
        }
    }
    assert.deepEqual([...specials].sort(), [...SPECIAL_PATTERNS].sort(), 'every special exactly once per shuffled bag');
    assert.ok(starts.some(([, p]) => NORMAL_PATTERNS.includes(p)));
    const normal = starts.filter(([, p]) => NORMAL_PATTERNS.includes(p));
    for (let i = 1; i < normal.length; i++) {
        assert.ok(normal[i][0] - normal[i - 1][0] >= 1350);
    }
} finally {
    phy.free();
}

// A newly selected pattern is a public committed geometry; no future input is used.
const wall = BossPatterns.wallSegments(0, 0, 0, 220);
assert.equal(wall.length, 2);
assert.ok(wall[0][1].y < 408 && wall[1][0].y > 408);
const test = createBattle(),
    phys = createPhysics();
equip(test.hero, 0);
Object.assign(test.boss, { x: 560, y: 300, poise: 1, timerMs: 10000 });
Object.assign(test.hero, { x: 560, y: 393 });
let broke = false,
    burst = false,
    normalDamage = 0;
try {
    for (let i = 0; i < 80; i++) {
        stepBattle(test, { aimX: test.boss.x, aimY: test.boss.y, attackPressed: i % 5 === 0 }, STEP_MS, phys);
        for (const e of test.events) {
            if (e.type === 'hit' && e.poiseBreak) {
                broke = true;
                normalDamage = e.damage;
                assert.equal(test.boss.burstMs, BURST_MS);
                assert.equal(test.boss.state, 'recovery');
            } else if (e.type === 'hit' && e.burst) {
                burst = true;
                assert.ok(e.damage >= normalDamage);
                assert.equal(e.damage, test.hero.attack.weapon.damage * 2);
            }
        }
    }
    assert.ok(broke && burst, 'physical attack must lead to an actual burst hit');
} finally {
    phys.free();
}

// Hit the actual orb by a sword swing or the shield. A differently aimed
// strike sends it along the chosen direction rather than auto-homing.
for (const mode of ['attack', 'guard', 'miss']) {
    const b = createBattle(),
        phy = createPhysics();
    equip(b.hero, 0);
    Object.assign(b.boss, { x: 650, y: 408, timerMs: 10000 });
    Object.assign(b.hero, { x: 400, y: 408 });
    b.hazards.push({ type: 'orb', x: 475, y: 408, vx: -460, vy: 0, radius: 18, friendly: 0, lifeMs: 4000 });
    let reflected = false;
    try {
        for (let i = 0; i < 55; i++) {
            stepBattle(
                b,
                {
                    aimX: b.boss.x,
                    aimY: mode === 'miss' ? b.boss.y + 240 : b.boss.y,
                    attackPressed: mode !== 'guard' && i === 0,
                    parryPressed: mode === 'guard' && i === 1,
                },
                STEP_MS,
                phy,
            );
            reflected ||= b.hazards.some((h) => h.friendly);
            if (!b.hazards.length) {
                break;
            }
        }
        assert.ok(reflected, mode);
        assert.equal(b.hero.hp, 100);
        assert.equal(b.boss.hp, mode === 'miss' ? 7200 : 7080);
    } finally {
        phy.free();
    }
}

for (const safe of [true, false]) {
    const b = createBattle(),
        phy = createPhysics();
    Object.assign(b.boss, { x: 560, y: 150, timerMs: 10000 });
    Object.assign(b.hero, { x: 560, y: safe ? 408 : 560 });
    b.hazards.push({
        type: 'wall',
        x: -200,
        y: 0,
        axis: 0,
        direction: 1,
        gap: 0,
        width: 220,
        vx: 500,
        radius: 20,
        lifeMs: 2600,
        hit: false,
    });
    try {
        for (let i = 0; i < 28; i++) {
            stepBattle(b, {}, STEP_MS, phy);
        }
        assert.equal(b.hero.hp, safe ? 100 : 50);
    } finally {
        phy.free();
    }
}
{
    const b = createBattle(),
        phy = createPhysics();
    Object.assign(b.boss, { x: 860, y: 408, plan: { pattern: 'rush' }, timerMs: 0 });
    Object.assign(b.hero, { x: 1035, y: 408 });
    try {
        for (let i = 0; i < 60; i++) {
            stepBattle(b, { aimX: b.boss.x, aimY: b.boss.y, moveY: i > 10 ? 1 : 0, dodge: i === 13 }, STEP_MS, phy);
            if (b.events.some((e) => e.type === 'hit' && e.source === 'rush')) {
                break;
            }
        }
        assert.equal(b.boss.hp, 7150);
        assert.equal(b.hero.hp, 100);
        assert.equal(b.boss.timerMs, 1050);
    } finally {
        phy.free();
    }
}
{
    const b = createBattle(),
        phy = createPhysics();
    equip(b.hero, 0);
    Object.assign(b.boss, { x: 560, y: 300, plan: { pattern: 'jab' }, timerMs: 0 });
    Object.assign(b.hero, { x: 560, y: 400 });
    let struck = false;
    try {
        for (let i = 0; i < 20; i++) {
            stepBattle(
                b,
                {
                    aimX: b.boss.x,
                    aimY: b.boss.y,
                    moveX: i >= 8 && i < 13 ? 1 : 0,
                    moveY: i >= 13 && i < 19 ? -1 : 0,
                    dodge: i === 8,
                    attackPressed: i === 13 || i === 14 || i === 15,
                },
                STEP_MS,
                phy,
            );
            struck ||= b.events.some((e) => e.type === 'hit' && e.roll);
        }
        assert.ok(struck, 'a real roll followed by a weapon contact');
        assert.equal(b.hero.hp, 100);
    } finally {
        phy.free();
    }
}

// A parry or a bare-handed guard ends the whole pattern: no offered second cut, no sibling orbs.
// Pressing F is accepted on exactly three ticks, the last one being the contact itself.
function defend(pattern, weapon, press, offerings) {
    const b = createBattle(),
        phy = createPhysics();
    b.offerings = offerings;
    equip(b.hero, weapon);
    Object.assign(b.boss, { x: 560, y: 300, plan: { pattern }, timerMs: 0 });
    Object.assign(b.hero, { x: 560, y: pattern === 'rush' ? 600 : pattern === 'volley' ? 470 : 410 });
    let success = null,
        warnings = 0;
    try {
        for (let i = 0; i < 60 && b.status === 'fighting'; i++) {
            stepBattle(b, { aimX: b.boss.x, aimY: b.boss.y, parryPressed: i === press }, STEP_MS, phy);
            b.boss.normalCooldownMs = b.boss.specialCooldownMs = 99999;
            warnings += b.events.filter((e) => e.type === 'warning').length;
            if (b.events.some((e) => e.type === 'parrySuccess')) {
                success = { state: b.boss.state, orbs: b.hazards.filter((h) => !h.friendly).length };
            }
        }
        return { success, warnings, hp: b.hero.hp };
    } finally {
        phy.free();
    }
}
for (const [pattern, offerings] of [['jab'], ['cleave'], ['cleave', { normal: 'greatsword' }], ['rush'], ['volley']]) {
    for (const weapon of [0, UNARMED]) {
        const accepted = [];
        for (let press = 10; press < 32; press++) {
            const result = defend(pattern, weapon, press, offerings);
            if (result.success) {
                accepted.push(press);
                assert.deepEqual(result.success, { state: 'recovery', orbs: 0 }, pattern);
                assert.equal(result.warnings, 1, pattern + ' continued after a successful defence');
                assert.equal(result.hp, 100);
            }
        }
        assert.equal(accepted.length, 3, `${pattern} accepts F for 150ms`);
        assert.equal(accepted[2] - accepted[0], 2);
    }
}
console.log(
    'Guardian patterns: all 13 warnings, active windows and rollback, hazard frame parity, shuffled specials and physical break/burst passed',
    stationary,
);
