/** Paired evaluation from tick zero. No restoration, search, updates or input overrides. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { hashBytes } from '../vendor/gamekit/deterministic.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';
import { gearStats, ITEMS, UNARMED } from '../src/sim/gear.js';
import { hash, measures, readOutcome } from './evaluate-policy-skills.mjs';

const { values: args } = parseArgs({
    options: {
        ...Object.fromEntries(
            ['model', 'opponent', 'seeds', 'output', 'ticks', 'offset'].map((k) => [k, { type: 'string' }]),
        ),
        ...Object.fromEntries(['baseline', 'v4', 'trace'].map((k) => [k, { type: 'boolean' }])),
    },
});
const seeds = args.seeds?.split(',') ?? [];
const ticks = Number(args.ticks ?? 5200),
    offset = Number(args.offset ?? 0);
assert.ok(
    seeds.length && seeds.every((s) => s.trim()) && new Set(seeds).size === seeds.length && args.output,
    'Provide distinct --seeds and --output',
);
assert.ok(Number.isSafeInteger(ticks) && ticks > 0 && Number.isSafeInteger(offset) && offset >= 0);
assert.ok(args.baseline ? !args.model && !args.v4 : args.model, 'Use --baseline or --model FILE [--v4]');
const Strategy =
    (args.model && !args.v4) || args.opponent ? (await import('./strategy-controller.mjs')).StrategyController : null;
function load(path, Controller) {
    if (!path) {
        return null;
    }
    const bytes = readFileSync(path);
    return { Controller, model: JSON.parse(bytes), sha256: createHash('sha256').update(bytes).digest('hex') };
}
const candidate = load(args.model, args.v4 ? ContentPolicyController : Strategy);
const opponent = load(args.opponent, Strategy);
const seats = ['a', 'b', 'c', 'd'].map((id) => ({ id, source: 'ai' }));
const weaponName = (n) => (n === UNARMED ? null : ITEMS.find((x) => x.weapon === n)?.id);

class Race {
    constructor(seed, seat) {
        this.seed = seed;
        this.seat = seat;
        this.id = seats[seat].id;
        this.rng = hashBytes(new TextEncoder().encode(seed));
        this.events = [];
        this.trace = args.trace ? [] : undefined;
        this.metrics = {
            ...measures(),
            firstEntry: null,
            firstHit: null,
            firstKill: null,
            firstPickup: null,
            firstReturn: null,
            firstForge: null,
            firstWeaponForge: null,
            firstEquip: null,
            firstChallenge: null,
            challenges: 0,
            armedChallenges: 0,
            equips: 0,
            returns: 0,
            decisions: 0,
            requested: 0,
            applied: 0,
            illegal: 0,
            noCommand: 0,
        };
        this.encounter = { id: null, startHp: 0 };
        this.weapon = UNARMED;
        this.place = 'village';
        this.lastTick = 0;
        this.decisionMs = 0;
    }

    observe(view) {
        if (view.tick === 0) {
            return;
        }
        assert.equal(view.tick, ++this.lastTick);
        const m = this.metrics,
            tick = view.tick;
        const p = view.content.world.players[this.seat];
        assert.equal(p.id, this.id);
        readOutcome(view, this.id, m, this.encounter);
        for (const e of view.events) {
            if (e.id !== this.id && !Number.isInteger(e.id)) {
                continue;
            }
            this.events.push({ ...e, tick });
            if (e.type === 'world-return') {
                m.firstReturn ??= tick;
                m.returns++;
            } else if (e.type === 'world-gear' && e.intent === 'equip') {
                m.equips++;
            } else if (e.type === 'world-boss') {
                m.challenges++;
                m.armedChallenges += Number(p.weapon !== UNARMED);
            }
        }
        for (const [flag, key] of [
            ['enteredField', 'firstEntry'],
            ['huntHits', 'firstHit'],
            ['kills', 'firstKill'],
            ['pickups', 'firstPickup'],
            ['forges', 'firstForge'],
            ['weaponForges', 'firstWeaponForge'],
            ['enteredCastle', 'firstChallenge'],
        ]) {
            if (m[flag]) {
                m[key] ??= tick;
            }
        }
        if (this.weapon !== p.weapon) {
            this.weapon = p.weapon;
            this.events.push({ tick, type: 'weapon-change', weapon: weaponName(p.weapon) });
            if (p.weapon !== UNARMED) {
                m.firstEquip ??= tick;
            }
        }
        if (
            this.place !== p.place ||
            view.events.some(
                (e) =>
                    e.id === this.id && ['world-gear', 'world-treasure', 'hunt-pickup', 'hunt-kill'].includes(e.type),
            )
        ) {
            this.place = p.place;
            this.events.push({
                tick,
                type: 'progress',
                place: p.place,
                weapon: weaponName(p.weapon),
                bag: { ...p.bag },
                levels: { ...p.gear.levels },
                stats: gearStats(p),
                region: p.region,
                regionLevel: view.content.world.hunt.regions[p.region]?.level,
            });
        }
        if (view.winner) {
            this.events.push({ tick, type: 'match-end', winner: view.winner.playerId });
        }
    }

    run() {
        const m = this.metrics;
        const agents = seats.map((_, i) => {
            const source = i === this.seat ? candidate : i === (this.seat + 1) % 4 ? opponent : null;
            return source && new source.Controller(source.model, { seed: this.rng });
        });
        const memory = agents.map((a) => a?.initial());
        let requested = false;
        const game = createSessionHost({
            matchId: this.seed,
            seats,
            decide: (tick, seat, read, state) => {
                const controlled = seat === this.seat;
                if (!controlled && !agents[seat]) {
                    return defaultDecisions(tick, seat, read, state);
                }
                // The current view contains the previous tick's authoritative events.
                const view = read();
                if (controlled) {
                    this.observe(view);
                }
                const start = performance.now();
                const result = agents[seat]
                    ? agents[seat].decide(tick, view, state, memory[seat])
                    : { command: defaultDecisions(tick, seat, () => view, state) };
                if (agents[seat]) {
                    memory[seat] = result.memory;
                }
                if (controlled) {
                    this.decisionMs += performance.now() - start;
                    requested = !!result.command;
                    m.requested += Number(requested);
                    m.noCommand += Number(!requested);
                    m.decisions += Number(!agents[seat] || result.option !== undefined || !!result.selection);
                    if (this.trace && result.option !== undefined) {
                        this.trace.push({ tick, option: structuredClone(result.option) });
                    }
                }
                return result.command;
            },
            onInputs: (_tick, applied) => {
                const count = applied.get(this.id).length;
                m.applied += count;
                if (requested && !count) {
                    m.illegal++;
                }
            },
        });
        try {
            const initialHash = hash(game.save());
            const start = performance.now();
            while (!game.ended && game.tick < ticks) {
                game.step();
            }
            this.observe(game.snapshot(this.id).snapshot);
            const wallMs = performance.now() - start;
            const winner = game.summary(false).winner?.playerId ?? null;
            assert.equal(!!winner, game.ended);
            assert.equal(game.tick, this.lastTick);
            assert.equal(m.applied + m.illegal, m.requested);
            Object.assign(m, {
                elapsedTicks: game.tick,
                winner,
                timeout: !game.ended,
                endPlace: this.place,
                finalWeapon: weaponName(this.weapon),
            });
            return {
                seed: this.seed,
                seat: this.seat,
                id: this.id,
                rng: this.rng,
                initialHash,
                wallMs,
                decisionMs: this.decisionMs,
                metrics: m,
                events: this.events,
                trace: this.trace,
            };
        } finally {
            game.close();
        }
    }
}

const report = {
    seeds,
    ticks,
    offset,
    kind: args.baseline ? 'baseline' : args.v4 ? 'v4' : 'strategy',
    modelSha256: candidate?.sha256 ?? null,
    opponentSha256: opponent?.sha256 ?? null,
    races: [],
};
mkdirSync(dirname(args.output), { recursive: true });
for (const [index, seed] of seeds.entries()) {
    const race = new Race(seed, (index + offset) % 4).run();
    report.races.push(race);
    writeFileSync(args.output, JSON.stringify(report));
    console.log(JSON.stringify({ seed, seat: race.seat, ...race.metrics }));
}
