import { performance } from 'node:perf_hooks';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { WorldPolicySpace } from '../src/sim/policy/world-space.js';
import { WorldPolicyController } from '../src/sim/policy/world-controller.js';
const phases = ['village', 'field', 'castle', 'shadow'];
const samples = Object.fromEntries(phases.map((p) => [p, []]));
const ids = ['a', 'b', 'c', 'd'],
    seats = ids.map((id) => ({ id, source: 'ai' }));
const model = WorldPolicyController.createNetwork({ seed: 731 }),
    controller = new WorldPolicyController(model.export(), { seed: 1 });
function metrics(values) {
    const a = [...values].sort((x, y) => x - y);
    return {
        n: a.length,
        mean: values.reduce((x, y) => x + y, 0) / values.length,
        p95: a[Math.max(0, Math.ceil(a.length * 0.95) - 1)],
        max: a.at(-1),
    };
}
const game = createSessionHost({
    matchId: 'policy-v3-profile',
    seats,
    decide(tick, seat, read, state) {
        const t = performance.now(),
            view = read(),
            snapshotMs = performance.now() - t;
        const phase = view.content.world.players[seat].place;
        const begin = performance.now(),
            action = defaultDecisions(tick, seat, () => view, state),
            baselineMs = performance.now() - begin;
        const list = samples[phase];
        if (list && list.length < 30 && tick % 7 === 0) {
            list.push({ view, state, snapshotMs, baselineMs });
        }
        return action;
    },
});
const captureStart = performance.now();
try {
    while (!game.ended && game.tick < 3600 && phases.some((p) => samples[p].length < 30)) {
        game.step();
    }
    console.log(
        'capture',
        JSON.stringify({
            ticks: game.tick,
            wallMs: performance.now() - captureStart,
            counts: Object.fromEntries(phases.map((p) => [p, samples[p].length])),
        }),
    );
} finally {
    game.close();
}
for (const phase of phases) {
    const rows = samples[phase];
    if (!rows.length) {
        continue;
    }
    const hidden = model.initialHidden(),
        warm = rows[0];
    for (let i = 0; i < 10; i++) {
        controller.decide(i, warm.view, warm.state, controller.initial());
    }
    const obsMs = [],
        choiceMs = [],
        modelMs = [],
        totalMs = [],
        candidateCount = [],
        visible = [];
    for (let repetition = 0; repetition < 6; repetition++) {
        for (const row of rows) {
            let t = performance.now();
            const observation = WorldPolicySpace.observe(row.view, row.state, controller.initial());
            obsMs.push(performance.now() - t);
            t = performance.now();
            const choices = WorldPolicySpace.choices(row.view, row.state, observation);
            choiceMs.push(performance.now() - t);
            t = performance.now();
            if (choices.length) {
                model.select(model.forward(observation, hidden), choices, [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
            }
            modelMs.push(performance.now() - t);
            t = performance.now();
            controller.decide(repetition, row.view, row.state, controller.initial());
            totalMs.push(performance.now() - t);
            candidateCount.push(choices.length);
            visible.push(observation.mask.reduce((a, b) => a + b, 0));
        }
    }
    console.log(
        JSON.stringify({
            phase,
            snapshotMs: metrics(rows.map((r) => r.snapshotMs)),
            baseline: metrics(rows.map((r) => r.baselineMs)),
            observe: metrics(obsMs),
            choices: metrics(choiceMs),
            model: metrics(modelMs),
            total: metrics(totalMs),
            candidateCount: metrics(candidateCount),
            visible: metrics(visible),
        }),
    );
}
console.log('weights', model.parameterCount, 'bytes', model.parameterCount * 4);

// Stress observation derived from a real field snapshot, not an actual
// gameplay claim: all nine spawn actors and three rivals are in local view.
const stress = structuredClone(samples.field[0]);
const sw = stress.view.content.world;
const owner = sw.players.find((p) => p.id === stress.view.id);
const hero = owner.battle.hero;
Object.assign(hero, { x: 560, y: 1350 });
for (const [i, m] of sw.hunt.monsters.entries()) {
    Object.assign(m, {
        x: 560 + ((i % 3) - 1) * 45,
        y: 1250 + Math.floor(i / 3) * 25,
        hp: m.maxHp,
        state: 'windup',
        timerMs: 50,
    });
}
for (const [i, p] of sw.players.filter((p) => p !== owner).entries()) {
    p.place = 'field';
    p.battle = structuredClone(owner.battle);
    Object.assign(p.battle.hero, { x: 500 + i * 55, y: 1380, hp: 100 });
}
sw.hunt.drops = Array.from({ length: 12 }, (_, i) => ({
    id: 1000 + i,
    x: 530 + i * 5,
    y: 1360,
    item: ['fang', 'shard', 'heart'][i % 3],
    z: 0,
}));
const o = WorldPolicySpace.observe(stress.view, stress.state, controller.initial());
const c = WorldPolicySpace.choices(stress.view, stress.state, o);
const measurements = [];
for (let i = 0; i < 100; i++) {
    const start = performance.now();
    controller.decide(i, stress.view, stress.state, controller.initial());
    measurements.push(performance.now() - start);
}
console.log(
    JSON.stringify({
        stress: 'all9 monsters/3 rivals/12 nearby drops',
        represented: o.mask.reduce((a, b) => a + b, 0),
        tuples: c.length,
        p95: metrics(measurements).p95,
        mean: metrics(measurements).mean,
    }),
);
for (const policy of ['baseline', 'untrained-v31']) {
    const g = createSessionHost({
        matchId: 'throughput-' + policy,
        seats,
        ...(policy === 'baseline' ? {} : { policyController: controller }),
    });
    const timing = [];
    try {
        for (let i = 0; i < 420; i++) {
            const start = performance.now();
            g.step();
            if (i >= 20) {
                timing.push(performance.now() - start);
            }
        }
        const m = metrics(timing);
        console.log(
            JSON.stringify({
                rollout: policy,
                ticks: timing.length,
                tps: 1000 / m.mean,
                decisionRate: 4000 / m.mean,
                tickMs: m,
                phase: g.summary().world.players.map((p) => p.place),
            }),
        );
    } finally {
        g.close();
    }
}
