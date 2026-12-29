import assert from 'node:assert/strict';
import { diskHits, sectorHits, sweptHits, waveHits } from '../src/sim/attack-shapes.js';

const point = (x, y, radius = 12) => ({ x, y, radius });
const origin = point(0, 0);
for (const [cx, cy] of [
    [0, 0],
    [560, 408],
    [2180, 1540],
]) {
    const from = point(cx, cy);
    const at = (x, y, r = 12) => point(cx + x, cy + y, r);
    assert.ok(diskHits(cx, cy, 100, at(112, 0)));
    assert.ok(!diskHits(cx, cy, 100, at(112.01, 0)));
    assert.ok(sweptHits(from, at(500, 0), 20, at(232, 32)));
    assert.ok(!sweptHits(from, at(500, 0), 20, at(232, 32.01)));
    assert.ok(sweptHits(from, at(0, 500), 20, at(0, 532)));
    assert.ok(!sweptHits(from, at(0, 500), 20, at(0, 532.01)));
    assert.ok(sweptHits(from, from, 20, at(32, 0)));
    assert.ok(!sweptHits(from, from, 20, at(32.01, 0)));
    assert.ok(sectorHits(from, at(112, 0), 100, 0.25, 0));
    assert.ok(!sectorHits(from, at(-30, 0), 100, 0.25, 0));
    assert.ok(sectorHits(from, at(-12, 0), 100, 0.25, 0));
    assert.ok(sectorHits(from, at(58, 0), 100, Math.PI, Math.PI));
    assert.ok(!sectorHits(from, at(-80, 0), 100, 0.75 * Math.PI, 0));
    assert.ok(sectorHits(from, at(-40, 60), 100, 0.75 * Math.PI, 0));
    for (const sign of [-1, 1]) {
        assert.ok(sectorHits(from, at(-12, sign * 50), 100, Math.PI / 2, 0));
        assert.ok(!sectorHits(from, at(-12.01, sign * 50), 100, Math.PI / 2, 0));
    }
    assert.ok(waveHits(from, 40, 140, 10, at(80, 0)));
    assert.ok(waveHits(from, 100, 120, 10, at(78, 0)));
    assert.ok(!waveHits(from, 100, 120, 10, at(77.99, 0)));
    assert.ok(waveHits(from, 100, 120, 10, at(142, 0)));
    assert.ok(!waveHits(from, 100, 120, 10, at(142.01, 0)));
}
assert.ok(waveHits(origin, { dx: 180, dy: 0, waveRadius: 90 }, 100, 10, point(180, 0)));
assert.ok(!waveHits(origin, { dx: 180, dy: -130, waveRadius: 90 }, 100, 10, point(180, 130)));
assert.ok(!waveHits(origin, { dx: -20, dy: 0, waveRadius: 90 }, 100, 10, point(-20, 0)));
console.log('Rapier attack shapes: tangencies, lateral sweeps, sectors, moving wave crossings passed.');
