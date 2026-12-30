import { FastMemory } from './fast-memory.mjs';
import { ArenaPolicy } from './arena-policy.mjs';
import { hashBytes } from '../vendor/gamekit/deterministic.js';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';
import { ContentSpace } from '../src/sim/policy/content-space.js';
import { Options } from './strategy-options.mjs';

const hot = (n, k) => Array.from({ length: n }, (_, i) => Number(i === k));
const limit = (x) => Math.max(-2, Math.min(2, x));

/** Only player observations. Keys resolve pointers and never enter the network.
 * The frozen GRU supplies perceptual features and can itself be selected by
 * the new policy as a temporally extended action. */
export class StrategyFeatures {
    static version = 'option-rank-2';
    static encode(space, trace, previous) {
        const obs = trace.observation;
        const tokens = new Map();
        const inventory = [0, 0, 0, 0, 0, 0];
        const proximity = Array(8).fill(0);
        const fields = ContentSpace.featureIds;
        const value = (r, k) => r[fields.indexOf(k)];
        const blank = new Float32Array(fields.length);
        for (const [i, key] of obs.keys.entries()) {
            const t = obs.tokens.subarray(i * fields.length, (i + 1) * fields.length);
            tokens.set(key, t);
            if (value(t, 'kind:item')) {
                const w = value(t, 'isWeapon');
                inventory[0] += w * value(t, 'equipped');
                inventory[1] += w * value(t, 'owned');
                inventory[2] += w * value(t, 'affordable');
                inventory[3] += value(t, 'affordable');
                inventory[4] += value(t, 'equipped');
            }
            if (value(t, 'kind:resource')) {
                inventory[5] += value(t, 'quantity') * 16;
            }
            const d = Math.hypot(value(t, 'spatial:dx') * 2240, value(t, 'spatial:dy') * 1600);
            for (let j = 0; j < 8; j++) {
                proximity[j] = Math.max(proximity[j], t[t.length - 40 + j] / (1 + d / 100));
            }
        }
        // Aggregate incoming recipe and attack descriptors. Item level, slot,
        // and current power alone alias distinct newly craftable weapons.
        const links = new Map();
        const summary = [
            'kind:cost',
            'requirement',
            'shortage',
            'kind:ability',
            'damage',
            'range',
            'duration',
            'arc',
            'hitCount',
            'signedStep',
        ];
        for (const [i, key] of obs.keys.entries()) {
            const owner = obs.keys[obs.links[i * 2]];
            if (!owner) {
                continue;
            }
            const target = links.get(owner) ?? Array(summary.length).fill(0);
            for (const [j, name] of summary.entries()) {
                target[j] += value(tokens.get(key), name);
            }
            links.set(owner, target);
        }
        const legal = Array(16).fill(0);
        for (const { factors } of space.actions) {
            legal[factors[0]] = 1;
        }
        const context = [
            ...obs.self,
            ...inventory,
            ...proximity,
            ...legal,
            ...hot(16, previous?.factors?.[0]),
            ...trace.ctx.nextHidden,
        ].map(limit);
        const rows = [],
            valid = [];
        for (const row of [...space.actions, null]) {
            const [intent, key, direction, button, , variant] = row?.factors ?? [];
            const t = tokens.get(key) ?? blank;
            const dx = value(t, 'dx') + value(t, 'spatial:dx'),
                dy = value(t, 'dy') + value(t, 'spatial:dy');
            const d = Math.hypot(dx * 2240, dy * 1600);
            const shape = [
                dx * 3,
                dy * 3,
                1 / (1 + d / 100),
                Number(key === 'none'),
                Number(!!key && previous?.factors?.[1] === key),
            ];
            rows.push(
                [
                    ...hot(16, intent),
                    ...hot(9, direction),
                    ...hot(7, button),
                    ...hot(4, variant),
                    Number(!row),
                    ...shape,
                    ...t,
                    ...(links.get(key) ?? Array(summary.length).fill(0)),
                ].map(limit),
            );
            valid.push(Options.spansFor(row).length);
        }
        return { context, rows, valid };
    }
}

class Ranker {
    constructor(weights) {
        this.weights = weights;
        for (const { w, b } of Object.values(weights)) {
            if (
                !w.length ||
                w.length !== b.length ||
                !b.every(Number.isFinite) ||
                !w.every((row) => row.length === w[0].length && row.every(Number.isFinite))
            ) {
                throw new Error('Malformed ranker');
            }
        }
    }
    dense(name, x, activate = true, skip = null) {
        const { w, b } = this.weights[name];
        if (w[0].length !== x.length) {
            throw new Error('Wrong input width');
        }
        return w.map((row, i) => {
            let y = b[i];
            for (let j = 0; j < x.length; j++) {
                y += row[j] * x[j];
            }
            y += skip?.[i] ?? 0;
            return activate ? Math.max(0.05 * y, y) : y;
        });
    }
    select(features) {
        const state = this.dense('query', this.dense('encoder', features.context), false);
        let best = -Infinity,
            choice;
        for (const [i, x] of features.rows.entries()) {
            const merged = this.dense('key', x, true, state);
            const scores = this.dense('head', this.dense('joint', merged), false);
            for (let j = 0; j < features.valid[i]; j++) {
                if (scores[j] > best) {
                    best = scores[j];
                    choice = [i, j];
                }
            }
        }
        if (!Number.isFinite(best)) {
            throw new Error('Invalid policy score');
        }
        return choice;
    }
}

export class StrategyController {
    #base;
    #ranker;
    #arena;
    #plastic;
    static predict(manifest, features) {
        return new Ranker(manifest.weights).select(features);
    }
    validate(memory, tick) {
        if (
            !memory ||
            (this.#plastic ? !FastMemory.valid(memory.plastic, tick) : memory.plastic !== undefined) ||
            !Number.isSafeInteger(memory.remaining) ||
            memory.remaining < 0 ||
            !this.#base.validate(memory.base, tick)
        ) {
            return false;
        }
        const { option } = memory;
        if (option === null) {
            return memory.remaining === 0;
        }
        if (
            !option ||
            !Options.spans.includes(option.span) ||
            memory.remaining >= option.span ||
            !['village', 'field', 'castle', 'shadow', 'dead'].includes(option.phase)
        ) {
            return false;
        }
        if (
            this.#arena &&
            option.phase === 'castle' &&
            (option.delegate !== undefined ||
                !Number.isInteger(option.held) ||
                option.held < 1 ||
                option.held > 36 ||
                option.span !== 1)
        ) {
            return false;
        }
        if (option.delegate === true) {
            return option.factors === undefined;
        }
        const f = option.factors;
        return (
            option.delegate === undefined &&
            Array.isArray(f) &&
            f.length === 6 &&
            Number.isInteger(f[0]) &&
            f[0] >= 0 &&
            f[0] < 16 &&
            typeof f[1] === 'string' &&
            Number.isInteger(f[2]) &&
            f[2] >= 0 &&
            f[2] < 9 &&
            Number.isInteger(f[3]) &&
            f[3] >= 0 &&
            f[3] < 7 &&
            f[4] === 0 &&
            Number.isInteger(f[5]) &&
            f[5] >= 0 &&
            f[5] < 4
        );
    }
    constructor(manifest, { seed = 1 } = {}) {
        if (
            manifest.version !== StrategyFeatures.version ||
            JSON.stringify(manifest.spans) !== JSON.stringify(Options.spans)
        ) {
            throw new Error('Wrong option schema');
        }
        if (manifest.plastic) {
            if (!manifest.arena) {
                throw new Error('Expected challenger');
            }
            this.#plastic = new FastMemory(manifest.plastic);
        }
        if (manifest.arena) {
            this.#arena = new ArenaPolicy(manifest.arena);
        }
        this.#base = new ContentPolicyController(manifest.base, { seed });
        this.#ranker = new Ranker(structuredClone(manifest.weights));
        this.identity =
            manifest.version + '-' + hashBytes(new TextEncoder().encode(JSON.stringify(manifest))) + '-' + seed;
        Object.freeze(this);
    }
    initial() {
        return {
            option: null,
            remaining: 0,
            base: this.#base.initial(),
            ...(this.#plastic ? { plastic: FastMemory.initial() } : {}),
        };
    }
    decide(tick, view, state, memory) {
        const space = Options.read(view, state);
        if (this.#arena && space.phase === 'castle') {
            let plastic;
            const row = this.#arena.choose(
                view,
                space,
                memory.option,
                this.#plastic
                    ? (features, control, scores) => {
                          this.#plastic.apply(memory.plastic, features.x, control, scores);
                          plastic = this.#plastic.update(memory.plastic, view, features, memory.option);
                      }
                    : undefined,
            );
            const option = ArenaPolicy.memory(space, row, memory.option);
            return {
                command: row.command,
                option: option.held === 1 ? option : undefined,
                memory: { option, remaining: 0, base: memory.base, ...(plastic ? { plastic } : {}) },
            };
        }
        let { option, remaining, base } = memory;
        let row = remaining > 0 && Options.match(space, option);
        let selected, trace;
        if (!row) {
            trace = this.#base.trace(tick, view, state, base);
            const features = StrategyFeatures.encode(space, trace, option);
            const [i, j] = this.#ranker.select(features);
            row = space.actions[i];
            selected = option = Options.make(space, row, Options.spans[j]);
            remaining = option.span;
        }
        let command;
        if (option.delegate) {
            const result = trace ?? this.#base.decide(tick, view, state, base);
            base = result.memory;
            command = result.command;
        } else {
            command = row.command;
        }
        const plastic = this.#plastic
            ? {
                  plastic:
                      memory.option?.phase === 'castle'
                          ? { ...memory.plastic, pending: null, eligibility: 0 }
                          : memory.plastic,
              }
            : {};
        return { command, memory: { option, remaining: remaining - 1, base, ...plastic }, option: selected };
    }
}
