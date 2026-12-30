import { hashBytes, statelessRandom } from '../../../vendor/gamekit/deterministic.js';
import { RecurrentPolicy } from './recurrent.js';
import { MLPPolicy } from './mlp.js';
import { WorldPolicySpace } from './world-space.js';
import { regionAt } from '../world-map.js';

const encoder = new TextEncoder();
/** Only an input provider. No weights, optimizer, or mutable cursor is
 * updated during a match. Controller state belongs to that input stream's
 * checkpoint and is reset when its controlling actor changes. */
export class WorldPolicyController {
    static schema = '3.1';
    static createNetwork(options = {}) {
        return new RecurrentPolicy({
            ...options,
            selfDim: WorldPolicySpace.selfCount,
            entityDim: WorldPolicySpace.entityWidth,
            maxEntities: WorldPolicySpace.entityCount,
            factorSizes: WorldPolicySpace.factorSizes,
        });
    }
    #model;
    #seed;
    constructor(model, { seed = 1, greedy = false } = {}) {
        this.#model = model.architecture === 'mlp3' ? MLPPolicy.from(model) : RecurrentPolicy.from(model);
        if (!Number.isSafeInteger(seed)) {
            throw new Error('Invalid policy seed');
        }
        if (
            model.selfDim !== WorldPolicySpace.selfCount ||
            model.entityDim !== WorldPolicySpace.entityWidth ||
            model.maxEntities !== WorldPolicySpace.entityCount ||
            JSON.stringify(model.factorSizes) !== JSON.stringify(WorldPolicySpace.factorSizes)
        ) {
            throw new Error('V3 model shape mismatch');
        }
        this.hiddenSize = this.#model.hiddenSize;
        this.#seed = seed >>> 0;
        this.greedy = !!greedy;
        this.identity =
            'world-policy-' +
            WorldPolicyController.schema +
            '-' +
            hashBytes(encoder.encode(JSON.stringify(this.#model.export()))).toString(16) +
            '-' +
            this.#seed +
            '-' +
            +this.greedy;
        Object.freeze(this);
    }
    initial() {
        return {
            hidden: new Float32Array(this.hiddenSize),
            lastFactors: null,
            targetKey: null,
            remaining: 0,
            duration: 1,
            phase: null,
            regionMemory: [
                { level: 0, lastSeenTick: -1 },
                { level: 0, lastSeenTick: -1 },
            ],
        };
    }
    validate(memory, tick = Infinity) {
        return (
            !!memory &&
            memory.hidden instanceof Float32Array &&
            memory.hidden.length === this.hiddenSize &&
            memory.hidden.every(Number.isFinite) &&
            (memory.lastFactors === null ||
                (Array.isArray(memory.lastFactors) &&
                    memory.lastFactors.length === WorldPolicySpace.factorSizes.length &&
                    memory.lastFactors.every(
                        (x, i) => Number.isInteger(x) && x >= 0 && x < WorldPolicySpace.factorSizes[i],
                    ))) &&
            (memory.targetKey === null || typeof memory.targetKey === 'string') &&
            [null, 'village', 'field', 'castle', 'shadow', 'dead'].includes(memory.phase) &&
            Number.isInteger(memory.remaining) &&
            [1, 4, 8].includes(memory.duration) &&
            memory.remaining >= 0 &&
            memory.remaining < memory.duration &&
            (!memory.remaining || !!memory.lastFactors) &&
            Array.isArray(memory.regionMemory) &&
            memory.regionMemory.length === 2 &&
            memory.regionMemory.every(
                (row) =>
                    Number.isSafeInteger(row.level) &&
                    row.level >= 0 &&
                    Number.isSafeInteger(row.lastSeenTick) &&
                    row.lastSeenTick <= tick &&
                    ((row.level === 0 && row.lastSeenTick === -1) || (row.level > 0 && row.lastSeenTick >= 0)),
            )
        );
    }
    decide(tick, view, state, memory, trace = null) {
        const world = view.content.world;
        const player = world.players.find((p) => p.id === view.id);
        const phase = player?.place ?? null;
        const regionMemory = memory.regionMemory.map((row) => ({ ...row }));
        if (phase === 'field' && player.battle?.hero) {
            const h = player.battle.hero,
                region = regionAt(h.x, h.y),
                i = region === 'ruins' ? 1 : 0;
            regionMemory[i] = { level: world.hunt.regions[region].level, lastSeenTick: world.tick };
        }
        const changed = memory.phase !== phase;
        const own = changed
            ? { ...memory, lastFactors: null, targetKey: null, remaining: 0, duration: 1, phase, regionMemory }
            : { ...memory, regionMemory };
        const obs = WorldPolicySpace.observe(view, state, own);
        const rows = WorldPolicySpace.choices(view, state, obs);
        // Run recurrence even while a previously selected route is ongoing,
        // so the next decision sees the entire history, not only macro boundaries.
        const ctx = this.#model.forward(obs, own.hidden);
        const nextHidden = ctx.nextHidden;
        if (own.remaining > 0) {
            const continuation = rows.find(
                (row) =>
                    row.targetKey === own.targetKey &&
                    row.factors.every((value, i) => i === 1 || value === own.lastFactors[i]),
            );
            if (continuation) {
                trace?.({ obs, rows, ctx, own, selected: null });
                return {
                    command: continuation.command,
                    memory: {
                        ...own,
                        hidden: nextHidden,
                        lastFactors: Array.from(continuation.factors),
                        remaining: own.remaining - 1,
                    },
                };
            }
        }
        if (!rows.length) {
            trace?.({ obs, rows, ctx, own, selected: null });
            return { command: null, memory: { ...this.initial(), hidden: nextHidden, phase, regionMemory } };
        }
        const playerHash = hashBytes(encoder.encode(view.id));
        const uniforms = WorldPolicySpace.factorSizes.map(
            (_n, i) =>
                statelessRandom(this.#seed ^ playerHash, tick * WorldPolicySpace.factorSizes.length + i) / 2 ** 32,
        );
        const selection = this.#model.select(ctx, rows, uniforms, this.greedy);
        trace?.({ obs, rows, ctx, own, selected: selection });
        const row = selection.candidate;
        const duration = row.durationTicks ?? 1;
        const next = {
            hidden: nextHidden,
            lastFactors: Array.from(row.factors),
            targetKey: row.targetKey ?? null,
            remaining: duration - 1,
            duration,
            phase,
            regionMemory,
        };
        if (!this.validate(next)) {
            throw new Error('Invalid V3 policy memory');
        }
        return { command: row.command, memory: next, selection };
    }
}
