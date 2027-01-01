import assert from 'node:assert/strict';
import { fieldLayout, GATES, FIELD_WIDTH, FIELD_HEIGHT, hasLine, regionAt } from '../src/sim/world-map.js';
import { distance, waypoint } from '../src/sim/field-route.js';

let journeys = 0;
function walk(seed, start, goal) {
    let from = start;
    const visited = new Set();
    while (distance(from, goal) > 6) {
        const next = waypoint(from, goal, seed);
        const label = 'seed ' + seed + ' from ' + (start.id ?? start.region) + ' to ' + (goal.id ?? goal.region);
        assert.ok(hasLine(from, next, seed, 12), 'blocked route ' + label);
        const key = next.x + ',' + next.y;
        assert.ok(!visited.has(key), 'route loop ' + label);
        visited.add(key);
        from = next;
    }
    journeys++;
}

const original = structuredClone(fieldLayout(0));
// The final central ridge in seed 451 used to leave only 40 px at the southern edge.
const routeSeeds = [0, 1, 451, 0xffffffff];
for (const seed of [...routeSeeds, ...Array.from({ length: 12 }, (_, i) => i + 2)]) {
    const { walls, spawns, spawnById } = fieldLayout(seed);
    assert.ok(walls.length && spawns.length);
    assert.equal(spawnById.size, spawns.length);
    if (seed !== 0) {
        assert.notDeepEqual(walls, original.walls);
        assert.notDeepEqual(spawns, original.spawns);
    }
    for (const [i, { x, y, w, h }] of walls.entries()) {
        assert.ok(
            x >= 150 && y >= 150 && x + w <= FIELD_WIDTH - 150 && y + h <= FIELD_HEIGHT - 150,
            'blocked field edge in seed ' + seed,
        );
        for (const other of walls.slice(i + 1)) {
            const gapX = Math.max(x - other.x - other.w, other.x - x - w);
            const gapY = Math.max(y - other.y - other.h, other.y - y - h);
            assert.ok(Math.max(gapX, gapY) >= 150, 'narrow passage in seed ' + seed);
        }
    }
    for (const site of spawns) {
        assert.equal(site.region, regionAt(site.x, site.y));
        assert.equal(spawnById.get(site.id), site);
        assert.ok(hasLine(site, site, seed, 179), 'blocked clearing ' + site.id);
        if (routeSeeds.includes(seed)) {
            for (const gate of GATES) {
                walk(seed, gate, site);
                walk(seed, site, gate);
            }
        }
    }
}
// Regenerate after cycling through more fields than the layout cache holds.
assert.deepEqual(fieldLayout(0), original);
console.log('Field layout: deterministic regeneration, clearings, wall gaps and', journeys, 'gate routes passed.');
