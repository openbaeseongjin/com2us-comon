import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { WorldPolicySpace } from '../src/sim/policy/world-space.js';
import { WorldPolicyController } from '../src/sim/policy/world-controller.js';
import { gearValue, UNARMED } from '../src/sim/gear.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { performance } from 'node:perf_hooks';

const IDS = ['red', 'blue', 'gold', 'green'];
const sizes = WorldPolicySpace.factorSizes;
const observationFloats = WorldPolicySpace.selfCount + WorldPolicySpace.entityCount * WorldPolicySpace.entityWidth;
const maskFloats = sizes.reduce((sum, n) => sum + n, 0);
const gamma = 0.999,
    lambda = 0.99;
const clamp = (v) => Math.min(1, Math.max(0, v || 0));

class RolloutRecord {
    static encode(trace, out, hiddenSize) {
        const { obs, rows, ctx, own, selected } = trace;
        let at = 0;
        const append = (x) => {
            out.set(x, at);
            at += x.length;
        };
        append(obs.self);
        append(obs.entities);
        append(obs.mask);
        append(own.hidden);
        const factors = selected?.factors || [0, 0, 0, 0, 0, 0];
        append(factors);
        let legal = rows;
        const map = new Float32Array(sizes[1]).fill(-1);
        for (let i = 0; i < sizes.length; i++) {
            const mask = new Float32Array(sizes[i]);
            if (!selected) {
                mask[0] = 1;
            } else {
                for (const row of legal) {
                    mask[row.factors[i]] = 1;
                    if (i === 1 && Number.isInteger(row.entity)) {
                        map[row.factors[i]] = row.entity;
                    }
                }
                legal = legal.filter((row) => row.factors[i] === factors[i]);
            }
            append(mask);
        }
        if (selected && legal.length !== 1) {
            throw new Error('Nonunique selected action');
        }
        append(map);
        append([selected?.logProb || 0, ctx.value, Number(!!selected), 0]);
        if (at !== RolloutRecord.width(hiddenSize)) {
            throw new Error('Invalid rollout row');
        }
    }
    static width(hidden) {
        return observationFloats + WorldPolicySpace.entityCount + hidden + sizes.length + maskFloats + sizes[1] + 4;
    }
    static potential(view) {
        const p = view.content.world.players.find((x) => x.id === view.id);
        if (!p) {
            return 0;
        }
        const hero = p.battle?.hero ?? (p.place === 'castle' ? view.battle?.hero : null);
        return (
            0.15 * clamp((hero?.hp ?? p.hp) / (hero?.maxHp ?? 100)) +
            0.2 * clamp((p.bag.fang + p.bag.shard + 2 * p.bag.heart) / 16) +
            0.4 * clamp(gearValue(p) / 30) +
            0.2 * Number(p.weapon !== UNARMED) +
            (p.place === 'castle' && view.battle?.boss
                ? 1 * (1 - clamp(view.battle.boss.hp / view.battle.boss.maxHp))
                : 0)
        );
    }
}

class RolloutEpisode {
    constructor({ model, matchId, seed, maxTicks, candidateSeat, opponent }) {
        this.model = model;
        this.matchId = matchId;
        this.maxTicks = maxTicks;
        this.seats = candidateSeat === -1 ? [0, 1, 2, 3] : [candidateSeat];
        this.controller = new WorldPolicyController(model, { seed });
        this.opponent = opponent ? new WorldPolicyController(opponent, { seed: seed + 271 }) : null;
        this.memory = IDS.map(() => this.controller.initial());
        this.opponentMemory = IDS.map(() => this.opponent?.initial());
        this.width = RolloutRecord.width(this.controller.hiddenSize);
        this.frames = this.seats.map(() => new Float32Array(maxTicks * this.width));
        this.lengths = this.seats.map(() => 0);
        this.lastPotential = this.seats.map(() => 0);
        this.stats = { events: {}, firstEntry: {}, firstForge: {}, maxBossDamage: {}, sampled: 0, continuation: 0 };
        this.events = [];
        this.host = createSessionHost({
            matchId,
            seats: IDS.map((id) => ({ id, source: 'ai' })),
            decide: (tick, seat, read, state) => this.decide(tick, seat, read(), state),
            output: (id) =>
                id === IDS[0]
                    ? {
                          emit: (e) => {
                              if (e.type === 'content') {
                                  this.events.push(...e.events);
                              }
                          },
                          publish() {},
                          emitFrameBoundary() {},
                      }
                    : null,
        });
    }
    decide(tick, seat, view, state) {
        const n = this.seats.indexOf(seat);
        if (n < 0) {
            if (!this.opponent) {
                return defaultDecisions(tick, seat, () => view, state);
            }
            const out = this.opponent.decide(tick, view, state, this.opponentMemory[seat]);
            this.opponentMemory[seat] = out.memory;
            return out.command;
        }
        const index = this.lengths[n],
            phi = RolloutRecord.potential(view),
            frame = this.frames[n];
        if (index) {
            frame[index * this.width - 1] = gamma * phi - this.lastPotential[n];
        }
        this.lastPotential[n] = phi;
        if (view.content.world.players[seat]?.place === 'castle' && view.battle?.boss) {
            this.stats.maxBossDamage[seat] = Math.max(
                this.stats.maxBossDamage[seat] || 0,
                1 - clamp(view.battle.boss.hp / view.battle.boss.maxHp),
            );
        }
        const out = this.controller.decide(tick, view, state, this.memory[seat], (trace) => {
            RolloutRecord.encode(
                trace,
                frame.subarray(index * this.width, (index + 1) * this.width),
                this.controller.hiddenSize,
            );
            this.stats[trace.selected ? 'sampled' : 'continuation']++;
        });
        this.memory[seat] = out.memory;
        this.lengths[n]++;
        return out.command;
    }
    run(dir) {
        const started = performance.now();
        try {
            while (!this.host.ended && this.host.tick < this.maxTicks) {
                this.events.length = 0;
                this.host.step();
                for (const event of this.events) {
                    this.stats.events[event.type] = (this.stats.events[event.type] || 0) + 1;
                    if (event.type === 'world-enter') {
                        this.stats.firstEntry[event.id] ??= this.host.tick;
                    }
                    if (event.type === 'world-gear' && event.intent === 'forge') {
                        this.stats.firstForge[event.id] ??= this.host.tick;
                    }
                }
            }
            const summary = this.host.summary(false);
            const winner = summary.winner?.playerId ?? null;
            const terminal = !!winner;
            const tracks = [];
            for (const [n, seat] of this.seats.entries()) {
                const len = this.lengths[n],
                    frame = this.frames[n],
                    id = IDS[seat];
                if (!len) {
                    continue;
                }
                let nextValue = 0;
                if (terminal) {
                    frame[len * this.width - 1] = (winner === id ? 8 : -2) - this.lastPotential[n];
                } else {
                    const v = this.host.snapshot(id).snapshot;
                    frame[len * this.width - 1] = gamma * RolloutRecord.potential(v) - this.lastPotential[n];
                    this.controller.decide(
                        this.host.tick,
                        v,
                        summary.seats[seat].state,
                        this.memory[seat],
                        ({ ctx }) => {
                            nextValue = ctx.value;
                        },
                    );
                }
                const file = `${this.matchId}-seat${seat}.f32`;
                writeFileSync(join(dir, file), Buffer.from(frame.buffer, 0, len * this.width * 4));
                tracks.push({ file, seat, id, length: len, width: this.width, nextValue, terminal });
            }
            return {
                matchId: this.matchId,
                ticks: this.host.tick,
                winner,
                terminal,
                tracks,
                stats: this.stats,
                seconds: (performance.now() - started) / 1000,
            };
        } finally {
            this.host.close();
        }
    }
}

const [modelPath, destination, seedRaw = '31', ticksRaw = '64', seatRaw = '-1', opponentPath] = process.argv.slice(2);
if (!destination || !modelPath) {
    throw new Error('Usage collect-world-rollout.mjs MODEL|new DEST SEED MAX_TICKS SEAT(-1=all) [OPPONENT]');
}
const seed = Number(seedRaw),
    maxTicks = Number(ticksRaw),
    seat = Number(seatRaw);
if (
    !Number.isSafeInteger(seed) ||
    !Number.isSafeInteger(maxTicks) ||
    maxTicks < 1 ||
    maxTicks > 20_000 ||
    ![-1, 0, 1, 2, 3].includes(seat)
) {
    throw new Error('Invalid rollout settings');
}
const model =
    modelPath === 'new'
        ? WorldPolicyController.createNetwork({ seed }).export()
        : JSON.parse(readFileSync(modelPath, 'utf-8'));
const opponent = opponentPath ? JSON.parse(readFileSync(opponentPath, 'utf-8')) : null;
const dir = resolve(destination);
mkdirSync(dir, { recursive: true });
const matchId = `policy-${seed}-${seat + 1}`;
const result = new RolloutEpisode({ model, matchId, seed, maxTicks, candidateSeat: seat, opponent }).run(dir);
const manifest = {
    modelFileSha256: createHash('sha256')
        .update(modelPath === 'new' ? JSON.stringify(model) : readFileSync(modelPath))
        .digest('hex'),
    schema: WorldPolicyController.schema,
    layout: 'f32le-1',
    modelSha256: createHash('sha256').update(JSON.stringify(model)).digest('hex'),
    gamma,
    lambda,
    hidden: new WorldPolicyController(model).hiddenSize,
    sizes,
    result,
};
writeFileSync(join(dir, matchId + '.json'), JSON.stringify(manifest, null, 2));
if (modelPath === 'new') {
    writeFileSync(join(dir, 'model.json'), JSON.stringify(model));
}
console.log(JSON.stringify(manifest));
