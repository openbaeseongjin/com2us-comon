import { hashBytes, statelessRandom } from '../../../vendor/gamekit/deterministic.js';
import { INTENT } from './world-space.js';
import { ContentSpace } from './content-space.js';
import { ContentPolicy, ContentPolicyInference } from './content-policy.js';
import { SpatialEncoder } from './spatial-encoder.js';
import { QuantizedDense } from './quantized-dense.js';
import { SemanticRaster, SemanticRasterCache } from './semantic-raster.js';
import { REGIONS, regionAt } from '../world-map.js';

const encoder = new TextEncoder();
const phases = [null, 'village', 'field', 'castle', 'shadow', 'dead'];
const dur = [1, 4, 8];
const travelDur = [1, 32, 96];
const combatDur = [1, 12, 36];

// Gates need a stationary dwell before the game changes phase. A workshop
// journey ends once the player is stationary. A change in challenge
// availability is also a fresh decision, never an instruction to join.
function shouldReplan(view, memory, rows) {
    if (memory.phase !== 'village' || memory.duration <= 8) {
        return false;
    }
    if (memory.challengeActive !== Boolean(view.challenge)) {
        return true;
    }
    const target = memory.lastFactors[1];
    if (view.walk?.walk || target !== 'village:' + view.walk?.nearby) {
        return false;
    }
    return (
        target === 'village:smith' ||
        (target === 'village:altar' && rows.some((row) => row.intent === INTENT.offer)) ||
        (target === 'village:boss' && memory.challengeActive)
    );
}
const legalFactors = (f) =>
    Array.isArray(f) &&
    f.length === 6 &&
    Number.isInteger(f[0]) &&
    f[0] >= 0 &&
    f[0] < 16 &&
    (f[1] === null || typeof f[1] === 'string') &&
    Number.isInteger(f[2]) &&
    f[2] >= 0 &&
    f[2] < 9 &&
    (f[3] === null || typeof f[3] === 'string') &&
    Number.isInteger(f[4]) &&
    f[4] >= 0 &&
    f[4] < 3 &&
    Number.isInteger(f[5]) &&
    f[5] >= 0 &&
    f[5] < 4;

/** Research controller implementing the same authority session input contract.
 * Model weights are fixed per session; scratch encoder workspaces are never
 * authoritative checkpoint state. */
export class ContentPolicyController {
    static schema = 'content-controller-1';
    #policy;
    #global;
    #local;
    #globalWorkspace;
    #localWorkspace;
    #terrainCache;
    #seed;
    #greedy;
    #longTravel;
    #itemStats;
    #combatOptions;
    #goalPrefixOptions;
    static createModel({ seed = 1, hybrid = false } = {}) {
        const policy = new ContentPolicy({ seed });
        const [gw, gh] = SemanticRaster.globalShape,
            [lw, lh] = SemanticRaster.localShape;
        return {
            schema: this.schema,
            policy: policy.export(),
            global: hybrid
                ? new SpatialEncoder({
                      width: gw,
                      height: gh,
                      channelIds: SemanticRaster.channels,
                      seed: seed + 1,
                  }).export()
                : null,
            local: hybrid
                ? new SpatialEncoder({
                      width: lw,
                      height: lh,
                      channelIds: SemanticRaster.channels,
                      seed: seed + 2,
                  }).export()
                : null,
        };
    }
    /** Research candidate only; the caller must calibrate a frozen policy first. */
    static createQuantizedModel(manifest, calibration) {
        if (manifest.schema !== this.schema || manifest.quantized) {
            throw new Error('Expected an unquantized content controller manifest');
        }
        const model = ContentPolicy.from(manifest.policy);
        const quantized = new QuantizedDense(model, calibration).export();
        const { weights: _weights, ...policy } = manifest.policy;
        return { ...manifest, policy, quantized };
    }
    constructor(
        manifest,
        { seed = 1, greedy = false, cacheEntries = 1024, terrainCache = true, quantBackend = 'auto' } = {},
    ) {
        if (
            manifest.schema !== ContentPolicyController.schema ||
            (manifest.longTravel !== undefined && typeof manifest.longTravel !== 'boolean') ||
            (manifest.combatOptions !== undefined && typeof manifest.combatOptions !== 'boolean') ||
            (manifest.goalPrefixOptions !== undefined && typeof manifest.goalPrefixOptions !== 'boolean') ||
            (manifest.goalPrefixOptions === true && manifest.combatOptions !== true) ||
            (manifest.itemStats !== undefined && typeof manifest.itemStats !== 'boolean') ||
            !Number.isSafeInteger(seed) ||
            !!manifest.global !== !!manifest.local
        ) {
            throw new Error('Invalid content controller manifest');
        }
        this.#policy = new ContentPolicyInference(manifest.policy, {
            cacheEntries,
            quantized: manifest.quantized ?? null,
            quantBackend,
        });
        const exact = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        if (
            !exact(this.#policy.schema.selfFeatureIds, ContentSpace.selfFeatureIds) ||
            !exact(this.#policy.schema.descriptorFeatureIds, ContentSpace.featureIds)
        ) {
            throw new Error('Content observation schema mismatch');
        }
        if (manifest.global) {
            this.#global = SpatialEncoder.from(manifest.global);
            this.#local = SpatialEncoder.from(manifest.local);
            if (
                !exact(manifest.global.channelIds, SemanticRaster.channels) ||
                !exact(manifest.local.channelIds, SemanticRaster.channels) ||
                this.#global.contextSize + this.#local.contextSize !== this.#policy.schema.spatialFeatureIds.length
            ) {
                throw new Error('Content spatial schema mismatch');
            }
            this.#globalWorkspace = this.#global.createWorkspace();
            this.#localWorkspace = this.#local.createWorkspace();
            this.#terrainCache = terrainCache ? new SemanticRasterCache() : undefined;
        }
        this.#seed = seed >>> 0;
        this.#greedy = !!greedy;
        this.#longTravel = manifest.longTravel === true;
        this.#itemStats = manifest.itemStats === true;
        this.#combatOptions = manifest.combatOptions === true;
        this.#goalPrefixOptions = manifest.goalPrefixOptions === true;
        this.identity =
            ContentPolicyController.schema +
            '-' +
            hashBytes(encoder.encode(JSON.stringify(manifest))).toString(16) +
            '-' +
            this.#seed +
            '-' +
            Number(this.#greedy);
        this.hiddenSize = this.#policy.hiddenSize;
        Object.freeze(this);
    }
    cacheStats() {
        return this.#policy.cacheStats();
    }
    quantizationStats() {
        return this.#policy.quantizationStats();
    }
    initial() {
        return {
            hidden: new Float32Array(this.hiddenSize),
            lastFactors: null,
            remaining: 0,
            duration: 1,
            phase: null,
            regionMemoryById: {},
        };
    }
    // The duration head still uses factor IDs 0/1/2. Resolve elapsed ticks
    // here so the training record and the engine use the same legal support.
    #duration(phase, factors) {
        if (!factors) {
            return 1;
        }
        if (this.#combatOptions && factors[0] === INTENT.combat) {
            return ['field', 'castle', 'shadow'].includes(phase) ? combatDur[factors[4]] : null;
        }
        const spans = this.#longTravel && phase === 'village' && factors[0] === INTENT.travel ? travelDur : dur;
        return spans[factors[4]];
    }
    validate(memory, tick = Infinity) {
        return (
            !!memory &&
            memory.hidden instanceof Float32Array &&
            memory.hidden.length === this.hiddenSize &&
            memory.hidden.every(Number.isFinite) &&
            (memory.lastFactors === null || legalFactors(memory.lastFactors)) &&
            phases.includes(memory.phase) &&
            (this.#longTravel || this.#combatOptions
                ? memory.duration === this.#duration(memory.phase, memory.lastFactors)
                : dur.includes(memory.duration)) &&
            (memory.phase !== 'village' || memory.duration <= 8 || typeof memory.challengeActive === 'boolean') &&
            Number.isInteger(memory.remaining) &&
            memory.remaining >= 0 &&
            memory.remaining < memory.duration &&
            (!memory.remaining || !!memory.lastFactors) &&
            !!memory.regionMemoryById &&
            Object.entries(memory.regionMemoryById).every(
                ([key, row]) =>
                    REGIONS.some((r) => r.id === key) &&
                    Number.isSafeInteger(row.level) &&
                    row.level > 0 &&
                    Number.isSafeInteger(row.lastSeenTick) &&
                    row.lastSeenTick >= 0 &&
                    row.lastSeenTick <= tick,
            )
        );
    }
    #withSpatial(view, obs, trace) {
        if (this.#global) {
            const r = SemanticRaster.observe(view, this.#terrainCache);
            if (trace) {
                trace.rasters = r;
            }
            const g = this.#global.forward({ cells: r.global.data, mask: r.global.mask }, this.#globalWorkspace);
            const l = this.#local.forward({ cells: r.local.data, mask: r.local.mask }, this.#localWorkspace);
            obs.spatial = new Float32Array(g.context.length + l.context.length);
            obs.spatial.set(g.context);
            obs.spatial.set(l.context, g.context.length);
        }
        return obs;
    }
    observe(view, state, memory) {
        return this.#withSpatial(view, ContentSpace.observe(view, state, memory, this.#itemStats));
    }
    trace(tick, view, state, memory) {
        const trace = {};
        return { ...this.#decide(tick, view, state, memory, trace), ...trace };
    }
    decide(tick, view, state, memory) {
        return this.#decide(tick, view, state, memory);
    }
    #decide(tick, view, state, memory, trace) {
        const world = view.content.world,
            p = world.players.find((x) => x.id === view.id),
            phase = p?.place ?? null;
        const regionMemoryById = { ...memory.regionMemoryById };
        if (phase === 'field' && p.battle?.hero) {
            const h = p.battle.hero,
                id = regionAt(h.x, h.y);
            regionMemoryById[id] = { level: world.hunt.regions[id].level, lastSeenTick: world.tick };
        }
        const own =
            phase === memory.phase
                ? { ...memory, regionMemoryById }
                : { ...this.initial(), hidden: memory.hidden, phase, regionMemoryById };
        const { observation, rows } = ContentSpace.prepare(view, state, own, this.#itemStats, this.#combatOptions);
        const obs = this.#withSpatial(view, observation, trace),
            ctx = this.#policy.forward(obs, own.hidden);
        if (trace) {
            Object.assign(trace, { observation: obs, ctx, rows });
        }
        const uniforms = () => {
            const playerHash = hashBytes(encoder.encode(view.id));
            return Array.from(
                { length: 6 },
                (_, i) => statelessRandom(this.#seed ^ playerHash, tick * 6 + i) / 2 ** 32,
            );
        };
        if (own.remaining > 0 && !shouldReplan(view, own, rows)) {
            // Research-only inference ablation: the network chooses a semantic
            // combat intent/target/span at the option boundary. During that
            // span re-decide direction/ability/variant from the same neural
            // conditional heads and currently legal tuples, without a script.
            // A vanished target or lost legal prefix returns to ordinary choice.
            if (this.#goalPrefixOptions && own.lastFactors[0] === INTENT.combat) {
                const legal = rows.filter((row) => {
                    const factors = ContentPolicy.factors(row);
                    return (
                        factors[0] === own.lastFactors[0] &&
                        factors[1] === own.lastFactors[1] &&
                        factors[4] === own.lastFactors[4]
                    );
                });
                if (legal.length) {
                    const reactive = this.#policy.select(ctx, legal, uniforms(), this.#greedy);
                    const next = {
                        ...own,
                        hidden: ctx.nextHidden,
                        lastFactors: reactive.factors,
                        remaining: own.remaining - 1,
                    };
                    if (!this.validate(next)) {
                        throw new Error('Invalid goal prefix continuation');
                    }
                    // Not an on-policy training record: the behavior probability
                    // and masks need a separate learner contract before training.
                    return { command: reactive.candidate.command, memory: next, goalReactive: true };
                }
            }
            const continuation = rows.find((row) =>
                ContentPolicy.factors(row).every((value, i) => value === own.lastFactors[i]),
            );
            if (continuation) {
                return {
                    command: continuation.command,
                    memory: { ...own, hidden: ctx.nextHidden, remaining: own.remaining - 1 },
                };
            }
        }
        if (!rows.length) {
            return { command: null, memory: { ...this.initial(), hidden: ctx.nextHidden, phase, regionMemoryById } };
        }
        const selection = this.#policy.select(ctx, rows, uniforms(), this.#greedy),
            duration = this.#duration(phase, selection.factors);
        const next = {
            hidden: ctx.nextHidden,
            lastFactors: selection.factors,
            remaining: duration - 1,
            ...(phase === 'village' && duration > 8 ? { challengeActive: Boolean(view.challenge) } : {}),
            duration,
            phase,
            regionMemoryById,
        };
        if (!this.validate(next)) {
            throw new Error('Invalid content policy memory');
        }
        return { command: selection.candidate.command, memory: next, selection };
    }
}
