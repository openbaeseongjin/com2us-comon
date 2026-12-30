import assert from 'node:assert/strict';
import { WorldPolicySpace as Space, INTENT } from '../src/sim/policy/world-space.js';
import { PolicySpace } from '../src/sim/policy/space.js';
import { createSessionHost } from '../src/session/inputs.js';
import { createMatch } from '../src/sim/match.js';
import { createShadow } from '../src/sim/shadow-combat.js';
import { soloSeats } from '../src/session/roster.js';
import { ITEMS } from '../src/sim/gear.js';

const seats = soloSeats('world-policy-v3').map((s) => ({ ...s, source: 'local' }));
const ids = seats.map((s) => s.id);
const validator = createMatch({ matchId: 'validate-world-policy-v3', ids });
const session = (matchId) => createSessionHost({ matchId, seats });

function validate(v, memory = null) {
    const observation = Space.observe(v, v.state, memory);
    const rows = Space.choices(v, v.state, observation);
    assert.equal(observation.self.length, 142);
    assert.equal(observation.entities.length, 24 * 40);
    assert.equal(observation.mask.length, 24);
    assert.equal(observation.keys.length, 24);
    assert.ok(observation.self.every(Number.isFinite) && observation.entities.every(Number.isFinite));
    assert.ok(rows.length > 0);
    assert.equal(new Set(rows.map((r) => r.factors.join(','))).size, rows.length);
    for (const row of rows) {
        assert.equal(row.factors.length, 6);
        assert.ok(row.factors.every((n, i) => Number.isInteger(n) && n >= 0 && n < Space.factorSizes[i]));
        assert.ok(row.targetKey);
        assert.ok([1, 4, 8].includes(row.durationTicks));
        if (row.entity !== undefined) {
            assert.equal(row.targetKey, observation.keys[row.entity]);
            assert.ok(observation.mask[row.entity]);
        }
        if (row.command) {
            assert.ok(validator.accepts(row.command), JSON.stringify(row.command));
            assert.notEqual(row.command.type, 'challenge');
            if (row.durationTicks > 1 && row.factors[0] === INTENT.combat) {
                assert.equal(row.factors[3], 0, 'held macro must not repeat edge input');
            }
        }
    }
    assert.deepEqual(Space.observe(v, v.state, memory), observation);
    assert.deepEqual(Space.choices(v, v.state, observation), rows);
    return { observation, rows };
}
const rowOf = (rows, intent, targetKey = null) =>
    rows.find((r) => r.factors[0] === intent && (targetKey === null || r.targetKey === targetKey));

function enter(game, targetKey, expected) {
    for (let t = 0; t < 300; t++) {
        const v = game.snapshot(ids[0]).snapshot;
        const p = v.content.world.players[0];
        if (p.place === expected) {
            return v;
        }
        const row = rowOf(Space.choices(v, v.state), INTENT.travel, targetKey);
        assert.ok(row);
        assert.ok(game.send('local', v.id, row.command));
        game.step();
    }
    throw new Error('Gate did not admit ' + expected);
}

const fieldGame = session('world-space-field');
const bossGame = session('world-space-boss');
try {
    const town = fieldGame.snapshot(ids[0]).snapshot;
    validate(town);
    const field = enter(fieldGame, 'village:forest', 'field');
    validate(field);
    const h = field.content.world.players[0].battle.hero;
    h.x = 560;
    h.y = 1350;
    const world = field.content.world;
    const mob = world.hunt.monsters.find((m) => m.kind === 'wolf');
    world.hunt.monsters = [{ ...mob, x: h.x + 40, y: h.y - 100, hp: 200 }];
    world.hunt.drops = [{ id: 22, x: h.x, y: h.y - 80, item: 'fang' }];
    const { observation, rows } = validate(field);
    assert.ok(rows.some((r) => r.factors[0] === INTENT.hunt && r.targetKey === 'monster:' + mob.id));
    assert.ok(rows.some((r) => r.factors[0] === INTENT.pickup && r.targetKey === 'drop:22'));
    const buttons = rows.filter(
        (r) => r.factors[0] === INTENT.combat && r.entity !== undefined && r.durationTicks === 1,
    );
    assert.equal(new Set(buttons.map((r) => r.factors[2])).size, 9);
    assert.equal(new Set(buttons.map((r) => r.factors[3])).size, 7);
    assert.ok(rows.some((r) => r.factors[0] === INTENT.variant && r.factors[5] === 3));
    const regionLevel = world.hunt.regions.forest.level;
    world.hunt.regions.forest.level = regionLevel === 6 ? 1 : 6;
    assert.notDeepEqual(Space.observe(field, field.state).self, observation.self, 'region level visible in UI');
    const memory = { lastFactors: buttons[0].factors, remaining: 4 };
    assert.notDeepEqual(Space.observe(field, field.state, memory).self, Space.observe(field, field.state).self);

    world.hunt.monsters[0].y = h.y - 300;
    world.hunt.drops[0].y = h.y - 280;
    const hidden = structuredClone(field);
    Object.assign(hidden.content.world.hunt.monsters[0], {
        kind: 'ember',
        hp: 5,
        maxHp: 400,
        pattern: 'smash',
        state: 'idle',
        timerMs: 50,
    });
    hidden.content.world.hunt.drops[0].item = 'heart';
    const generic = validate(field);
    const generic2 = validate(hidden);
    assert.deepEqual(generic.observation, generic2.observation, 'generic markers have no hidden material or HP');
    assert.deepEqual(generic.rows, generic2.rows, 'hidden types do not change legal commands');
    assert.ok(generic.rows.some((r) => r.factors[0] === INTENT.hunt));
    h.x = 470;
    h.y = 550;
    Object.assign(world.hunt.monsters[0], { x: 670, y: 550 });
    Object.assign(world.hunt.drops[0], { x: 670, y: 550 });
    const wall = validate(field).observation;
    const index = wall.keys.indexOf('monster:' + mob.id);
    assert.equal(wall.entities[index * 40 + 8], 0, 'wall occludes local classification');

    // Structural-capacity fixture: nine monster spawns and all three rivals
    // simultaneously local, alongside >6 material drops. No threat truncation.
    const dense = structuredClone(field);
    const denseWorld = dense.content.world;
    const denseHero = denseWorld.players[0].battle.hero;
    Object.assign(denseHero, { x: 560, y: 1350 });
    denseWorld.hunt.monsters = Array.from({ length: 9 }, (_, i) => ({
        ...mob,
        id: 'capacity-' + i,
        x: denseHero.x - 40 + i * 10,
        y: denseHero.y - 80,
        hp: 200,
        state: 'windup',
        timerMs: 50,
    }));
    for (const [i, rival] of denseWorld.players.slice(1).entries()) {
        rival.place = 'field';
        rival.battle = { hero: { ...denseHero, x: denseHero.x + i * 15, y: denseHero.y + 30 } };
    }
    denseWorld.hunt.drops = [10, 20, 30, 40, 50, 70, 110, 180, 90].map((dx, i) => ({
        id: 100 + i,
        x: denseHero.x + dx,
        y: denseHero.y,
        z: i === 0 ? 2 : 0,
        item: i === 6 ? 'shard' : i === 7 ? 'heart' : 'fang',
    }));
    const capacity = validate(dense);
    assert.equal(capacity.observation.keys.filter((k) => k?.startsWith('monster:')).length, 9);
    assert.equal(capacity.observation.keys.filter((k) => k?.startsWith('hero:')).length, 3);
    const lootKeys = capacity.observation.keys.filter((k) => k?.startsWith('drop:'));
    assert.equal(lootKeys.length, 6);
    for (const id of [100, 101, 102, 103, 106, 107]) {
        assert.ok(lootKeys.includes('drop:' + id), 'typed or reachable representative ' + id);
    }
    assert.ok(!lootKeys.includes('drop:108'));
    for (const key of capacity.observation.keys.filter((k) => k?.startsWith('monster:'))) {
        assert.ok(capacity.rows.some((r) => r.targetKey === key && r.factors[0] === INTENT.combat));
    }
    assert.deepEqual(Array.from(capacity.observation.self.slice(128, 134)), [1, 9 / 64, 1, 0, 0, 0]);
    assert.deepEqual(Array.from(capacity.observation.self.slice(138, 142)), [7 / 64, 1 / 64, 1 / 64, 3 / 64]);

    // Generic remote minimap markers and density by region: actual position,
    // not species, item material, hidden HP or opposite-region level.
    const remote = structuredClone(dense);
    const remoteWorld = remote.content.world;
    remoteWorld.hunt.monsters = [
        { ...mob, id: 'remote-f', x: 560, y: 100, hp: 200, state: 'idle' },
        { ...mob, id: 'remote-r', x: 1600, y: 1300, hp: 200, state: 'idle' },
    ];
    remoteWorld.hunt.drops = [
        { id: 201, x: 560, y: 100, item: 'fang' },
        { id: 202, x: 1600, y: 1300, item: 'heart' },
    ];
    Object.assign(remoteWorld.players[1].battle.hero, { x: 560, y: 100 });
    Object.assign(remoteWorld.players[2].battle.hero, { x: 1600, y: 1300 });
    remoteWorld.players[3].place = 'village';
    const remoteObs = validate(remote).observation;
    assert.equal(
        remoteObs.mask.reduce((sum, n) => sum + n, 0),
        6,
    );
    assert.deepEqual(Array.from(remoteObs.self.slice(128, 134)), [
        Math.fround(1 / 9),
        1 / 64,
        Math.fround(1 / 3),
        Math.fround(1 / 9),
        1 / 64,
        Math.fround(1 / 3),
    ]);
    const unknown = structuredClone(remote);
    unknown.content.world.hunt.regions.ruins.level = remoteWorld.hunt.regions.ruins.level === 6 ? 1 : 6;
    Object.assign(unknown.content.world.hunt.monsters[1], { kind: 'ember', hp: 10, pattern: 'smash' });
    unknown.content.world.hunt.drops[1].item = 'shard';
    const unseen = validate(unknown).observation;
    assert.deepEqual(remoteObs, unseen, 'remote density and unknown level never reveal hidden data');
    assert.equal(remoteObs.self[136], 0);
    assert.equal(remoteObs.self[137], 1);
    const tick = remoteWorld.tick;
    const previous = { regionMemory: [null, { level: 4, lastSeenTick: tick - 20 }] };
    const known = validate(remote, previous).observation;
    assert.equal(known.self[136], Math.fround(4 / 6));
    assert.equal(known.self[137], Math.fround(20 / 1200));
    assert.deepEqual(previous, { regionMemory: [null, { level: 4, lastSeenTick: tick - 20 }] });
    remoteWorld.tick += 2000;
    assert.equal(
        validate(remote, previous).observation.self[137],
        1,
        'last-known region age saturates, no oracle refresh',
    );
    assert.equal(validate(remote, previous).observation.self[136], Math.fround(4 / 6));

    // Physical north gate: no raw challenge command from policy.
    const castle = enter(bossGame, 'village:boss', 'castle');
    const first = validate(castle);
    const arena = castle.battle;
    const s = createShadow(arena, ids[1], 1, castle.tick);
    s.spawning = true;
    s.x = arena.hero.x + 200;
    arena.shadows.push(s);
    const a = Space.observe(castle, castle.state);
    const oldA = PolicySpace.observeV2(castle);
    const s2 = structuredClone(s);
    Object.assign(s2, { spawning: false, x: arena.hero.x + 40, y: arena.hero.y, state: 'windup', timerMs: 50 });
    arena.shadows[0] = s2;
    const b = Space.observe(castle, castle.state);
    assert.deepEqual(oldA, PolicySpace.observeV2(castle), 'V2 known shadow alias');
    assert.notDeepEqual(a.entities, b.entities, 'V3 sees near incoming attack');
    assert.ok(b.mask[0] && b.mask[1]);
    for (const id of [ids[2], ids[3]]) {
        arena.shadows.push(createShadow(arena, id, 2, castle.tick));
    }
    const bossRows = validate(castle);
    assert.equal(
        bossRows.observation.mask.reduce((sum, n) => sum + n, 0),
        4,
        'all three shadows represented',
    );
    const aimed = bossRows.rows.find(
        (r) => r.targetKey === 'shadow:' + ids[1] && r.factors[0] === INTENT.combat && r.factors[3] === 1,
    );
    assert.ok(Number.isFinite(aimed.command.value.heading) && !aimed.command.value.aimBoss);
    assert.ok(first.rows.some((r) => r.targetKey.startsWith('boss:')));

    // Menu fixture: all five weapon choices and inventory rows legal through the normal intent schema.
    for (const name of ['smith', 'altar']) {
        const v = structuredClone(town);
        const p = v.content.world.players[0];
        Object.assign(p.bag, { fang: 99, shard: 99, heart: 99 });
        for (const item of ITEMS) {
            p.gear.levels[item.id] = 0;
        }
        p.weapon = 0;
        p.altarTicks = 14;
        v.walk = { ...v.walk, nearby: name, walk: 0 };
        const options = validate(v).rows;
        const weapons = ITEMS.filter((i) => i.slot === 'weapon');
        for (const item of weapons) {
            assert.ok(rowOf(options, item.weapon === p.weapon ? INTENT.remove : INTENT.equip, 'item:' + item.id));
            assert.ok(rowOf(options, name === 'smith' ? INTENT.forge : INTENT.offer, 'item:' + item.id));
        }
    }
    console.log(
        'WorldPolicySpace V3.1: capacity, representative loot, public density, remembered levels, legal factors and V3.0 regressions passed.',
    );
} finally {
    fieldGame.close();
    bossGame.close();
    validator.close();
}
