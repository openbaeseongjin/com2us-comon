import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { SemanticRaster as Raster, SemanticRasterCache } from '../src/sim/policy/semantic-raster.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { WALLS } from '../src/sim/world-map.js';
import { Village } from '../src/sim/village.js';

const channels = Raster.channels,
    c = channels.length;
const channel = (r, name) => r.data.filter((_, i) => i % c === channels.indexOf(name));
const idleIds = ['a', 'b', 'c', 'd'];
const examples = new Map();
const cache = new SemanticRasterCache();
const warningExamples = new Map();
const game = createSessionHost({
    matchId: 'policy-raster-natural',
    seats: idleIds.map((id) => ({ id, source: 'ai' })),
    decide(tick, seat, read, state) {
        const view = read(),
            phase = view.content.world.players[seat].place;
        if (!examples.has(phase)) {
            examples.set(phase, view);
        }
        if (!warningExamples.has(phase) && ['field', 'castle', 'shadow'].includes(phase) && tick % 3 === 0) {
            const sc = Raster.scene(view);
            if (sc.localWarnings?.length) {
                warningExamples.set(phase, view);
            }
        }
        return defaultDecisions(tick, seat, () => view, state);
    },
});
try {
    while (
        !game.ended &&
        game.tick < 2400 &&
        (!['village', 'field', 'castle', 'shadow'].every((p) => examples.has(p)) ||
            !warningExamples.has('field') ||
            !warningExamples.has('castle'))
    ) {
        game.step();
    }
} finally {
    game.close();
}
assert.ok(examples.has('village') && examples.has('field') && examples.has('castle'));
for (const [phase, view] of examples) {
    const a = Raster.observe(view),
        b = Raster.observe(structuredClone(view));
    assert.deepEqual(a, b);
    assert.deepEqual(a, Raster.observe(view, cache));
    assert.deepEqual(a, Raster.observe(view, cache));
    for (const [name, r] of Object.entries(a)) {
        assert.equal(r.data.length, r.width * r.height * c);
        assert.equal(r.mask.length, r.width * r.height);
        assert.ok(r.data.every((x) => Number.isFinite(x) && x >= 0 && x <= 1));
        assert.equal(
            channel(r, 'valid').reduce((s, x) => s + x, 0),
            r.mask.reduce((s, x) => s + x, 0),
        );
        assert.ok(
            channel(r, 'self').some((x) => x > 0),
            phase + ' ' + name + ' missing self',
        );
        const start = performance.now();
        for (let i = 0; i < 40; i++) {
            Raster.observe(view);
        }
        console.log(
            phase,
            name,
            'raster',
            r.width,
            r.height,
            'cell',
            r.cellX,
            r.cellY,
            'dual mean ms',
            (performance.now() - start) / 40,
        );
    }
}
for (const phase of ['field', 'castle']) {
    assert.ok(warningExamples.has(phase), 'Natural visible warning not observed: ' + phase);
    const r = Raster.observe(warningExamples.get(phase));
    const covered = channel(r.local, 'warning-area').reduce((a, b) => a + b, 0);
    assert.ok(covered > 0);
    if (phase === 'field') {
        assert.ok(channel(r.global, 'warning-area').every((x) => x === 0));
    }
    console.log(phase, 'actual visible warning area local cells', covered);
}
const field = examples.get('field');
const base = Raster.observe(field);
assert.deepEqual(base, Raster.observe(field, cache));
const mutated = Raster.observe(field, cache);
mutated.global.data.fill(7);
assert.deepEqual(base, Raster.observe(field, cache));
assert.equal(base.global.cellX, 40);
assert.equal(base.global.cellY, 40);
assert.ok(channel(base.global, 'hostile').some((x) => x > 0));
assert.ok(channel(base.global, 'blocked').some((x) => x > 0));
const oracle = structuredClone(field);
const m = oracle.content.world.hunt.monsters.find((m) => m.hp > 0);
m.hp = 1;
m.maxHp = 123456;
m.kind = 'fake-private-kind';
m.timerMs = 999999;
m.victim = 'another-hidden-id';
assert.deepEqual(base, Raster.observe(oracle), 'raster must not inject hidden type, stats or timer');
const changed = structuredClone(field);
changed.content.world.open.shortcut = !changed.content.world.open.shortcut;
assert.notDeepEqual(channel(base.global, 'blocked'), channel(Raster.observe(changed).global, 'blocked'));
assert.deepEqual(Raster.observe(changed), Raster.observe(changed, cache));
assert.deepEqual(base, Raster.observe(field, cache));
const village = Village.navigationGeometry(0);
assert.ok(village.walls.length > 0 && village.circles.length > 0);
assert.equal(Village.navigationGeometry(2).circles.length, village.circles.length + 2);
const scene = Raster.scene(field);
const config = { width: 56, height: 40, cellX: 40, cellY: 40, left: 0, top: 0, points: scene.points };
const modified = {
    ...scene,
    walls: [...scene.walls, { x: 40, y: 40, w: 120, h: 120 }],
    points: [...scene.points, { kind: 'resource', x: 80, y: 80, intensity: 0.25 }],
};
const a = Raster.paint(scene, config),
    b = Raster.paint(modified, { ...config, points: modified.points });
assert.equal(a.data.length, b.data.length);
assert.notDeepEqual(a.data, b.data);
assert.ok(WALLS.length > 0);
const t0 = performance.now();
for (let i = 0; i < 100; i++) {
    Raster.observe(field);
}
const meanUncached = (performance.now() - t0) / 100;
const t1 = performance.now();
for (let i = 0; i < 100; i++) {
    Raster.observe(field, cache);
}
const meanCached = (performance.now() - t1) / 100;
console.log(
    'Static field raster warm cache mean ms',
    meanUncached,
    meanCached,
    '(same snapshot, no claim moving path)',
);
console.log(
    'Natural phase rasters, clone exact, hidden actor data invariant, real shortcut, map/counter geometry insertion fixed shape passed; no training.',
);
