import assert from 'node:assert/strict';
import {
    fieldLayout,
    castleGate,
    villageGate,
    villageToField,
    fieldToVillage,
    atCastle,
    returnGate,
    hasLine,
    regionAt,
    groundHeight,
    roadX,
} from '../src/sim/world-map.js';
import { planJourney } from '../src/sim/overworld/journey.js';
import { generate } from '../src/sim/overworld/terrain.js';
import { N, R, STEP } from '../src/sim/overworld/terrain.js';
import { distance, waypoint } from '../src/sim/field-route.js';

const px = 40;
assert.equal((N - 1) * STEP, 4096);
assert.equal(R * 2, 4096);

function describe(seed) {
    const { terrain, spawns, spawnById, obstacles } = fieldLayout(seed);
    const gate = villageGate(seed),
        castle = castleGate(seed);
    // Reconstruct the view exactly as the local worker's terrain-ready event does.
    const { H, wet, flow } = terrain;
    const frame = generate(seed, structuredClone({ H, wet, flow }));
    const view = planJourney(frame, true);
    assert.ok(Math.abs(view.castle.y - terrain.journey.castle.y) < 0.001, 'view and simulation disagree on the summit');
    assert.ok(Math.abs(view.castle.y - groundHeight(castle.x, castle.y, seed)) < 0.001, 'the gate must meet the road');
    assert.deepEqual(frame.H, H, 'display must never reshape an already generated grid');
    assert.equal(terrain.H.length, N * N);
    assert.ok(terrain.H.every(Number.isFinite));
    assert.ok(distance(gate, castle) > 900 * px);
    assert.ok(atCastle(castle, seed));
    assert.ok(!atCastle({ ...castle, x: castle.x + castle.radius + 1 }, seed));
    for (const x of [380, 450, 560, 670, 740]) {
        const village = { x, y: 61, angle: -Math.PI / 2 };
        const field = villageToField(village, seed);
        assert.ok(distance(fieldToVillage(field, seed), village) < 0.01);
        assert.ok(!returnGate(field, seed));
        assert.ok(returnGate(villageToField({ ...village, y: 83 }, seed), seed));
    }
    assert.equal(spawns.length, 24);
    assert.equal(spawnById.size, spawns.length);
    assert.ok(obstacles.length > 0);
    for (const site of spawns) {
        assert.equal(site.region, regionAt(site.x, site.y, seed));
        assert.equal(spawnById.get(site.id), site);
        assert.ok(hasLine(site, site, seed, 60), 'blocked spawn ' + site.id);
        assert.ok(Number.isFinite(groundHeight(site.x, site.y, seed)));
    }
    for (const index of [0, 5]) {
        const metres = distance(gate, spawns[index]) / px;
        assert.ok(metres >= 65 && metres <= 120, 'starter hunt ' + index + ' at ' + metres + 'm');
    }

    let longestFork = 0;
    for (let y = gate.y; y >= castle.y; y -= px * 4) {
        const left = roadX(y, 'forest', seed),
            right = roadX(y, 'ruins', seed);
        longestFork = Math.max(longestFork, right - left);
        for (const x of [left, right]) {
            assert.ok(Number.isFinite(groundHeight(x, y, seed)));
            assert.ok(hasLine({ x, y }, { x, y }, seed, 12), 'blocked road at ' + x + ',' + y);
        }
    }
    assert.ok(longestFork > px * 20);
    for (const lane of ['forest', 'ruins']) {
        const start = gate;
        let point = start;
        for (let t = 0; t < 500 && distance(point, castle) > 6; t++) {
            const next = waypoint(point, castle, seed, lane);
            assert.ok(hasLine(point, next, seed, 12), 'blocked path in ' + lane + ' seed ' + seed);
            assert.ok(distance(point, next) > 0);
            point = next;
        }
        assert.ok(atCastle(point, seed), 'could not reach castle on ' + lane);
    }
    return { spawns, castle, gate, obstacles, heights: terrain.H };
}
const baseline = describe(1);
for (const seed of [0, 451, 4721]) {
    const current = describe(seed);
    assert.notDeepEqual(current.spawns, baseline.spawns);
    assert.notDeepEqual(current.obstacles, baseline.obstacles);
}
assert.deepEqual(describe(1), baseline);
console.log('Field layout: 4096m terrain, seeded spawns, village round trips and both castle roads passed.');
