import assert from 'node:assert/strict';
import { createBattle, equip, stepBattle } from '../src/sim/core.js';
import { createPhysics } from '../src/sim/physics.js';
import { STEP_MS } from '../src/sim/frame.js';
import { UNARMED } from '../src/sim/gear.js';
import { weaponAttack } from '../src/sim/weapons.js';
import { createParticipant } from '../src/sim/participant.js';

function opening(weapon, crit, power = 0) {
    const battle = createBattle(),
        { boss, hero } = battle,
        physics = createPhysics();
    equip(hero, weapon);
    Object.assign(hero, { crit, power, y: boss.y + boss.radius + 23, critSeed: 126 });
    try {
        for (let i = 0; i < 12; i++) {
            stepBattle(battle, { attackPressed: i === 0, aimX: boss.x, aimY: boss.y }, STEP_MS, physics);
            const hit = battle.events.find((e) => e.type === 'hit');
            if (hit) {
                return {
                    damage: hit.damage,
                    critical: hit.critical,
                    poise: boss.poise,
                    reaction: boss.reaction,
                    knock: hit.poiseBreak,
                    impulse: hit.impulse,
                };
            }
        }
        assert.fail('Attack missed with weapon ' + weapon);
    } finally {
        physics.free();
    }
}
for (let weapon = 0; weapon <= UNARMED; weapon++) {
    for (const power of [0, 25, 70]) {
        const normal = opening(weapon, 0, power);
        const critical = opening(weapon, 100, power);
        assert.deepEqual(critical, { ...normal, damage: normal.damage * 2, critical: true });
        assert.equal(normal.critical, false);
        assert.equal(normal.poise, Math.max(0, createBattle().boss.maxPoise - normal.damage * (weapon === 4 ? 2 : 1)));
    }
    for (const mode of [{}, { shortGrip: 1 }, { berserkMs: 1000 }]) {
        for (const heavy of [false, true]) {
            for (let i = heavy ? 0 : 1; i <= (heavy ? 7 : 4); i++) {
                const a = weaponAttack({ weapon, ...mode }, heavy, i);
                assert.ok(a.startMs > 0 && a.startMs < a.endMs && a.endMs <= a.durationMs, a.name);
                if (!heavy) {
                    assert.ok(a.startMs <= a.linkMs && a.linkMs <= a.missMs && a.missMs <= a.durationMs, a.name);
                }
                for (const ms of [a.durationMs, a.startMs, a.endMs, ...(heavy ? [] : [a.linkMs, a.missMs])]) {
                    assert.equal(ms % STEP_MS, 0, a.name);
                }
            }
        }
    }
}
function regen(percent) {
    const battle = createBattle(),
        physics = createPhysics();
    Object.assign(battle.hero, { stamina: 20, regen: percent, regenDelayMs: 150 });
    try {
        for (let i = 0; i < 12; i++) {
            stepBattle(battle, {}, STEP_MS, physics);
            if (i < 2) {
                assert.equal(battle.hero.stamina, 20);
            }
        }
        return battle.hero.stamina - 20;
    } finally {
        physics.free();
    }
}
assert.ok(Math.abs(regen(15) / regen(0) - 1.15) < 1e-6);
// Replay a partial-probability run, including the swing in flight at restore.
const actor = createParticipant({ emit() {}, emitFrameBoundary() {}, publish() {} });
try {
    // Keep attacking through the first lethal counter to sample both critical outcomes.
    actor.command({ type: 'start', gear: { weapon: 4, crit: 50, critSeed: 126, power: 70, helm: 3 } });
    const target = actor.snapshot().battle.boss;
    actor.command({ type: 'arrange', hero: { y: target.y + target.radius + 23 } });
    function run(start, end) {
        const outcomes = [];
        for (let i = start; i < end; i++) {
            const { hero, boss } = actor.snapshot().battle;
            const dx = boss.x - hero.x,
                dy = boss.y - hero.y,
                d = Math.hypot(dx, dy);
            actor.command({
                type: 'input',
                value: {
                    aimBoss: true,
                    moveX: d > 50 ? dx / d : 0,
                    moveY: d > 50 ? dy / d : 0,
                    attackPressed: i % 3 === 0,
                },
            });
            actor.tick(STEP_MS, (i + 1) * STEP_MS);
            const current = actor.snapshot().battle;
            if (current.timeMs === heroClock) {
                continue;
            }
            heroClock = current.timeMs;
            for (const e of current.events) {
                if (e.type === 'hit' || e.type === 'release') {
                    outcomes.push([i, e.type, e.critical, e.damage, e.poiseBreak]);
                }
            }
        }
        return outcomes;
    }
    let heroClock = 0;
    run(0, 10);
    const checkpoint = actor.save();
    const result = run(10, 180);
    assert.ok(
        result.some(([, type]) => type === 'release'),
        'boss must be able to counterattack',
    );
    for (const crit of [false, true]) {
        assert.ok(result.some(([, type, c]) => type === 'hit' && c === crit));
    }
    actor.load(checkpoint, 10, 10 * STEP_MS);
    heroClock = checkpoint.battle.timeMs;
    assert.deepEqual(run(10, 180), result);
} finally {
    actor.dispose();
}
console.log('Weapon windows, recovery, stamina and critical damage without extra poise or knockback passed.');
