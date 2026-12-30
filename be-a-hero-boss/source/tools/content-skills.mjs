import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { serialize, deserialize } from 'node:v8';
import { recordStep } from './content-record.mjs';
import { hashBytes } from '../vendor/gamekit/deterministic.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicyController as Controller } from '../src/sim/policy/content-controller.js';
import {
    collectNaturalCheckpoints,
    selectCases,
    hash,
    measures,
    ownHealth,
    passed,
    readOutcome,
    diagnosticLimits,
} from './evaluate-policy-skills.mjs';

const { values: options } = parseArgs({
    options: {
        ...Object.fromEntries(
            [
                'model',
                'seed',
                'seeds',
                'skills',
                'capture-ticks',
                'run-ticks',
                'max-cases',
                'offset',
                'per-seat',
                'decisions',
                'replicas',
                'cache',
                'gamma',
                'output',
            ].map((key) => [key, { type: 'string' }]),
        ),
        ...Object.fromEntries(
            ['init', 'hybrid', 'eval', 'greedy', 'baseline'].map((key) => [key, { type: 'boolean' }]),
        ),
        opponent: { type: 'string', multiple: true },
    },
});
function integer(name, fallback, min = 1) {
    const value = Number(options[name] ?? fallback);
    assert.ok(Number.isSafeInteger(value) && value >= min, 'Invalid --' + name);
    return value;
}
const seed = integer('seed', 1, 0);
const gamma = Number(options.gamma ?? 0.999);
assert.ok(gamma > 0 && gamma <= 1);
assert.ok(options.output, 'Specify --output');
const training = !options.eval && !options.baseline;
const shifted = process.execArgv.some((arg) => arg.includes('content-variant.mjs'));
const bytesHash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function loadModel(path) {
    const bytes = readFileSync(path);
    return { model: JSON.parse(bytes.toString('utf8')), sha256: bytesHash(bytes) };
}

// Natural checkpoints must never be reused across changed rules or preloaded
// content variants. FP32 / hybrid learners may share a world, not weights.
function simulationFingerprint() {
    const hash = createHash('sha256').update(JSON.stringify(process.execArgv));
    const files = ['./evaluate-policy-skills.mjs', '../vendor/gamekit/deterministic.js'];
    for (const dir of ['../src/sim/', '../src/session/']) {
        for (const file of readdirSync(new URL(dir, import.meta.url), { recursive: true }).sort()) {
            if (file.endsWith('.js')) {
                files.push(dir + file.replaceAll('\\', '/'));
            }
        }
    }
    if (shifted) {
        files.push('./content-variant.mjs');
    }
    for (const path of files) {
        hash.update(path).update(readFileSync(new URL(path, import.meta.url)));
    }
    return hash.digest('hex');
}

function checkpoints(request) {
    if (options.cache && existsSync(options.cache)) {
        const cached = deserialize(readFileSync(options.cache));
        assert.deepEqual(cached.request, request, 'Use a separate --cache file for each capture configuration');
        return cached.input;
    }
    const input = collectNaturalCheckpoints(request);
    if (options.cache) {
        writeFileSync(options.cache, serialize({ request, input }), { flag: 'wx' });
    }
    return input;
}

// Episode-local, bounded milestones. Repeatedly crossing a portal, killing or
// harvesting cannot generate more shaping credit. No preference for a weapon
// or a timing script. Only a real winner closes the return.
function potential(m, skill) {
    // The encounter diagnostic measures one actual hit. A portal or pickup
    // elsewhere is not evidence of hitting the nearby monster.
    if (skill === 'encounter') {
        return Number(m.huntHits > 0) - 0.25 * Number(m.falls > 0);
    }
    return (
        0.15 * Number(m.enteredField) +
        0.08 * Number(m.huntHits > 0) +
        0.08 * Number(m.kills > 0) +
        0.12 * Number(m.pickups > 0) +
        0.12 * Number((skill === 'craft' ? m.weaponForges : m.forges) > 0) +
        0.05 * Number(m.offerings > 0) +
        0.1 * Number(m.enteredShadow) +
        0.1 * Number(m.shadowDamage > 0) +
        0.15 * Number(m.enteredCastle) +
        0.15 * Number(m.parries + m.evades + m.airClears + m.guarded > 0) +
        0.4 * Math.min(1, m.bossDamage / 1000) -
        0.15 * Math.min(1, m.damageTaken / 100) -
        0.25 * Number(m.falls > 0)
    );
}

function episode(entry, candidate, opponents, runTicks, decisionLimit, replica) {
    const { id, matchId, seats, skill } = entry;
    const rng = hashBytes(
        new TextEncoder().encode(JSON.stringify([seed, matchId, id, skill, entry.tick, ...(replica ? [replica] : [])])),
    );
    const controller = candidate ? new Controller(candidate.model, { seed: rng, greedy: options.greedy }) : null;
    let memory = controller?.initial();
    const rivals = opponents.map(({ model }) => (model ? new Controller(model, { seed: rng }) : null));
    const opponentFor = seats.map((_, i) =>
        rivals.length ? rivals[((i + seats.length - entry.seat - 1) % seats.length) % rivals.length] : null,
    );
    const memories = opponentFor.map((r) => r?.initial());
    const steps = [];
    let decisions = 0,
        requested = false,
        illegal = 0;
    const game = createSessionHost({
        matchId,
        seats,
        decide(tick, seat, read, state) {
            if (seat !== entry.seat || !controller) {
                const rival = seat !== entry.seat && opponentFor[seat];
                if (!rival) {
                    return defaultDecisions(tick, seat, read, state);
                }
                const response = rival.decide(tick, read(), state, memories[seat]);
                memories[seat] = response.memory;
                return response.command;
            }
            const view = read();
            assert.equal(view.id, id);
            const result = training
                ? controller.trace(tick, view, state, memory)
                : controller.decide(tick, view, state, memory);
            if (training) {
                steps.push(recordStep({ result, memory }));
            }
            decisions += Number(!!result.selection);
            memory = result.memory;
            requested = !!result.command;
            return result.command;
        },
        onInputs(_tick, applied) {
            if (requested && !applied.get(id).length) {
                illegal++;
            }
        },
    });
    try {
        assert.equal(hash(entry.checkpoint), entry.digest);
        game.load(entry.checkpoint);
        assert.equal(hash(game.save()), entry.digest);
        const initial = game.snapshot(id).snapshot;
        const player = (v) => v.content.world.players.find((p) => p.id === id);
        const p0 = player(initial);
        const encounter =
            initial.challenge?.playerId === id && p0.place === 'castle'
                ? { id: initial.challenge.id, startHp: initial.battle.boss.hp }
                : { id: null, startHp: 0 };
        const metrics = { ...measures(), equips: 0, firstForge: null, firstEntry: null, firstChallenge: null };
        let view = initial,
            successAt = null,
            phi = 0;
        while (!game.ended && game.tick - entry.tick < runTicks && decisions < decisionLimit) {
            game.step();
            view = game.snapshot(id).snapshot;
            readOutcome(view, id, metrics, encounter);
            metrics.equips += view.events.filter(
                (e) => e.id === id && e.type === 'world-gear' && e.intent === 'equip',
            ).length;
            const elapsed = game.tick - entry.tick;
            if (metrics.forges) {
                metrics.firstForge ??= elapsed;
            }
            if (metrics.enteredField) {
                metrics.firstEntry ??= elapsed;
            }
            if (metrics.enteredCastle) {
                metrics.firstChallenge ??= elapsed;
            }
            if (passed(skill, metrics)) {
                successAt ??= elapsed;
            }
            if (training) {
                const next = game.ended ? 0 : potential(metrics, skill);
                steps.at(-1).reward = (game.ended ? (metrics.won ? 8 : -2) : 0) + gamma * next - phi;
                phi = next;
            }
        }
        const terminal = !!view.winner;
        assert.equal(terminal, game.ended);
        const bootstrap = training && !terminal ? controller.trace(game.tick, view, view.state, memory).ctx.value : 0;
        assert.ok(Number.isFinite(bootstrap));
        const end = player(view);
        Object.assign(metrics, {
            seed: entry.seed,
            replica,
            seat: entry.seat,
            id,
            skill,
            checkpointTick: entry.tick,
            checkpointDigest: entry.digest,
            elapsedTicks: game.tick - entry.tick,
            decisions,
            illegal,
            success: passed(skill, metrics),
            successAt,
            initialHp: ownHealth(initial, p0),
            finalHp: ownHealth(view, end),
            initialWeapon: p0.weapon,
            finalWeapon: end.weapon,
            startPlace: p0.place,
            endPlace: end.place,
            winner: view.winner?.playerId ?? null,
        });
        return { steps, bootstrap, terminal, metrics };
    } finally {
        game.close();
    }
}

function run() {
    assert.ok(!training || !options.greedy, 'Training requires samples');
    const candidate = options.baseline ? null : loadModel(options.model);
    assert.ok(!training || !candidate.model.quantized, 'Train the canonical FP32 model');
    const opponents = (options.opponent ?? []).map((path) =>
        path === 'incumbent' ? { model: null, sha256: 'incumbent' } : loadModel(path),
    );
    assert.ok(opponents.length <= 3);
    const request = {
        simulation: simulationFingerprint(),
        seeds: (options.seeds ?? 'train-a').split(','),
        skills: (options.skills ?? 'travel,hunt').split(','),
        captureTicks: integer('capture-ticks', 125),
        perSeat: integer('per-seat', 1),
    };
    assert.ok(request.seeds.every(Boolean) && request.skills.every((s) => Object.hasOwn(diagnosticLimits, s)));
    const runTicks = integer('run-ticks', 32);
    const decisions = integer('decisions', runTicks);
    const offset = integer('offset', 0, 0);
    const maxCases = integer('max-cases', Number.MAX_SAFE_INTEGER);
    const { captures, races } = checkpoints(request);
    const sorted = selectCases(captures, request.skills);
    const cases = Array.from(
        { length: Math.min(sorted.length, maxCases) },
        (_, i) => sorted[(i + offset) % sorted.length],
    );
    const coverage = request.skills.map((skill) => ({
        skill,
        collected: captures.filter((e) => e.skill === skill).length,
        evaluated: cases.filter((e) => e.skill === skill).length,
    }));
    const replicas = integer('replicas', 1);
    const meta = {
        replicas,
        content: shifted ? 'shift-v1' : 'base',
        request,
        races,
        coverage,
        seed,
        gamma,
        runTicks,
        decisions,
        offset,
        training,
        greedy: !!options.greedy,
        modelSha256: candidate?.sha256 ?? null,
        opponents: opponents.map((o) => o.sha256),
    };
    writeFileSync(options.output, JSON.stringify(meta).slice(0, -1) + ',"episodes":[');
    for (const [i, entry] of cases.entries()) {
        for (let replica = 0; replica < replicas; replica++) {
            const output = episode(entry, candidate, opponents, runTicks, decisions, replica);
            appendFileSync(options.output, (i || replica ? ',' : '') + JSON.stringify(output));
        }
    }
    appendFileSync(options.output, ']}\n');
    console.log(JSON.stringify(coverage));
}

if (options.init) {
    writeFileSync(options.output, JSON.stringify(Controller.createModel({ seed, hybrid: options.hybrid })));
} else {
    run();
}
