import { atCastleGate } from './fixtures/castle.mjs';
import assert from 'node:assert/strict';
import { createBattle, equip, stepBattle } from '../src/sim/core.js';
import { createPhysics } from '../src/sim/physics.js';
import { createMatch } from '../src/sim/match.js';
import { ITEMS } from '../src/sim/gear.js';
import { FRAME_BYTES, readFrame, createView, STEP_MS } from '../src/sim/frame.js';

const physics = createPhysics();
let battle, hero;
const light = { attackPressed: true },
    heavy = { heavyPressed: true },
    special = { parryPressed: true };
function setup(weapon, gap = 41) {
    battle = createBattle();
    hero = equip(battle.hero, weapon);
    hero.y = battle.boss.y + battle.boss.radius + gap;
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
        setup(weapon, 252);
        tick(light);
        idle();
        assert.equal(battle.damageDealt, 0);
        assert.equal(hero.contactMs, 0);
        assert.equal(battle.boss.pushY, 0);
        setup(weapon);
        tick(light);
        until(() => hero.contactMs > 0);
        assert.ok(hero.contactForce > 0 && hero.contactForce <= 1);
        assert.ok(battle.boss.rigImpulseZ < 0);
        assert.equal(battle.boss.reaction, 0, 'normal contact must not interrupt the guardian');
        forces.add(battle.boss.rigImpulseZ);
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
    // The target is held in place, so test the tip on actual weapon
    // contact instead of counting on a fixed approach during the opener.
    setup(2, 138);
    tick(light);
    idle();
    tick(heavy);
    idle();
    assert.equal(battle.damageDealt, 0);
    assert.equal(hero.tip, 0);
    setup(2, 109);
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
    battle.boss.poise = 100; // Target the hammer break combo, not the overall guardian tuning.
    tick(light);
    until(() => hero.impactMs > 0);
    assert.equal(battle.boss.poise, 58);
    tick(special);
    tick(heavy);
    assert.equal(hero.special, 2);
    until(() => battle.boss.poise === 0);
} finally {
    physics.free();
}

const bytes = new Uint8Array(FRAME_BYTES),
    view = createView();
const game = createMatch({
    ids: ['a', 'b', 'c', 'd'],
    matchId: 'swap',
    output: (id) =>
        id === 'a'
            ? {
                  publish(write) {
                      write(bytes);
                      readFrame(bytes, view);
                  },
                  emit() {},
                  emitFrameBoundary() {},
              }
            : undefined,
});
const initial = game.save();
const p = initial.content.world.players[0];
for (const item of ITEMS.filter((i) => i.slot === 'weapon')) {
    p.gear.levels[item.id] = 0;
}
game.load(initial);
const host = (command) => game.host('a', command);
function advance(...actions) {
    game.stepInputs(new Map([['a', actions]]));
    game.present('a', game.tick * STEP_MS);
}
try {
    advance({ type: 'world', intent: 'equip', item: 'greatsword', level: 0 });
    atCastleGate(game, ['a']);
    advance();
    advance({ type: 'input', value: { ...heavy, heavyHeld: true } });
    advance();
    assert.ok(view.hero.charging);
    host({ type: 'pause' });
    host({ type: 'confirm' });
    advance();
    assert.ok(!view.hero.charging && !view.hero.attack);
    host({ type: 'arrange', hero: { hp: 60, stamina: 36, regenDelayMs: 1000, parryCooldownMs: 600 } });
    for (let weapon = 0; weapon <= 5; weapon++) {
        assert.equal(game.accepts({ type: 'weapon', weapon }), false);
        advance({ type: 'weapon', weapon });
        assert.equal(view.hero.weapon, 1);
        assert.equal(view.hero.stamina, 36);
        assert.equal(view.hero.hp, 60);
        assert.equal(view.hero.parryCooldownMs, 600 - STEP_MS * (weapon + 1));
    }
    advance({ type: 'input', value: light });
    advance({ type: 'world', intent: 'equip', item: 'spear', level: 0 });
    assert.equal(view.hero.weapon, 1);
    host({ type: 'leave' });
    atCastleGate(game, ['a']);
    advance();
    assert.equal(view.hero.weapon, 1);
} finally {
    game.close();
}
console.log(
    'Five crafted weapons: combos, specials, hit/miss, impulses and persistent equipped weapon and rejected combat switching passed.',
);
