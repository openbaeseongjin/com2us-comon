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
