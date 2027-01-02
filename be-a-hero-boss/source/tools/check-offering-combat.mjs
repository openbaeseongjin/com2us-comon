import assert from 'node:assert/strict';
import { BOSS_ATTACKS, createBattle, equip, stepBattle } from '../src/sim/core.js';
import { UNARMED } from '../src/sim/gear.js';
import { createPhysics } from '../src/sim/physics.js';
import { createShadow } from '../src/sim/shadow-combat.js';
import { STEP_MS } from '../src/sim/frame.js';

function trial(shadow, offering, pattern, gap, inspect) {
    const physics = createPhysics();
    const b = createBattle();
    // A fully upgraded seal lets the test observe the complete attack after first contact.
    Object.assign(b.hero, { hp: 300, maxHp: 300 });
    assert.equal(b.boss.maxHp, 7200);
    b.offerings = offering;
    const attacker = shadow ? createShadow(b, 'a', 0, 0) : b.boss;
    if (shadow) {
        b.shadows = [attacker];
        Object.assign(b.boss, { timerMs: 10000, x: 360, y: 460 });
        const button = pattern === 'cleave' ? 'attackPressed' : 'heavyPressed';
        Object.assign(attacker, { spawning: false, input: { aimBoss: true, [button]: true } });
    } else {
        // Test the committed pattern independently of policy weights and attack history.
        attacker.plan = { pattern, forward: 0, side: 0 };
    }
    Object.assign(attacker, { x: 560, y: 360, timerMs: 0 });
    b.hero.y = attacker.y + Math.max(gap, attacker.radius + b.hero.radius + 8);
    const tick = (input = {}) => stepBattle(b, input, STEP_MS, physics);
    try {
        tick();
        assert.equal(attacker.state, 'windup');
        assert.equal(attacker.pattern, pattern);
        // The next offering cannot rewrite a warning already on screen.
        b.offerings = {};
        inspect(b, attacker, tick, physics);
    } finally {
        physics.free();
    }
}

for (const shadow of [false, true]) {
    trial(shadow, { normal: 'greatsword' }, 'cleave', 60, (_b, a, tick) => {
        assert.equal(a.variantId, 1);
        let count = 0;
        for (let i = 0; i < 60 && a.state !== 'recovery'; i++) {
            if (a.state === 'windup' && a.second && a.timerMs === 550) {
                count++;
            }
            tick();
        }
        assert.equal(count, 1);
        assert.equal(a.state, 'recovery');
        assert.equal(a.variantId, 1);
    });
    // Shield or bare hands: a timed F takes no damage and the offered second cut never comes.
    for (const weapon of [0, UNARMED]) {
        trial(shadow, { normal: 'greatsword' }, 'cleave', 60, (b, a, tick) => {
            equip(b.hero, weapon);
            const { hp } = b.hero;
            let parried = 0;
            for (let i = 0; i < 60; i++) {
                tick({ aimX: a.x, aimY: a.y, parryPressed: a.state === 'windup' && a.timerMs === STEP_MS });
                if (b.events.some((e) => e.type === 'parrySuccess')) {
                    parried++;
                    assert.equal(a.state, 'recovery');
                    assert.equal(a.durationMs, weapon === 0 ? 1350 : BOSS_ATTACKS.cleave.recoveryMs);
                }
                assert.ok(!parried || !a.second, 'a defended attack must not follow up');
                // Keep the guardian idle afterwards so only this attack is measured.
                b.boss.normalCooldownMs = b.boss.specialCooldownMs = 99999;
            }
            assert.equal(parried, 1);
            assert.equal(b.hero.hp, hp);
            assert.equal(b.hitsTaken, 0);
        });
    }
    trial(shadow, { normal: 'axe' }, 'cleave', 60, (b, a, tick) => {
        b.hero.y = a.y - (b.hero.y - a.y);
        assert.equal(a.variantId, 2);
        for (let i = 0; i < 40; i++) {
            tick();
        }
        assert.equal(b.hitsTaken, 1, 'spin must also cover the rear once');
    });
    trial(shadow, { special: 'spear' }, 'rush', shadow ? 400 : 180, (b, a, tick, physics) => {
        assert.equal(a.variantId, 4);
        while (a.state === 'windup') {
            tick();
        }
        const clone = structuredClone(b);
        const replay = createPhysics(physics.save());
        try {
            for (let i = 0; i < 10; i++) {
                tick();
                stepBattle(clone, {}, STEP_MS, replay);
                assert.deepEqual(b, clone);
            }
            assert.equal(b.hitsTaken, 1);
            assert.ok(a.y > 570, 'spear must pass through a struck target');
        } finally {
            replay.free();
        }
    });
    for (const jump of [false, true]) {
        trial(shadow, { heavy: 'hammer' }, 'smash', 86, (b, a, tick) => {
            b.hero.x = a.targetX + BOSS_ATTACKS.smash.radius + 30;
            assert.equal(a.variantId, 3);
            let warned = false,
                cleared = false;
            for (let i = 0; i < 60; i++) {
                if (a.second && a.pattern === 'wave' && a.timerMs === 600) {
                    warned = true;
                }
                tick({ jump: jump && a.second === 1 && a.timerMs === 100 && a.state === 'windup' });
                if (b.events.some((e) => e.type === 'airClear')) {
                    cleared = true;
                }
            }
            assert.ok(warned);
            assert.equal(cleared, jump);
            assert.equal(b.hero.hp, b.hero.maxHp - (jump ? 0 : shadow ? 12 : 50));
        });
    }
    for (const front of [false, true]) {
        trial(shadow, { special: 'sword' }, shadow ? 'rush' : 'cleave', shadow ? 400 : 60, (b, a, tick) => {
            assert.equal(a.shieldMs, 2000);
            b.hero.y = a.y + (front ? 1 : -1) * (a.radius + b.hero.radius + 8);
            tick({ attackPressed: true, aimX: a.x, aimY: a.y });
            const hit = b.events.find((e) => e.type === 'hit');
            assert.equal(!!hit.blocked, front);
            assert.equal(hit.damage, front ? 2 : 8);
            for (let i = 0; i < 50; i++) {
                tick();
            }
            assert.equal(a.shieldMs, 0);
        });
    }
}
console.log('Offerings: shield direction, second cut, spin, piercing rush, jumpable wave and replay passed.');
