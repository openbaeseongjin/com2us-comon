/** Re-run the V4 encounter probes under a new controller. Only change the
 * input provider at an actual incumbent checkpoint, never the world. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { hashBytes } from '../vendor/gamekit/deterministic.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';
import {
    collectNaturalCheckpoints,
    selectCases,
    hash,
    measures,
    readOutcome,
    passed,
} from './evaluate-policy-skills.mjs';

const { values: args } = parseArgs({
    options: {
        model: { type: 'string' },
        output: { type: 'string' },
        v4: { type: 'boolean' },
        match: { type: 'string', default: 'final-hit' },
        seed: { type: 'string', default: '8721' },
    },
});
const seed = Number(args.seed),
    replicas = 8,
    ticks = 16,
    captureTicks = 160;
assert.ok(
    args.model && args.output && args.match && Number.isSafeInteger(seed) && seed >= 0,
    'Specify --model FILE --output FILE [--v4]',
);
const bytes = readFileSync(args.model);
const modelSha256 = createHash('sha256').update(bytes).digest('hex');
const model = JSON.parse(bytes);
const Controller = args.v4 ? ContentPolicyController : (await import('./strategy-controller.mjs')).StrategyController;
const skills = ['encounter'];
const { captures } = collectNaturalCheckpoints({ seeds: [args.match], skills, captureTicks, perSeat: 1 });
const cases = selectCases(captures, skills);
assert.deepEqual(
    cases.map((e) => e.seat),
    [0, 1, 2, 3],
    'Missing natural encounter. No credit or penalty for missing opportunities.',
);

// Replica zero originally used the shorter seed tuple in content-skills.mjs.
function probe(entry, replica) {
    const { seat, id, matchId, checkpoint, digest } = entry;
    const rng = hashBytes(
        new TextEncoder().encode(
            JSON.stringify([seed, matchId, id, entry.skill, entry.tick, ...(replica ? [replica] : [])]),
        ),
    );
    const actor = new Controller(model, { seed: rng });
    let memory = actor.initial(),
        sent = false,
        firstHit = null;
    const metric = measures(),
        encounter = { id: null, startHp: 0 };
    const game = createSessionHost({
        matchId,
        seats: entry.seats,
        decide(t, i, read, state) {
            if (i !== seat) {
                return defaultDecisions(t, i, read, state);
            }
            const response = actor.decide(t, read(), state, memory);
            memory = response.memory;
            sent = !!response.command;
            return response.command;
        },
        onInputs(t, applied) {
            assert.equal(applied.get(id).length, Number(sent), 'Unapplied input at ' + t);
        },
    });
    try {
        assert.equal(hash(checkpoint), digest);
        game.load(checkpoint);
        assert.equal(hash(game.save()), digest);
        while (game.tick - entry.tick < ticks && !game.ended) {
            game.step();
            readOutcome(game.snapshot(id).snapshot, id, metric, encounter);
            if (metric.huntHits) {
                firstHit ??= game.tick - entry.tick;
            }
        }
        assert.equal(game.tick - entry.tick, ticks);
        return {
            seat,
            replica,
            rng,
            checkpointTick: entry.tick,
            digest,
            firstHit,
            success: passed(entry.skill, metric),
            hits: metric.huntHits,
            damage: metric.huntDamage,
            damageTaken: metric.damageTaken,
            falls: metric.falls,
        };
    } finally {
        game.close();
    }
}
const rows = cases.flatMap((entry) => Array.from({ length: replicas }, (_, replica) => probe(entry, replica)));
const summary = {
    kind: args.v4 ? 'v4' : 'strategy',
    modelSha256,
    seed,
    match: args.match,
    captureTicks,
    ticks,
    replicas,
    trials: rows.length,
    success: rows.filter((r) => r.success).length,
    bySeat: cases.map((e) => rows.filter((r) => r.seat === e.seat && r.success).length),
    hits: rows.reduce((s, r) => s + r.hits, 0),
    damage: rows.reduce((s, r) => s + r.damage, 0),
    damageTaken: rows.reduce((s, r) => s + r.damageTaken, 0),
    falls: rows.reduce((s, r) => s + r.falls, 0),
};
// Historical evidence is consulted only after evaluation. Never compare
// archived scores when the simulation is running a content variation.
if (args.match === 'final-hit' && seed === 8721 && !process.execArgv.some((v) => v.includes('content-variant.mjs'))) {
    const [reference] = JSON.parse(
        readFileSync(new URL('./policy-experiments/v4-replicas.json', import.meta.url), 'utf8'),
    );
    const paired = { priorSha256: reference.models[1], retained: 0, lost: 0, gained: 0, bothMissed: 0 };
    assert.equal(reference.paired.length, rows.length);
    for (const [i, [seat, replica, , prior]] of reference.paired.entries()) {
        const row = rows[i];
        assert.equal(row.seat, seat);
        assert.equal(row.replica, replica);
        if (prior) {
            if (row.success) {
                paired.retained++;
            } else {
                paired.lost++;
            }
        } else if (row.success) {
            paired.gained++;
        } else {
            paired.bothMissed++;
        }
    }
    if (args.v4 && modelSha256 === paired.priorSha256) {
        assert.equal(paired.lost + paired.gained, 0, 'V4 reference probe drift');
    }
    summary.paired = paired;
}
mkdirSync(dirname(args.output), { recursive: true });
writeFileSync(args.output, JSON.stringify({ ...summary, rows }));
console.log(JSON.stringify(summary));
