import assert from 'node:assert/strict';
import { createBattle, equip, stepBattle } from '../src/sim/core.js';
import { createPhysics } from '../src/sim/physics.js';
import { createSimulationRuntime } from '../src/sim/runtime.js';
import { FRAME_BYTES, readFrame, createView, STEP_MS } from '../src/sim/frame.js';

const physics = createPhysics();
let battle, hero;
const light = { attackPressed: true },
    heavy = { heavyPressed: true },
    special = { parryPressed: true };
function setup(weapon, distance = 74) {
    battle = createBattle();
    hero = equip(battle.hero, weapon);
    hero.y = battle.boss.y + distance;
    battle.boss.timerMs = 10000;
}
function tick(input = {}) {
    stepBattle(battle, { aimX: battle.boss.x, aimY: battle.boss.y, ...input }, STEP_MS, physics);
    assert.ok(Number.isFinite(hero.x + battle.boss.hp + hero.stamina));
}
function until(done) {
    for (let i = 0; i < 40 && !done(); i++) {
        tick();
    }
    assert.ok(done(), `weapon ${hero.weapon} timed out: ${done}`);
}
function idle() {
    until(() => !hero.attack && !hero.recoveryMs);
}
const forces = new Set();
try {
    for (let weapon = 0; weapon < 5; weapon++) {
        setup(weapon, 285);
        tick(light);
        idle();
        assert.equal(battle.damageDealt, 0);
        assert.equal(hero.contactMs, 0);
        assert.equal(battle.boss.pushY, 0);
        setup(weapon);
        tick(light);
        until(() => hero.contactMs > 0);
        assert.ok(hero.contactForce > 0 && hero.contactForce <= 1);
        assert.ok(battle.boss.pushY < 0);
        forces.add(battle.boss.pushY);
        until(() => !hero.contactMs);
        assert.equal(hero.contactForce, 0);
        for (let chain = 0; chain <= 4; chain++) {
            setup(weapon);
            for (let j = 0; j < chain; j++) {
                tick(light);
                idle();
                assert.equal(hero.chain, j + 1);
            }
            tick(heavy);
            assert.equal(hero.reach, chain);
            assert.ok(hero.attack?.heavy);
            idle();
            if (chain >= 1 && chain <= 3) {
                assert.equal(hero.follow, chain + 4, `weapon ${weapon} chain ${chain}`);
                tick(heavy);
                assert.equal(hero.reach, chain + 4);
                if (chain === 3) {
                    assert.equal(hero.air, 2);
                    until(() => hero.air === 0);
                } else {
                    idle();
                }
            }
        }
    }
    assert.equal(forces.size, 5);
    setup(0);
    tick(special);
    assert.ok(hero.parryMs > 0);
    setup(1);
    tick({ ...heavy, heavyHeld: true });
    tick({ heavyHeld: true });
    assert.ok(hero.charging && hero.chargeMs > 0);
    tick();
    assert.ok(hero.attack.heavy);
    setup(2, 171);
    tick(light);
    idle();
    tick(heavy);
    idle();
    assert.ok(hero.tip);
    tick(heavy);
    assert.equal(hero.special, 3);
    setup(2);
    tick(special);
    tick(light);
    assert.equal(hero.activeGrip, 1);
    setup(3);
    hero.rage = 100;
    tick(special);
    tick(light);
    idle();
    tick(heavy);
    until(() => hero.axeLinkMs > 0);
    tick(light);
    assert.equal(hero.chain, 1);
    setup(4);
    tick(light);
    until(() => hero.impactMs > 0);
    assert.equal(battle.boss.poise, 70);
    tick(special);
    tick(heavy);
    assert.equal(hero.special, 2);
    until(() => battle.boss.poise === 0);
} finally {
    physics.free();
}

const bytes = new Uint8Array(FRAME_BYTES),
    view = createView();
let blocked = false;
const runtime = createSimulationRuntime(
    {
        publish(write) {
            write(bytes);
            readFrame(bytes, view);
        },
        emit(message) {
            if (message.weaponBlocked) {
                blocked = true;
            }
        },
        emitFrameBoundary() {},
    },
    { manual: true },
);
try {
    runtime.command({ type: 'start' });
    runtime.command({ type: 'weapon', weapon: 1 });
    runtime.command({ type: 'input', value: { ...heavy, heavyHeld: true } });
    runtime.command({ type: 'advance', ticks: 2 });
    assert.ok(view.hero.charging);
    runtime.command({ type: 'pause' });
    runtime.command({ type: 'confirm' });
    runtime.command({ type: 'advance', ticks: 1 });
    assert.ok(!view.hero.charging && !view.hero.attack);
    runtime.command({ type: 'arrange', hero: { hp: 60, stamina: 36, regenDelayMs: 1000, parryCooldownMs: 600 } });
    for (let weapon = 0; weapon < 5; weapon++) {
        runtime.command({ type: 'weapon', weapon });
        runtime.command({ type: 'advance', ticks: 1 });
        assert.equal(view.hero.weapon, weapon);
        assert.equal(view.hero.stamina, 36);
        assert.equal(view.hero.hp, 60);
        assert.equal(view.hero.parryCooldownMs, 600 - STEP_MS * (weapon + 1));
    }
    runtime.command({ type: 'input', value: light });
    runtime.command({ type: 'advance', ticks: 1 });
    runtime.command({ type: 'weapon', weapon: 2 });
    runtime.command({ type: 'advance', ticks: 1 });
    assert.ok(blocked);
    assert.equal(view.hero.weapon, 4);
    runtime.command({ type: 'leave' });
    runtime.command({ type: 'start' });
    assert.equal(view.hero.weapon, 4);
} finally {
    runtime.close();
}
console.log('Five weapons: combos, specials, hit/miss, impulses and runtime switching passed.');
