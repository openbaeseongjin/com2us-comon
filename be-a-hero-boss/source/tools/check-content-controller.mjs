import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicyController as Controller } from '../src/sim/policy/content-controller.js';
import { ContentSpace } from '../src/sim/policy/content-space.js';
import { ContentPolicy } from '../src/sim/policy/content-policy.js';
import { WorldPolicyController } from '../src/sim/policy/world-controller.js';
import { SpatialEncoder } from '../src/sim/policy/spatial-encoder.js';

const codec = createValueCodec();
const ids = ['a', 'b', 'c', 'd'];
const model = Controller.createModel({ seed: 271, hybrid: true });
const structuredModel = { ...model, global: null, local: null };
const structured = new Controller(structuredModel, { seed: 43 });
const hybrid = new Controller(model, { seed: 43 });
const nativeFixed = new WorldPolicyController(WorldPolicyController.createNetwork({ seed: 271 }).export(), {
    seed: 43,
});
const seats = ids.map((id) => ({ id, source: 'ai' }));
const config = { matchId: 'content-policy-authority', seats };
const games = [
    createSessionHost({ ...config, policyController: structured }),
    createSessionHost({ ...config, policyController: hybrid }),
];
const same = (a, b) => assert.deepEqual(codec.encode(a), codec.encode(b));
try {
    const checkpoints = [];
    for (let tick = 1; tick <= 64; tick++) {
        games.forEach((g) => g.step());
        const a = games[0].save(),
            b = games[1].save();
        same(a.match, b.match);
        same(a.queue, b.queue);
        same(a.streams, b.streams);
        checkpoints[tick] = b;
    }
    const mark = checkpoints.findIndex(
        (s, i) => i > 10 && i < 40 && s.streams.some((row) => row.policyMemory.remaining > 0),
    );
    assert.ok(mark > 0);
    assert.ok(!games[0].validate(checkpoints[mark])); // Different model manifests cannot join same authority session.
    games[1].load(codec.decode(codec.encode(checkpoints[mark])));
    for (let tick = mark + 1; tick <= 64; tick++) {
        games[1].step();
        same(games[1].save(), checkpoints[tick]);
    }
    console.log(
        'Content actual authority 4 seats 64 ticks: structured zero-spatial vs hybrid exact match/queue/streams, replay from active macro tick',
        mark,
        'exact; model mismatch rejected.',
    );
} finally {
    games.forEach((g) => g.close());
}
const snapshots = { village: [], field: [], castle: [], shadow: [] };
const baseline = createSessionHost({
    matchId: 'content-natural-bench',
    seats,
    decide(tick, seat, read, state) {
        const view = read(),
            phase = view.content.world.players[seat].place;
        if (snapshots[phase]?.length < 20 && tick % 9 === 0) {
            snapshots[phase].push({ view, state });
        }
        return defaultDecisions(tick, seat, () => view, state);
    },
});
try {
    while (!baseline.ended && baseline.tick < 2400 && !Object.values(snapshots).every((x) => x.length >= 20)) {
        baseline.step();
    }
} finally {
    baseline.close();
}
const p = new ContentPolicy();
const count = p.parameterCount,
    convCount = SpatialEncoder.from(model.global).parameterCount + SpatialEncoder.from(model.local).parameterCount;
console.log(
    'same contract parameter count',
    JSON.stringify({
        old: WorldPolicyController.createNetwork().parameterCount,
        dynamic: count,
        hybrid: count + convCount,
    }),
);
for (const [phase, rows] of Object.entries(snapshots)) {
    if (!rows.length) {
        continue;
    }
    const report = { phase, views: rows.length, maxTokens: 0, maxChoices: 0 };
    for (const [name, controller] of [
        ['fixed', nativeFixed],
        ['structured', structured],
        ['hybrid', hybrid],
    ]) {
        const times = [];
        for (let rep = 0; rep < 3; rep++) {
            for (const { view, state } of rows) {
                const t = performance.now();
                const result = controller.decide(rep, view, state, controller.initial());
                times.push(performance.now() - t);
                if (name !== 'fixed') {
                    const obs = ContentSpace.observe(view, state),
                        legal = ContentSpace.choices(view, state, obs);
                    report.maxTokens = Math.max(report.maxTokens, obs.keys.length);
                    report.maxChoices = Math.max(report.maxChoices, legal.length);
                    assert.ok(
                        !result.command ||
                            legal.some((x) => JSON.stringify(x.command) === JSON.stringify(result.command)),
                    );
                }
            }
        }
        times.sort((a, b) => a - b);
        report[name] = {
            mean: times.reduce((a, b) => a + b, 0) / times.length,
            p95: times[Math.ceil(times.length * 0.95) - 1],
        };
    }
    console.log(JSON.stringify(report));
}
