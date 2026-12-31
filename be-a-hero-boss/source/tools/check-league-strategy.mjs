import assert from 'node:assert/strict';
import { LongHorizonOutcomes } from './league-strategy.mjs';

const outcomes = new LongHorizonOutcomes();
const metrics = { bestDamageFraction: 0, kills: 0, pickups: 0, weaponForges: 0, bossDamage: 0, won: false };
const view = { id: 'a', challenge: null };
assert.deepEqual(outcomes.advance(metrics, view), [0, 0]);
metrics.bestDamageFraction = 0.5;
assert.deepEqual(outcomes.advance(metrics, view), [0.075, 0]);
metrics.bestDamageFraction = 1;
metrics.kills = 1;
metrics.pickups = 2;
metrics.weaponForges = 1;
assert.equal(outcomes.advance(metrics, view)[0], 0.925);
metrics.kills = 100;
metrics.pickups = 100;
metrics.weaponForges = 100;
assert.deepEqual(outcomes.advance(metrics, view), [0, 0]);
const rivalView = { ...view, challenge: { playerId: 'b' }, battle: { boss: { maxHp: 7200 } } };
assert.deepEqual(outcomes.advance(metrics, rivalView), [0, 0]);
const ownView = { ...rivalView, challenge: { playerId: 'a' } };
metrics.bossDamage = 3600;
assert.deepEqual(outcomes.advance(metrics, ownView), [0, 0.5]);
assert.deepEqual(outcomes.advance(metrics, view), [0, 0]);
metrics.bossDamage = 7200;
metrics.won = true;
assert.deepEqual(outcomes.advance(metrics, ownView), [0, 0.5]);
assert.deepEqual(outcomes.totals(), [1, 1]);
const unarmed = new LongHorizonOutcomes();
assert.deepEqual(
    unarmed.advance(
        { bestDamageFraction: 0, kills: 0, pickups: 0, weaponForges: 0, bossDamage: 7200, won: true },
        ownView,
    ),
    [0, 1],
);
console.log('Bounded growth and boss-progress channels; no re-entry/farming reward; barehand route independent.');

const alternate = new LongHorizonOutcomes('equipped-gear-v2');
const p = { id: 'a', place: 'village', weapon: 5, gear: { levels: {}, worn: {} } };
const gearView = { id: 'a', challenge: null, content: { world: { players: [p] } }, events: [] };
const gearMetrics = { bestDamageFraction: 1, kills: 1, pickups: 1, weaponForges: 0, bossDamage: 0, won: false };
assert.deepEqual(alternate.advance(gearMetrics, gearView), [0.6, 0]);
// Forged but not yet equipped.
p.gear.levels.stone = 0;
gearView.events = [{ id: 'a', type: 'world-gear', intent: 'forge', item: 'stone' }];
assert.deepEqual(alternate.advance(gearMetrics, gearView), [0, 0]);
p.gear.worn.soul = 'stone';
gearView.events = [{ id: 'a', type: 'world-gear', intent: 'equip', item: 'stone' }];
assert.equal(alternate.advance(gearMetrics, gearView)[0], 0.4);
assert.deepEqual(alternate.advance(gearMetrics, gearView), [0, 0]);
// No payout from re-equipping or a post-death rebuild.
p.place = 'dead';
p.gear = { levels: {}, worn: {} };
gearView.events = [{ id: 'a', type: 'world-fall' }];
assert.deepEqual(alternate.advance(gearMetrics, gearView), [0, 0]);
p.place = 'village';
p.gear = { levels: { sword: 0 }, worn: {} };
p.weapon = 0;
gearView.events = [{ id: 'a', type: 'world-gear', intent: 'forge', item: 'sword' }];
assert.deepEqual(alternate.advance(gearMetrics, gearView), [0, 0]);
// Rival forge or equip by itself must not count.
const other = new LongHorizonOutcomes('equipped-gear-v2');
gearView.events = [{ id: 'b', type: 'world-gear', intent: 'forge', item: 'sword' }];
assert.deepEqual(other.advance(gearMetrics, gearView), [0.6, 0]);
gearView.events = [{ id: 'a', type: 'world-gear', intent: 'equip', item: 'sword' }];
assert.deepEqual(other.advance(gearMetrics, gearView), [0, 0]);
gearView.events = [{ id: 'a', type: 'world-gear', intent: 'forge', item: 'sword' }];
assert.equal(other.advance(gearMetrics, gearView)[0], 0.4);
const lost = new LongHorizonOutcomes('equipped-gear-v2');
p.weapon = 5;
gearView.events = [{ id: 'a', type: 'world-gear', intent: 'forge', item: 'sword' }];
assert.deepEqual(lost.advance(gearMetrics, gearView), [0.6, 0]);
p.place = 'dead';
p.gear = { levels: {}, worn: {} };
gearView.events = [{ id: 'a', type: 'world-fall' }];
assert.deepEqual(lost.advance(gearMetrics, gearView), [0, 0]);
p.place = 'village';
p.gear.levels.sword = 0;
p.weapon = 0;
gearView.events = [{ id: 'a', type: 'world-gear', intent: 'equip', item: 'sword' }];
assert.deepEqual(lost.advance(gearMetrics, gearView), [0, 0]);
const noGear = new LongHorizonOutcomes('equipped-gear-v2');
gearView.events = [];
assert.deepEqual(
    noGear.advance(
        { bestDamageFraction: 0, kills: 0, pickups: 0, weaponForges: 0, bossDamage: 7200, won: true },
        { ...gearView, challenge: { playerId: 'a' }, battle: { boss: { maxHp: 7200 } } },
    ),
    [0, 1],
);
console.log(
    'Equipped-gear objective is one-shot, own and actual; weapon/soulstone/re-equip/death/barehand checks passed.',
);
