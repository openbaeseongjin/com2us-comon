/**
 * Paired, offline test. Observe a real release, let the actor process it and
 * apply its input, then fork BEFORE the next decision. Only plastic state is
 * reset. All branches have the same controller, world, and opponents.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { StrategyController } from './strategy-controller.mjs';

const { values: args } = parseArgs({
    options: Object.fromEntries(['model', 'seed', 'seat', 'output', 'ticks'].map((key) => [key, { type: 'string' }])),
});
const matchId = args.seed;
const seat = Number(args.seat ?? 0);
const ticks = Number(args.ticks ?? 80);
const cap = 5200;
assert.ok(matchId && args.model && args.output, 'Provide --model FILE --seed NAME --seat N --output FILE');
assert.ok(Number.isInteger(seat) && seat >= 0 && seat < 4);
assert.ok(Number.isSafeInteger(ticks) && ticks > 0 && ticks <= cap);
const seats = [...'abcd'].map((id) => ({ id, source: 'ai' }));
const id = seats[seat].id;
const seed = hashBytes(new TextEncoder().encode(matchId));
const codec = createValueCodec();
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const bytes = readFileSync(args.model);
const manifest = JSON.parse(bytes);
assert.ok(manifest.plastic, 'A strategy with plastic state is required');

// The reference sees the same view and nonplastic state as the reset actor.
// It does not submit any command to the game.
const { plastic: _parameters, ...frozen } = manifest;
const fixed = new StrategyController(frozen, { seed });

class Run {
    fixedChecks = 0;
    actor = new StrategyController(manifest, { seed });
    memory = this.actor.initial();
    resetEvery = false;
    eraseCredit = false;
    game = createSessionHost({
        matchId,
        seats,
        decide: (tick, i, read, state) => {
            if (i !== seat) {
                return defaultDecisions(tick, i, read, state);
            }
            const view = read();
            this.challenge = view.challenge?.playerId === id ? view.challenge.id : null;
            this.release = view.events.find((e) => e.type === 'release' && e.shadowId === undefined);
            if (this.resetEvery) {
                this.reset();
            }
            if (this.eraseCredit) {
                // Keep learned tempo and action traces, erase only the
                // outcome-conditioned fast weights before each decision.
                this.memory.plastic.association.fill(0);
                this.memory.plastic.modulation = 0;
            }
            const result = this.actor.decide(tick, view, state, this.memory);
            if (this.resetEvery) {
                const { plastic: _before, ...before } = this.memory;
                const { plastic: _after, ...after } = result.memory;
                const expected = fixed.decide(tick, view, state, before);
                assert.deepEqual(result.command, expected.command, 'Reset and frozen commands differ at ' + tick);
                assert.deepEqual(after, expected.memory, 'Reset and frozen state differ at ' + tick);
                this.fixedChecks++;
            }
            this.memory = result.memory;
            this.command = result.command;
            this.decision = result.option !== undefined;
            return this.command;
        },
        onInputs: (_tick, applied) => {
            this.applied = applied.get(id).length;
            assert.equal(this.applied, Number(!!this.command), 'Requested input was not applied');
        },
    });
    reset() {
        this.memory = { ...this.memory, plastic: this.actor.initial().plastic };
    }
    save() {
        return codec.encode({ identity: this.actor.identity, world: this.game.save(), memory: this.memory });
    }
    load(payload) {
        const saved = codec.decode(payload);
        assert.equal(saved.identity, this.actor.identity);
        assert.ok(this.actor.validate(saved.memory, saved.world.match.tick), 'Invalid saved actor state');
        this.game.load(saved.world);
        this.memory = saved.memory;
        assert.deepEqual(this.save(), payload, 'Checkpoint round trip changed state');
    }
}

// Simulation clock, seed and response order stay fixed. Events in the transition
// producing the checkpoint cannot have been affected by any future reset.
function collect() {
    const live = new Run();
    const cases = [];
    const tape = new Map();
    let first = null,
        firstEntry = null;
    try {
        while (!live.game.ended && live.game.tick < cap) {
            live.game.step();
            const t = live.game.tick;
            if (first === null && live.challenge !== null) {
                first = live.challenge;
                firstEntry = t - 1;
            }
            if (cases.some((c) => t > c.startTick && t <= c.startTick + ticks)) {
                tape.set(t, live.save());
            }
            if (first !== null && live.challenge === first && live.release && cases.length < 3) {
                const payload = live.save();
                cases.push({
                    release: cases.length + 1,
                    pattern: live.release.pattern,
                    releaseTick: t - 1,
                    startTick: t,
                    startHash: hash(payload),
                    count: live.memory.plastic.count,
                    payload,
                });
            }
            const finished = first !== null && (cases.length === 3 || live.game.summary(false).challenge?.id !== first);
            if (finished && (!cases.length || t >= cases.at(-1).startTick + ticks)) {
                break;
            }
        }
        return { cases, first, firstEntry, tape, through: live.game.tick };
    } finally {
        live.game.close();
    }
}

function branch(probe, mode, original, reference) {
    const run = new Run();
    const inputs = [];
    const metrics = {
        bossDamage: 0,
        taken: 0,
        deaths: 0,
        victory: false,
        aliveTicks: 0,
        evades: 0,
        airClears: 0,
        parries: 0,
        decisions: 0,
        requested: 0,
        applied: 0,
        illegal: 0,
        changedActions: 0,
        firstDifference: null,
        count: probe.count,
        releases: 0,
    };
    try {
        run.load(probe.payload);
        if (mode === 'resetOnce' || mode === 'resetEvery') {
            run.reset();
        }
        run.resetEvery = mode === 'resetEvery';
        run.eraseCredit = mode === 'noCredit';
        metrics.startCount = run.memory.plastic.count;
        let replayTicks = 0;
        while (!run.game.ended && run.game.tick < Math.min(cap, probe.startTick + ticks)) {
            run.game.step();
            const t = run.game.tick;
            if (mode === 'carried') {
                assert.deepEqual(run.save(), original.tape.get(t), 'Restored world or policy memory diverged at ' + t);
                replayTicks++;
            }
            // Never include a later life, second attempt or shadow role in the score.
            if (run.challenge !== original.first) {
                continue;
            }
            const offset = t - probe.startTick - 1;
            inputs.push(run.command);
            if (reference && offset < reference.length && !isDeepStrictEqual(reference[offset], run.command)) {
                metrics.changedActions++;
                metrics.firstDifference ??= t - 1;
            }
            metrics.aliveTicks++;
            metrics.count = run.memory.plastic.count;
            metrics.decisions += Number(run.decision);
            metrics.requested += Number(!!run.command);
            metrics.applied += run.applied;
            for (const e of run.game.snapshot(id).snapshot.events) {
                if (!Number.isInteger(e.id)) {
                    continue;
                }
                if (e.type === 'hit' && e.shadowId === undefined) {
                    metrics.bossDamage += e.damage;
                } else if (e.type === 'hurt') {
                    metrics.taken += e.damage;
                } else if (e.type === 'death') {
                    metrics.deaths++;
                } else if (e.type === 'victory') {
                    metrics.victory = true;
                } else if (e.type === 'evade') {
                    metrics.evades++;
                } else if (e.type === 'airClear') {
                    metrics.airClears++;
                } else if (e.type === 'parrySuccess') {
                    metrics.parries++;
                } else if (e.type === 'release' && e.shadowId === undefined) {
                    metrics.releases++;
                }
            }
        }
        if (mode === 'carried') {
            assert.equal(replayTicks, Math.min(ticks, original.through - probe.startTick));
            metrics.replayTicks = replayTicks;
        }
        if (run.resetEvery) {
            metrics.fixedChecks = run.fixedChecks;
            assert.equal(run.fixedChecks, run.game.tick - probe.startTick);
        }
        metrics.illegal = metrics.requested - metrics.applied;
        metrics.comparableTicks = reference ? Math.min(reference.length, inputs.length) : inputs.length;
        return { metrics, inputs };
    } finally {
        run.game.close();
    }
}

const original = collect();
const probes = original.cases.map((probe) => {
    const { payload: _payload, ...point } = probe;
    const carried = branch(probe, 'carried', original);
    return {
        ...point,
        carried: carried.metrics,
        noCredit: branch(probe, 'noCredit', original, carried.inputs).metrics,
        resetOnce: branch(probe, 'resetOnce', original, carried.inputs).metrics,
        resetEvery: branch(probe, 'resetEvery', original, carried.inputs).metrics,
    };
});
const report = {
    seed: matchId,
    seat,
    id,
    rng: seed,
    ticks,
    modelSha256: hash(bytes),
    firstEntry: original.firstEntry,
    through: original.through,
    probes,
};
mkdirSync(dirname(args.output), { recursive: true });
writeFileSync(args.output, JSON.stringify(report));
console.log(JSON.stringify(report));
