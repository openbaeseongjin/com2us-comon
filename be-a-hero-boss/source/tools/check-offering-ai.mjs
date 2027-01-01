import { atCastleGate } from './fixtures/castle.mjs';
import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { bossDecision } from '../src/sim/boss-ai.js';
import { createBattle } from '../src/sim/core.js';
import { emptyOfferings } from '../src/sim/offerings.js';
import { createShadow, shadowHeavyPattern } from '../src/sim/shadow-combat.js';
import { shadowDecision } from '../src/sim/shadow-ai.js';
import { offeringFor } from '../src/sim/village-ai.js';

const game = createSessionHost({
    matchId: 'altar-route',
    seats: ['challenger', 'donor', 'c', 'd'].map((id, i) => ({ id, source: i === 1 ? 'ai' : 'local' })),
});
const view = () => game.snapshot('donor').snapshot;
const player = () => view().content.world.players[1];
function waitForOffer() {
    for (let i = 0; i < 140; i++) {
        const previous = player().altarTicks;
        game.step();
        const p = player();
        assert.equal(p.weapon, 0);
        assert.equal(p.gear.levels.sword, 0);
        if (p.gear.levels.spear === -1) {
            assert.equal(previous, 14);
            assert.equal(view().walk.nearby, 'altar');
            assert.equal(view().content.world.offerings.special, 'spear');
            assert.equal(view().arena.offerings.special, 'spear');
            return;
        }
    }
    assert.fail('Donor did not reach the altar from ' + JSON.stringify(view().walk));
}
try {
    const base = game.save();
    base.match.tick = 400;
    const donor = base.match.content.world.players[1];
    donor.gear.levels.sword = 0;
    donor.weapon = 0;
    game.load(base);
    atCastleGate(game, ['challenger']);
    game.step();
    game.control('challenger', { type: 'arrange', boss: { hp: 4400, timerMs: 60000, durationMs: 60000 } });
    assert.ok(!offeringFor(view(), player()), 'keep the only weapon');
    const prepared = game.save();
    prepared.match.content.world.players[1].gear.levels.spear = 1;
    for (const [x, y] of [
        [560, 576],
        [670, 236],
        [450, 236],
        [560, 83],
    ]) {
        Object.assign(prepared.match.slots[1].actor.navigation.at, { x, y });
        game.load(prepared);
        waitForOffer();
    }
    game.load(prepared);
    while (!player().altarTicks && game.tick < 510) {
        game.step();
    }
    const half = game.save();
    waitForOffer();
    const result = game.save();
    game.load(half);
    waitForOffer();
    assert.deepEqual(game.save(), result, 'a restored hold has no private AI timer');
    game.load(prepared);
    game.control('challenger', { type: 'arrange', hero: { hp: 10 } });
    assert.ok(!offeringFor(view(), player()), 'save gear against a weakened challenger');
} finally {
    game.close();
}

const battle = createBattle();
const { hero, boss } = battle;
const decide = () => bossDecision(3, { battle, hitStopMs: 0 });
Object.assign(hero, { x: 560, y: 380, weapon: 2 });
Object.assign(boss, { x: 560, y: 300, angle: Math.PI / 2, shieldMs: 2000 });
assert.ok(Math.abs(decide().moveX) > 0.9, 'circle past the shield');
Object.assign(boss, { state: 'windup', pattern: 'cleave', shieldMs: 0, timerMs: 50, variantId: 1, second: 1 });
assert.ok(decide().dodge, 'dodge a second cleave');
Object.assign(boss, { variantId: 2, second: 0, timerMs: 150 });
assert.ok(decide().jump, 'jump over a spin');
Object.assign(boss, { pattern: 'wave', variantId: 3, second: 1 });
assert.ok(decide().jump, 'jump over an aftershock');
Object.assign(boss, { pattern: 'rush', variantId: 4, second: 0, timerMs: 50 });
assert.ok(decide().dodge && Math.abs(decide().moveX) > 0.9, 'dodge across the spear thrust');

const s = createShadow(battle, 'donor', 1, 20);
battle.shadows.push(s);
Object.assign(boss, { state: 'idle', timerMs: 800 });
Object.assign(s, { spawning: false, x: 560, y: -20, angle: Math.PI / 2 });
const content = { world: { tick: 35, players: [{}, { place: 'shadow', id: 'donor' }] } };
const command = () => shadowDecision(1, { arena: battle, challenge: { id: 1 }, content }).value;
battle.offerings = { ...emptyOfferings(), special: 'spear', normal: 'axe', heavy: 'hammer' };
assert.equal(shadowHeavyPattern(s, hero), 'rush');
assert.ok(command().heavyPressed, 'use the longer shieldless rush');
Object.assign(s, { state: 'windup', timerMs: 50, pattern: 'rush', variantId: 4 });
assert.ok(decide().dodge);
Object.assign(s, { y: 430, pattern: 'cleave', variantId: 2, timerMs: 150 });
assert.ok(decide().jump, 'spinning attacks reach behind a shadow');
Object.assign(s, { pattern: 'wave', variantId: 3, second: 1, originX: 560, originY: 430 });
assert.ok(decide().jump);
Object.assign(s, { state: 'idle', pattern: 'cleave', variantId: 0, second: 0 });
assert.ok(command().heavyPressed);
battle.offerings.special = 'sword';
hero.charging = 1;
assert.equal(shadowHeavyPattern(s, hero), 'smash');
assert.ok(command().heavyPressed, 'at close range use the slam, even with a shield');
s.y = hero.y - 400;
assert.equal(shadowHeavyPattern(s, hero), 'rush');
assert.ok(command().heavyPressed, 'use the shield rush against a distant challenger');
console.log('Offering AI: routes, hold rollback, threat, spare weapons, stance and combined telegraphs passed.');
