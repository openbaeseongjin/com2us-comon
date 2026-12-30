import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { ITEMS } from '../src/sim/gear.js';
import { ContentPolicyController as Controller } from '../src/sim/policy/content-controller.js';
import { ContentSpace as Space } from '../src/sim/policy/content-space.js';
import { ContentPolicy as Policy } from '../src/sim/policy/content-policy.js';

const seats = [...'abcd'].map((id) => ({ id, source: 'ai' }));
const game = createSessionHost({ matchId: 'item-observation', seats });
const view = game.snapshot('a').snapshot;
game.close();
// Perception-only fixture. No fabricated states or labels enter a rollout.
Object.assign(view.walk, { nearby: 'smith', walk: false });
Object.assign(view.content.world.players[0].bag, { fang: 8, shard: 8, heart: 2 });
const weapons = ITEMS.filter((item) => item.slot === 'weapon');
const keys = weapons.map((item) => 'item:' + item.id);
function token(obs, key) {
    const start = obs.keys.indexOf(key) * Space.tokenWidth;
    assert.ok(start >= 0);
    return obs.tokens.slice(start, start + Space.tokenWidth);
}
function scores(policy, obs, rows) {
    const choices = rows.filter((row) => row.command?.intent === 'forge' && keys.includes(row.targetKey));
    assert.equal(choices.length, keys.length);
    const pointer = policy.evaluate(policy.forward(obs), rows, Policy.factors(choices[0])).scores[1];
    return keys.map((key) => pointer.logits[pointer.keys.indexOf(key)]);
}
for (const seed of [11, 23, 47]) {
    const data = Controller.createModel({ seed });
    const policy = Policy.from(data.policy);
    const old = new Controller(data);
    const current = new Controller({ ...data, itemStats: true });
    const legacy = old.trace(0, view, 'title', old.initial());
    const next = current.trace(0, view, 'title', current.initial());
    assert.deepEqual(legacy.observation, Space.observe(view, 'title', old.initial()));
    assert.deepEqual(next.observation, current.observe(view, 'title', current.initial()));
    assert.deepEqual(legacy.rows, next.rows);
    assert.notEqual(current.identity, old.identity);
    const prior = scores(policy, legacy.observation, legacy.rows);
    const after = scores(policy, next.observation, next.rows);
    assert.equal(new Set(prior).size, 1);
    assert.ok(after.every(Number.isFinite));
    assert.equal(new Set(after).size, keys.length);
    console.log({ seed, keys, prior, after });
}
const sword = weapons.find((item) => item.id === 'sword');
const renamed = { ...sword, id: 'renamed' };
const inventory = { bag: { fang: 1 } };
const catalog = { items: [renamed, sword] };
const descriptors = Space.describeCatalog(catalog, inventory, true);
const row = token(descriptors, 'item:sword');
assert.deepEqual(row, token(descriptors, 'item:renamed'));
assert.equal(row[Space.featureIds.indexOf('requirement')], 2 / 64);
assert.equal(row[Space.featureIds.indexOf('shortage')], 1 / 64);
assert.ok(row[Space.featureIds.indexOf('damage')] > 0);
assert.deepEqual(descriptors, Space.describeCatalog({ items: [sword, renamed] }, inventory, true));
