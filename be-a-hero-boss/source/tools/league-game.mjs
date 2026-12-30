/** Four V4 policies share one ordinary game. All observations come from their
 * own input callbacks. Only the requested seats contribute on-policy traces. */
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { gzipSync } from 'node:zlib';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';
import { PolicyEpisode } from '../vendor/gamekit/policy-training.js';
import { recordStep } from './content-record.mjs';
import { collectNaturalCheckpoints, diagnosticLimits, hash, measures, readOutcome } from './evaluate-policy-skills.mjs';

const request = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { matchId, models, seed, learn, ticks, output, curriculum, shaping = false, gamma = 0.999 } = request;
const roster = [...'abcd'].map((id) => ({ id, source: 'ai' }));
assert.ok(typeof matchId === 'string' && matchId && output && Number.isSafeInteger(seed));
assert.ok(Number.isSafeInteger(ticks) && ticks > 0 && gamma > 0 && gamma <= 1);
assert.ok(Array.isArray(models) && models.length === 4);
assert.ok(Array.isArray(learn) && new Set(learn).size === learn.length);
assert.ok(learn.every((i) => Number.isInteger(i) && typeof models[i] === 'string'));
assert.ok(!shaping || learn.length, 'No shaping in evaluation');
assert.ok(!curriculum || learn.length === 4, 'Curriculum must hand all seats to learners');
const { focusOnly = false, captureIndex = 0 } = request;
assert.ok(typeof focusOnly === 'boolean' && (!focusOnly || curriculum === 'encounter'), 'Invalid focusOnly');
assert.ok(Number.isSafeInteger(captureIndex) && captureIndex >= 0 && (!captureIndex || curriculum === 'encounter'));
const { saveRecovery, revisitTicks = 64, finishCache } = request;
assert.ok(!saveRecovery || (!curriculum && learn.length && Number.isSafeInteger(revisitTicks) && revisitTicks > 0));

// Reject an old state after an engine update or a change to the variant loader.
function fingerprint() {
    const digest = createHash('sha256').update(JSON.stringify(process.execArgv));
    for (const dir of ['../src/sim/', '../src/session/', '../vendor/gamekit/']) {
        for (const name of readdirSync(new URL(dir, import.meta.url), { recursive: true }).sort()) {
            if (name.endsWith('.js')) {
                const file = dir + name.replaceAll('\\', '/');
                digest.update(file).update(readFileSync(new URL(file, import.meta.url)));
            }
        }
    }
    return digest.update(readFileSync(new URL('./content-variant.mjs', import.meta.url))).digest('hex');
}

function saveState(file, kind, state) {
    const metadata = { ...state, kind, fingerprint: fingerprint(), digest: hash(state.checkpoint) };
    writeFileSync(file, serialize(metadata));
    return metadata.digest;
}

function loadState(file, kind) {
    const row = deserialize(readFileSync(file));
    assert.equal(row.kind, kind);
    assert.equal(row.fingerprint, fingerprint(), 'Changed simulation; recapture curriculum state');
    assert.equal(row.digest, hash(row.checkpoint), 'Changed curriculum checkpoint');
    assert.equal(row.tick, row.checkpoint.match.tick);
    assert.equal(row.matchId, row.checkpoint.match.matchId);
    assert.ok(row.seat >= 0 && row.seat < 4 && Number.isInteger(row.seat));
    return { ...row, seats: roster };
}

function finish(captureTicks) {
    const { beforeWin = 80 } = request;
    assert.ok(Number.isSafeInteger(beforeWin) && beforeWin > 0);
    const host = createSessionHost({ matchId, seats: roster });
    try {
        const ring = [];
        while (!host.ended && host.tick < captureTicks) {
            if (host.tick % 32 === 0) {
                ring.push({ tick: host.tick, save: host.save() });
                if (ring.length > Math.ceil(beforeWin / 32) + 7) {
                    ring.shift();
                }
            }
            host.step();
        }
        if (!host.ended || host.tick <= beforeWin) {
            return null;
        }
        const seat = roster.findIndex((s) => s.id === host.summary(false).winner.playerId);
        // A committed strike can kill the boss without a single new decision.
        // Probe the real world with no inputs, then step back if already decided.
        for (let extra = 0; extra <= 192; extra += 64) {
            const tick = host.tick - beforeWin - extra;
            const prior = ring.findLast((sample) => sample.tick <= tick);
            if (!prior) {
                break;
            }
            const replay = createSessionHost({ matchId, seats: roster });
            const idle = createSessionHost({ matchId, seats: roster, decide: () => null });
            try {
                replay.load(prior.save);
                while (replay.tick < tick) {
                    replay.step();
                }
                const checkpoint = replay.save();
                if (request.requireDecision) {
                    idle.load(checkpoint);
                    while (!idle.ended && idle.tick < tick + ticks + extra) {
                        idle.step();
                    }
                    if (idle.ended) {
                        continue;
                    }
                }
                return { matchId, seats: roster, checkpoint, tick, seat, extra };
            } finally {
                replay.close();
                idle.close();
            }
        }
        return null;
    } finally {
        host.close();
    }
}

// Stop as soon as the requested encounter is reached. Save only one live
// checkpoint, never a fabricated position, queued attack or attack in flight.
function encounter(captureTicks) {
    const seat = learn[0];
    const host = createSessionHost({ matchId, seats: roster });
    const positions = new Set();
    try {
        while (!host.ended && host.tick < captureTicks) {
            host.step();
            const { world } = host.summary();
            const player = world.players[seat];
            const hero = player.battle?.hero;
            if (
                host.ended ||
                player.place !== 'field' ||
                !hero?.hp ||
                hero.attack ||
                hero.charging ||
                player.battle.queued
            ) {
                continue;
            }
            const distance = (m) => Math.hypot(m.x - hero.x, m.y - hero.y);
            const target = world.hunt.monsters
                .filter((m) => m.hp > 0 && distance(m) <= 85)
                .sort((a, b) => distance(a) - distance(b))[0];
            if (!target) {
                continue;
            }
            // Ignore stationary frames and sub-unit jitter from the solver.
            const position = [Math.round(hero.x), Math.round(hero.y)];
            const key = position.join(',');
            if (positions.has(key)) {
                continue;
            }
            positions.add(key);
            if (positions.size > captureIndex) {
                const encounterStart = {
                    captureIndex,
                    x: hero.x,
                    y: hero.y,
                    target: target.id,
                    targetHp: target.hp,
                    distance: distance(target),
                    positionHash: hash(position),
                };
                return { matchId, seats: roster, checkpoint: host.save(), tick: host.tick, seat, encounterStart };
            }
        }
        return null;
    } finally {
        host.close();
    }
}

function opening() {
    if (!curriculum) {
        return { matchId, seats: roster, tick: 0, seat: null };
    }
    const { captureTicks = curriculum === 'finish' ? 5200 : 2400 } = request;
    assert.ok(Number.isSafeInteger(captureTicks) && captureTicks > 0);
    if (curriculum === 'finish') {
        if (finishCache && existsSync(finishCache)) {
            const saved = loadState(finishCache, 'finish');
            assert.equal(saved.matchId, matchId);
            assert.equal(saved.beforeWin, request.beforeWin ?? 80);
            assert.equal(saved.probeTicks, request.requireDecision ? ticks : 0);
            assert.ok(saved.tick + saved.beforeWin <= captureTicks);
            return saved;
        }
        const sample = finish(captureTicks);
        if (sample && finishCache) {
            saveState(finishCache, 'finish', {
                ...sample,
                beforeWin: request.beforeWin ?? 80,
                probeTicks: request.requireDecision ? ticks : 0,
            });
        }
        return sample;
    }
    if (curriculum === 'recovery') {
        return loadState(request.recoveryFile, 'recovery');
    }
    if (curriculum === 'encounter') {
        return encounter(captureTicks);
    }
    assert.ok(Object.hasOwn(diagnosticLimits, curriculum), 'Unknown curriculum');
    const { captures } = collectNaturalCheckpoints({ seeds: [matchId], skills: [curriculum], captureTicks });
    if (!captures.length) {
        return null;
    }
    return captures.find((row) => row.seat === learn[0]) ?? captures[(seed >>> 0) % captures.length];
}

// Auxiliary training only. Bounded, once per outcome, zero potential at a
// true terminal. A timeout never becomes a scripted victory or defeat.
function potential(m) {
    if (curriculum === 'encounter') {
        // Actual HP removed from a single monster life, then the first
        // confirmed kill. Neither moving nor repeatedly entering earns credit.
        return 0.5 * m.bestDamageFraction + 0.5 * Number(m.kills > 0);
    }
    return (
        0.05 * Number(m.enteredField) +
        0.1 * Number(m.huntHits > 0) +
        0.1 * Number(m.kills > 0) +
        0.1 * Number(m.pickups > 0) +
        0.1 * Number(m.forges > 0) +
        0.1 * Number(m.enteredCastle) +
        0.1 * Number(m.shadowDamage > 0) +
        0.35 * Math.min(1, m.bossDamage / 7200)
    );
}

function recorder(seat) {
    const episode = new PolicyEpisode({ seat, startTick: start.tick, gamma });
    const info = { steps: [] };
    const buffer = [];
    if (request.stream) {
        info.file = resolve(output + '.' + seat + '.jsonl.gz');
        writeFileSync(info.file, '');
    }
    function flush() {
        if (buffer.length) {
            // RFC 1952 permits concatenated members; Python gzip reads across them.
            appendFileSync(info.file, gzipSync(buffer.join(''), { level: 1 }));
            buffer.length = 0;
        }
    }
    function add(step) {
        if (request.stream) {
            buffer.push(JSON.stringify(step) + '\n');
            if (buffer.length >= 32) {
                flush();
            }
        } else {
            info.steps.push(step);
        }
    }
    return { episode, info, flush, add };
}

const start = opening();
if (!start) {
    assert.ok(curriculum && learn.length && !output.endsWith('.gz'));
    writeFileSync(output, JSON.stringify({ matchId, unavailable: curriculum }));
    process.exit(0);
}
const seats = start.seats;
const metrics = seats.map(() => ({
    ...measures(),
    decisions: 0,
    illegal: 0,
    firstHitTick: null,
    firstKillTick: null,
    sameTargetHit: false,
    repeatHits: 0,
    maxHitsOnOne: 0,
    bestDamageFraction: 0,
}));
const hits = seats.map(() => new Map());
const encounters = seats.map(() => ({ id: null, startHp: 0 }));
const traces = new Map((focusOnly ? [start.seat] : learn).map((i) => [i, recorder(i)]));
const controllers = models.map((path) =>
    path === null ? null : new ContentPolicyController(JSON.parse(readFileSync(path, 'utf8')), { seed }),
);
// The controller XORs this shared seed with the player ID hash, then indexes
// stateless draws by tick and factor. No sequential RNG is shared across seats.
const memories = controllers.map((c) => c?.initial());
const requested = seats.map(() => false);
const recent = [];
let recovery = null;

function captureFailure(seat, triggerTick, reason) {
    if (!saveRecovery || recovery || seat === undefined) {
        return;
    }
    const offset = Math.min(revisitTicks, Math.max(1, Math.floor(triggerTick / 2)));
    const sample = recent.findLast((s) => s.tick <= triggerTick - offset);
    assert.ok(sample && sample.tick < triggerTick);
    const state = { matchId, seat, triggerTick, reason, tick: sample.tick };
    const digest = saveState(saveRecovery, 'recovery', { ...state, checkpoint: sample.checkpoint });
    recovery = { ...state, digest, file: resolve(saveRecovery) };
    recent.length = 0;
}

function observeHunt(i, view) {
    const m = metrics[i];
    const targets = hits[i];
    const monsters = view.content.world.hunt.monsters;
    for (const event of view.events) {
        if (event.id !== view.id) {
            continue;
        }
        if (event.type === 'hunt-kill') {
            m.firstKillTick ??= view.tick;
        }
        if (event.type !== 'hunt-hit' || !(event.damage > 0)) {
            continue;
        }
        const target = monsters.find((monster) => monster.id === event.monster);
        assert.ok(target?.maxHp > 0, 'Missing confirmed hunt target');
        const record = targets.get(target.id) ?? { count: 0, damage: 0, tick: -Infinity };
        m.firstHitTick ??= view.tick;
        const elapsed = view.tick - record.tick;
        if (elapsed > 0 && elapsed <= 80) {
            m.sameTargetHit = true;
            m.repeatHits++;
        }
        record.tick = view.tick;
        record.count++;
        record.damage += event.damage;
        targets.set(target.id, record);
        m.maxHitsOnOne = Math.max(m.maxHitsOnOne, record.count);
        m.bestDamageFraction = Math.max(m.bestDamageFraction, Math.min(1, record.damage / target.maxHp));
    }
    // A rival can also finish this target. A respawn reuses the spawn ID.
    for (const id of targets.keys()) {
        if (!monsters.some((monster) => monster.id === id && monster.hp > 0)) {
            targets.delete(id);
        }
    }
}

function observe(i, view) {
    const m = metrics[i];
    if (view.tick === start.tick) {
        if (view.challenge?.playerId === view.id) {
            encounters[i] = { id: view.challenge.id, startHp: view.battle.boss.hp };
        }
        return;
    }
    readOutcome(view, view.id, m, encounters[i]);
    observeHunt(i, view);
    if (traces.has(i)) {
        if (m.falls) {
            captureFailure(i, view.tick, 'fall');
        }
        const trace = traces.get(i);
        trace.add(
            trace.episode.advance({
                seat: i,
                tick: view.tick,
                reward: view.winner ? (m.won ? 1 : -1 / 3) : 0,
                terminal: !!view.winner,
                potential: shaping ? potential(m) : 0,
            }),
        );
    }
}

const game = createSessionHost({
    matchId: start.matchId,
    seats,
    decide(tick, i, read, state) {
        const view = read();
        assert.equal(view.id, seats[i].id);
        observe(i, view);
        const actor = controllers[i];
        if (!actor) {
            const action = defaultDecisions(tick, i, () => view, state);
            requested[i] = !!action;
            return action;
        }
        const memory = memories[i];
        const result = traces.has(i) ? actor.trace(tick, view, state, memory) : actor.decide(tick, view, state, memory);
        if (traces.has(i)) {
            traces.get(i).episode.record({ seat: i, tick, step: recordStep({ result, memory }) });
        }
        memories[i] = result.memory;
        metrics[i].decisions += Number(!!result.selection);
        requested[i] = !!result.command;
        return result.command;
    },
    onInputs(_tick, applied) {
        seats.forEach(({ id }, i) => {
            if (requested[i] && !applied.get(id).length) {
                metrics[i].illegal++;
            }
        });
    },
});
try {
    if (start.checkpoint) {
        game.load(start.checkpoint);
    }
    const initialHash = hash(game.save());
    if (start.checkpoint) {
        assert.equal(initialHash, hash(start.checkpoint));
    }
    while (!game.ended && game.tick - start.tick < ticks + (start.extra ?? 0)) {
        if (saveRecovery && !recovery && game.tick % 32 === 0) {
            recent.push({ tick: game.tick, checkpoint: game.save() });
            if (recent.length > Math.ceil(revisitTicks / 32) + 1) {
                recent.shift();
            }
        }
        game.step();
    }
    const winner = game.ended ? seats.findIndex((s) => s.id === game.summary(false).winner.playerId) : null;
    assert.notEqual(winner, -1);
    for (const [i, { id }] of seats.entries()) {
        const view = game.snapshot(id).snapshot;
        observe(i, view);
        assert.equal(metrics[i].won, winner === i);
        const trace = traces.get(i);
        if (trace) {
            trace.flush();
            const bootstrap = game.ended ? 0 : controllers[i].trace(game.tick, view, view.state, memories[i]).ctx.value;
            Object.assign(trace.info, trace.episode.finish({ tick: game.tick, bootstrap }));
            assert.equal(trace.info.count, game.tick - start.tick);
            assert.equal(trace.info.terminal, game.ended);
        }
    }
    captureFailure(
        learn.find((i) => i !== winner),
        game.tick,
        game.ended ? 'defeat' : 'timeout',
    );
    const report = {
        matchId: start.matchId,
        recovery,
        initialHash,
        startTick: start.tick,
        rewoundTicks: start.extra ?? 0,
        curriculumSeat: start.seat,
        encounterStart: start.encounterStart,
        ticks: game.tick,
        winner,
        metrics,
        episodes: Array.from(traces.values(), (t) => t.info),
    };
    const json = JSON.stringify(report);
    writeFileSync(output, output.endsWith('.gz') ? gzipSync(json) : json);
} finally {
    game.close();
}
