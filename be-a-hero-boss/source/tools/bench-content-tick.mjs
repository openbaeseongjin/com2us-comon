import { performance } from 'node:perf_hooks';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicyController as C } from '../src/sim/policy/content-controller.js';
import { WorldPolicyController } from '../src/sim/policy/world-controller.js';
import { ContentSpace } from '../src/sim/policy/content-space.js';
import { SemanticRaster, SemanticRasterCache } from '../src/sim/policy/semantic-raster.js';

const ids = ['a', 'b', 'c', 'd'];
const groups = { fourField: [], mixed: [], village: [] };
let group = [];
let baselineDecisionMs = 0;
const overheadByTick = new Map();
const baseline = createSessionHost({
    matchId: 'content-tick-bench',
    seats: ids.map((id) => ({ id, source: 'ai' })),
    decide(tick, seat, read, state) {
        const view = read(),
            phase = view.content.world.players[seat].place;
        if (tick % 11 === 0) {
            group.push({ view, state, phase, seat, tick });
            if (group.length === 4) {
                const kind = group.every((x) => x.phase === 'field')
                    ? 'fourField'
                    : group.every((x) => x.phase === 'village')
                      ? 'village'
                      : 'mixed';
                if (groups[kind].length < 24) {
                    groups[kind].push(group);
                }
                group = [];
            }
        }
        const t = performance.now();
        const result = defaultDecisions(tick, seat, () => view, state);
        baselineDecisionMs += performance.now() - t;
        return result;
    },
});
const start = performance.now();
try {
    while (!baseline.ended && baseline.tick < 2400 && !Object.values(groups).every((x) => x.length >= 24)) {
        const tick = baseline.tick,
            t = performance.now();
        baselineDecisionMs = 0;
        baseline.step();
        overheadByTick.set(tick, Math.max(0, performance.now() - t - baselineDecisionMs));
    }
} finally {
    baseline.close();
}
console.log(
    'natural capture',
    JSON.stringify({
        ticks: baseline.tick,
        seconds: (performance.now() - start) / 1000,
        groups: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])),
    }),
);
const full = C.createModel({ seed: 731, hybrid: true }),
    plain = { ...full, global: null, local: null };
const options = { seed: 33 };
const modes = [
    [
        'fixed-v31',
        () => new WorldPolicyController(WorldPolicyController.createNetwork({ seed: 731 }).export(), options),
    ],
    ['dynamic-cold', () => new C(plain, { ...options, cacheEntries: 0, terrainCache: false })],
    ['dynamic-cached', () => new C(plain, { ...options, cacheEntries: 1024, terrainCache: true })],
    ['hybrid-cold', () => new C(full, { ...options, cacheEntries: 0, terrainCache: false })],
    ['hybrid-cached', () => new C(full, { ...options, cacheEntries: 1024, terrainCache: true })],
];
function measure(values) {
    const v = [...values].sort((a, b) => a - b);
    return {
        n: v.length,
        mean: v.reduce((a, b) => a + b, 0) / v.length,
        p95: v[Math.ceil(v.length * 0.95) - 1],
        max: v.at(-1),
    };
}
for (const [name, g] of Object.entries(groups)) {
    if (!g.length) {
        continue;
    }
    console.log(
        JSON.stringify({
            group: name,
            authorityAndSnapshot: measure(g.map((slice) => overheadByTick.get(slice[0].tick) || 0)),
        }),
    );
    for (const [mode, make] of modes) {
        const controller = make(),
            times = [],
            totals = [],
            pairedEstimate = [],
            next = Array(4).fill(null);
        for (let rep = 0; rep < 3; rep++) {
            for (const slice of g) {
                const t = performance.now();
                for (const { view, state, tick, seat } of slice) {
                    const begin = performance.now();
                    const out = controller.decide(tick, view, state, controller.initial());
                    next[seat] = out.memory;
                    times.push(performance.now() - begin);
                }
                const elapsed = performance.now() - t;
                totals.push(elapsed);
                pairedEstimate.push(elapsed + (overheadByTick.get(slice[0].tick) || 0));
            }
        }
        console.log(
            JSON.stringify({
                group: name,
                mode,
                sameFourSeats: measure(totals),
                pairedSnapshotAuthorityEstimate: measure(pairedEstimate),
                oneSeat: measure(times),
            }),
        );
    }
    const descriptor = [],
        raster = [],
        cachedRaster = [];
    const terrainCache = new SemanticRasterCache();
    for (const slice of g) {
        for (const { view, state } of slice) {
            let t = performance.now();
            ContentSpace.prepare(view, state);
            descriptor.push(performance.now() - t);
            t = performance.now();
            SemanticRaster.observe(view);
            raster.push(performance.now() - t);
            t = performance.now();
            SemanticRaster.observe(view, terrainCache);
            cachedRaster.push(performance.now() - t);
        }
    }
    console.log(
        JSON.stringify({
            group: name,
            descriptorAndLegal: measure(descriptor),
            raster: measure(raster),
            cachedRaster: measure(cachedRaster),
        }),
    );
}
