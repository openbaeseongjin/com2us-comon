import assert from 'node:assert/strict';
import { ContentSpace as Space } from '../src/sim/policy/content-space.js';
import { WorldPolicySpace, INTENT } from '../src/sim/policy/world-space.js';
import { createSessionHost } from '../src/session/inputs.js';
import { createMatch } from '../src/sim/match.js';
import { createShadow } from '../src/sim/shadow-combat.js';
import { soloSeats } from '../src/session/roster.js';

const field = (name) => Space.featureIds.indexOf(name);
const selfField = (name) => Space.selfFeatureIds.indexOf(name);
const token = (o, key) => {
    const i = o.keys.indexOf(key);
    assert.ok(i >= 0, key);
    return o.tokens.subarray(i * Space.tokenWidth, (i + 1) * Space.tokenWidth);
};
const linksOf = (o, key) => {
    const i = o.keys.indexOf(key);
    assert.ok(i >= 0, key);
    return Array.from(o.links.subarray(i * 2, i * 2 + 2), (n) => (n < 0 ? null : o.keys[n]));
};
const item = (id, slot, stat, values, craft, costs = []) => ({ id, slot, stat, values, craft, costs });
const catalog = {
    items: [
        item('sword', 'weapon', 'power', [3, 9], { ore: 2 }, [{ wood: 1 }]),
        item('cap', 'head', 'guard', [4, 7], { wood: 2 }, [{ ore: 2 }]),
    ],
    materials: { ore: {}, wood: {} },
    slots: { weapon: 'weapon', head: 'head' },
    stats: { power: 3, guard: 0 },
    abilities: [{ id: 'swing', role: 'damage', damage: 8, range: 80, ownerKey: 'item:sword' }],
    landmarks: [{ key: 'village:smith', dx: 22, dy: 14, enabled: true }],
};
const inventory = { levels: { sword: 0, cap: -1 }, bag: { ore: 2, wood: 1 }, equippedBySlot: { weapon: 'sword' } };
const base = Space.describeCatalog(catalog, inventory);
const reversed = {
    ...catalog,
    items: [...catalog.items].reverse(),
    materials: { wood: {}, ore: {} },
    slots: { head: 'head', weapon: 'weapon' },
    stats: { guard: 0, power: 3 },
    abilities: [...catalog.abilities].reverse(),
    landmarks: [...catalog.landmarks].reverse(),
};
assert.deepEqual(
    Space.describeCatalog(reversed, inventory),
    base,
    'catalog declaration order cannot change rows or pointers',
);
assert.equal(new Set(Space.featureIds).size, Space.tokenWidth);
assert.equal(new Set(Space.selfFeatureIds).size, Space.selfCount);
const expanded = {
    ...catalog,
    items: [item('amulet', 'belt', 'shieldRate', [10, 20], { crystal: 5 }, [{ ore: 4 }]), ...catalog.items],
    materials: { crystal: {}, ...catalog.materials },
    slots: { belt: 'belt', ...catalog.slots },
    stats: { shieldRate: { value: 0, role: 'defense' }, ...catalog.stats },
    abilities: [
        { id: 'blink', role: 'movement', range: 200, cooldownMs: 550, ownerKey: 'item:amulet' },
        ...catalog.abilities,
    ],
    landmarks: [{ key: 'village:new-portal', dx: 44, dy: 20, enabled: true }, ...catalog.landmarks],
};
const plus = Space.describeCatalog(expanded, { ...inventory, bag: { ...inventory.bag, crystal: 2 } });
assert.ok(plus.keys.length > base.keys.length);
assert.equal(plus.tokens.length, plus.keys.length * Space.tokenWidth);
assert.notEqual(plus.keys.indexOf('item:sword'), base.keys.indexOf('item:sword'), 'pointer index may change');
for (const key of base.keys) {
    assert.deepEqual(token(base, key), token(plus, key), 'old semantic token unchanged: ' + key);
    assert.deepEqual(linksOf(base, key), linksOf(plus, key), 'old relation unchanged: ' + key);
}
assert.deepEqual(linksOf(plus, 'cost:amulet:crystal'), ['item:amulet', 'resource:crystal']);
assert.deepEqual(linksOf(plus, 'effect:amulet:shieldRate'), ['item:amulet', 'stat:shieldRate']);
assert.equal(token(plus, 'effect:amulet:shieldRate')[field('role:defense')], 1);
assert.deepEqual(linksOf(plus, 'ability:blink'), ['item:amulet', null]);
assert.equal(token(plus, 'cost:amulet:crystal')[field('shortage')], Math.fround(3 / 64));
const tuned = structuredClone(expanded);
tuned.items[0].values = [15, 25];
const changed = Space.describeCatalog(tuned, {
    ...inventory,
    levels: { ...inventory.levels, amulet: 0 },
    bag: { ...inventory.bag, crystal: 2 },
});
assert.equal(token(changed, 'item:amulet')[field('currentValue')], Math.fround(15 / 100));
assert.equal(token(changed, 'effect:amulet:shieldRate')[field('nextValue')], Math.fround(25 / 100));
const removed = Space.describeCatalog(
    { ...catalog, items: [catalog.items[0]], slots: { weapon: 'weapon' } },
    inventory,
);
assert.ok(!removed.keys.includes('item:cap'));
assert.ok(!removed.keys.includes('effect:cap:guard'));
assert.deepEqual(token(removed, 'item:sword'), token(base, 'item:sword'));
assert.deepEqual(linksOf(removed, 'item:sword'), linksOf(base, 'item:sword'));
const expandedItems = Space.describeCatalog(
    {
        ...expanded,
        items: [
            ...expanded.items,
            ...Array.from({ length: 20 }, (_, i) => item('extra-' + i, 'head', 'guard', [2], { ore: 1 })),
        ],
    },
    inventory,
);
assert.equal(expandedItems.keys.filter((k) => k.startsWith('item:')).length, 23);
assert.throws(
    () => Space.describeCatalog({ ...catalog, items: [...catalog.items, catalog.items[0]] }, inventory),
    /Duplicate/,
);
assert.equal(Space.tokenWidth, 96);
assert.equal(Space.selfCount, 68);
console.log('Catalog insertion/removal/reorder/stat changes preserve model geometry and semantic relation keys.');

const seats = soloSeats('content-space').map((s) => ({ ...s, source: 'local' }));
const ids = seats.map((s) => s.id);
const validator = createMatch({ matchId: 'content-schema', ids });
const open = (matchId) => createSessionHost({ matchId, seats });
const validate = (v, memory = {}) => {
    const { observation: obs, rows } = Space.prepare(v, v.state, memory);
    assert.deepEqual(Space.observe(v, v.state, memory), obs);
    assert.deepEqual(Space.choices(v, v.state, obs), rows);
    const existing = WorldPolicySpace.choices(v, v.state, WorldPolicySpace.spatial(v));
    assert.equal(obs.self.length, 68);
    assert.equal(obs.tokens.length, obs.keys.length * 96);
    assert.equal(obs.links.length, obs.keys.length * 2);
    assert.equal(obs.mask.length, obs.keys.length);
    assert.ok(obs.tokens.every(Number.isFinite) && obs.self.every(Number.isFinite));
    const signature = (row) =>
        JSON.stringify([
            row.intent ?? row.factors[0],
            row.targetKey,
            row.direction ?? row.factors[2],
            row.variant ?? row.factors[5],
            row.durationTicks,
            row.command,
        ]);
    const rowSignatures = new Set(rows.map(signature));
    assert.ok(
        existing.every((row) => rowSignatures.has(signature(row))),
        'all curated authority decisions remain reachable',
    );
    for (const row of rows) {
        assert.equal(obs.keys[row.targetIndex], row.targetKey);
        if (row.abilityIndex >= 0) {
            assert.equal(obs.keys[row.abilityIndex], row.abilityKey);
        }
        if (row.command) {
            assert.ok(validator.accepts(row.command));
        }

        assert.notEqual(row.command?.type, 'challenge');
    }
    for (const key of obs.keys) {
        assert.equal(token(obs, key)[field('spatial:visibleKind')], 0, 'no catalog ordinal in any row');
    }
    return { obs, rows };
};
function enter(game, targetKey, place) {
    for (let n = 0; n < 300; n++) {
        const v = game.snapshot(ids[0]).snapshot;
        if (v.content.world.players[0].place === place) {
            return v;
        }
        const row = Space.choices(v, v.state).find((r) => r.intent === INTENT.travel && r.targetKey === targetKey);
        assert.ok(row);
        assert.ok(game.send('local', v.id, row.command));
        game.step();
    }
    throw new Error('Gate not entered');
}
const game = open('content-field');
const castleGame = open('content-boss');
try {
    const town = game.snapshot(ids[0]).snapshot;
    assert.ok(validate(town).rows.some((r) => r.targetKey === 'village:smith'));
    const fieldView = enter(game, 'village:forest', 'field');
    validate(fieldView);
    const h = fieldView.content.world.players[0].battle.hero;
    const world = fieldView.content.world;
    Object.assign(h, { x: 560, y: 1350 });
    const wolf = world.hunt.monsters.find((m) => m.kind === 'wolf');
    world.hunt.monsters = [{ ...wolf, x: h.x, y: h.y - 80, hp: 200, state: 'idle' }];
    world.hunt.drops = Array.from({ length: 54 }, (_, i) => ({
        id: 500 + i,
        x: h.x + i,
        y: h.y - 40,
        z: 0,
        item: i % 2 ? 'fang' : 'shard',
    }));
    const dense = validate(fieldView);
    assert.equal(
        dense.obs.keys.filter((k) => k.startsWith('drop:')).length,
        54,
        'ragged descriptors preserve all visible drops',
    );
    assert.equal(new Set(dense.rows.filter((r) => r.intent === INTENT.pickup).map((r) => r.targetKey)).size, 54);
    assert.ok(dense.rows.some((r) => r.targetKey === 'drop:553' && r.intent === INTENT.pickup));
    assert.deepEqual(linksOf(dense.obs, 'monster:' + wolf.id), [null, 'resource:fang']);
    assert.deepEqual(linksOf(dense.obs, 'drop:500'), [null, 'resource:shard']);
    assert.ok(dense.rows.some((r) => r.targetKey === 'monster:' + wolf.id && r.abilityKey === 'ability:light'));
    const origCore = dense.obs.self;
    h.recoveryMs = 450;
    h.parryRecoveryMs = 300;
    h.chain = 2;
    h.follow = 5;
    h.dodgeCooldownMs = 1000;
    const recovered = validate(fieldView).obs;
    for (const [key, value] of [
        ['recovery', 0.45],
        ['parryRecovery', 0.3],
        ['chain', 0.5],
        ['follow', 5 / 7],
        ['dodgeCooldown', 1],
    ]) {
        assert.equal(recovered.self[selfField(key)], Math.fround(value));
        assert.notEqual(recovered.self[selfField(key)], origCore[selfField(key)]);
    }
    world.hunt.regions.forest.level = 6;
    const level = validate(fieldView).obs;
    assert.equal(token(level, 'region:forest')[field('level')], 1);
    const memory = { regionMemoryById: { ruins: { level: 4, lastSeenTick: world.tick - 20 } } };
    const remembered = validate(fieldView, memory).obs;
    assert.equal(token(remembered, 'region:ruins')[field('level')], Math.fround(4 / 6));
    assert.equal(token(remembered, 'region:ruins')[field('duration')], Math.fround(20 / 1200));
    world.hunt.monsters[0].y = h.y - 300;
    world.hunt.drops = [{ id: 500, x: h.x, y: h.y - 280, item: 'fang' }];
    const hidden = structuredClone(fieldView);
    Object.assign(hidden.content.world.hunt.monsters[0], { kind: 'ember', hp: 10, pattern: 'smash', timerMs: 200 });
    hidden.content.world.hunt.drops[0].item = 'heart';
    hidden.content.world.hunt.regions.ruins.level = 6;
    const publicA = validate(fieldView).obs;
    const publicB = validate(hidden).obs;
    assert.deepEqual(publicA, publicB, 'hidden type/health/other-region level do not alias exposed semantics');
    assert.deepEqual(linksOf(publicA, 'monster:' + wolf.id), [null, null]);
    assert.deepEqual(linksOf(publicA, 'drop:500'), [null, null]);

    const castle = enter(castleGame, 'village:boss', 'castle');
    const s = createShadow(castle.battle, ids[1], 1, castle.tick);
    Object.assign(s, { spawning: true, x: castle.battle.hero.x + 200 });
    castle.battle.shadows.push(s);
    const distant = validate(castle).obs;
    Object.assign(s, {
        spawning: false,
        x: castle.battle.hero.x + 40,
        y: castle.battle.hero.y,
        state: 'windup',
        timerMs: 50,
    });
    const threatened = validate(castle).obs;
    assert.notDeepEqual(token(distant, 'shadow:' + ids[1]), token(threatened, 'shadow:' + ids[1]));
    castle.content.world.offerings.special = 'sword';
    const offered = validate(castle).obs;
    assert.deepEqual(linksOf(offered, 'offering-slot:special'), [null, 'item:sword']);
    console.log(
        'Actual V3.1 command mapping, all public descriptors, no hidden catalog ordinals, cooldown/region/shadow aliases passed.',
    );
} finally {
    game.close();
    castleGame.close();
    validator.close();
}
