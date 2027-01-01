import assert from 'node:assert/strict';
import { progressOf, spread } from '../src/ui/race-strip.js';
const gate = { x: 300, y: 400 };
const p = { place: 'field', battle: { hero: { x: 150, y: 200 } } };
assert.equal(progressOf(p, gate, 500), 0.5);
assert.equal(progressOf({ ...p, place: 'shadow', shadowFrom: 'field' }, gate, 500), 0.5);
assert.equal(progressOf({ ...p, place: 'castle' }, gate, 500), 1);
assert.equal(progressOf({ ...p, place: 'village' }, gate, 500), 0);
for (const points of [
    [0, 0, 0, 0],
    [200, 200, 200, 200],
    [200, 10, 11, 160],
    [5, 5, 200, 199],
]) {
    const xs = spread(points, 200, 44);
    for (const [i, x] of xs.entries()) {
        assert(x >= 0 && x <= 200);
        for (const [j, y] of xs.entries()) {
            if (i !== j) {
                assert(Math.abs(x - y) >= 44);
            }
            if (points[i] < points[j]) {
                assert(x < y);
            }
        }
    }
}
console.log('Race progress and overlapping badges verified');
