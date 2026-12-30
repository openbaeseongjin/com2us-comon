import { ContentSpace } from '../src/sim/policy/content-space.js';
import { INTENT } from '../src/sim/policy/world-space.js';
import { weaponAttack } from '../src/sim/weapons.js';
import { deterministicMath as M } from '../vendor/gamekit/deterministic.js';
import { Options } from './strategy-options.mjs';

const spatial = ContentSpace.featureIds.filter((name) => name.startsWith('spatial:'));
const column = (name) => {
    const i = spatial.indexOf('spatial:' + name);
    if (i < 0 || spatial.length !== 40) {
        throw new Error('Incompatible challenger spatial schema');
    }
    return i;
};
const ordinal = column('visibleKind');
const scales = [
    ['dx', 12],
    ['dy', 9],
    ['range', 5],
    ['second', 8],
    ['wave', 6],
    ['originDx', 8],
    ['originDy', 6],
].map(([name, scale]) => [column(name), scale]);
const hot = (n, k) => Array.from({ length: n }, (_, i) => Number(i === k));
const finite = (x) => (Number.isFinite(x) ? Math.fround(Math.max(-3, Math.min(3, x))) : 0);
const controls = 9 * 7;
const hold = controls + 3;
const index = (f) => (f[0] === INTENT.combat ? f[2] * 7 + f[3] : controls + f[5] - 1);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);

/** Specialized control head for the active challenger. Derive inputs only from
 * player observations. No match clock, seat, IDs, trace address or random state. */
export class ArenaPolicy {
    static schema = 'challenger-1';
    static features(view, space, previous) {
        const { hero: h, boss: b } = view.battle;
        const prior = previous?.phase === 'castle' ? previous : null;
        const f = prior?.factors;
        const { entities, keys } = space.spatial;
        const targets = [Array(40).fill(0)];
        const pointers = ['none'];
        const pool = Array(40).fill(0);
        for (const [i, key] of keys.entries()) {
            const row = Array.from(entities.subarray(i * 40, i * 40 + 40));
            row[ordinal] = 0;
            for (const [j, scale] of scales) {
                row[j] *= scale;
            }
            const t = row.map(finite);
            targets.push(t);
            pointers.push(key);
            if (i > 0) {
                for (let j = 0; j < pool.length; j++) {
                    pool[j] += t[j];
                }
            }
        }
        const moves = [weaponAttack(h, false, 1), weaponAttack(h, true, 0)];
        const x = [
            h.x / 560,
            h.y / 560,
            h.z,
            h.vx / 400,
            h.vy / 400,
            h.vz / 8,
            M.cos(h.angle),
            M.sin(h.angle),
            h.hp / h.maxHp,
            h.stamina / 100,
            h.poise / h.maxPoise,
            h.reaction / 3,
            h.reactionTimeMs / 500,
            Number(!!h.attack),
            Number(!!h.attack?.heavy),
            h.attack?.timeMs / 400,
            h.attack?.durationMs / 600,
            h.chain / 4,
            h.follow / 6,
            h.reach / 5,
            h.counterMs / 500,
            h.shortGrip ? 1 : 0,
            h.air / 6,
            h.landingMs / 250,
            h.charging ? 1 : 0,
            h.invulnerableMs / 250,
            h.recoveryMs / 500,
            h.regenDelayMs / 500,
            h.dodgeMs / 300,
            h.dodgeCooldownMs / 500,
            h.parryMs / 200,
            h.parryRecoveryMs / 500,
            h.parryCooldownMs / 750,
            h.tiredMs / 500,
            view.hitStopMs / 100,
            ...moves.flatMap((m) => [m.radius / 100, m.damage / 100, m.durationMs / 500, m.cost / 30, m.step / 70]),
            M.hypot(b.x - h.x, b.y - h.y) / 200,
            b.phase / 3,
            b.combo / 3,
            b.reaction / 3,
            b.reactionTimeMs / 500,
            b.timerMs / 500,
            Number(!!b.steady),
            Number(!!b.enraged),
            Number(!!b.attackHit),
            ...targets[1],
            ...pool,
            ...hot(9, f?.[2]),
            ...hot(7, f?.[3]),
            ...hot(4, f?.[5]),
            ...(targets[pointers.indexOf(f?.[1])] ?? targets[0]).slice(0, 3),
            (prior?.held ?? 0) / 12,
        ].map(finite);
        return { x, targets, pointers };
    }
    static label(features, row, previous) {
        const f = row.factors;
        const same = previous?.phase === 'castle' && f.every((v, i) => v === previous.factors[i]);
        const pointer = features.pointers.indexOf(f[1]);
        if (pointer < 0) {
            throw new Error('Absent target');
        }
        return {
            x: features.x,
            targets: features.targets,
            control: same ? hold : index(f),
            pointer: same || f[0] !== INTENT.combat ? -1 : pointer,
        };
    }
    static memory(space, row, prior) {
        const same = prior?.phase === 'castle' && row.factors.every((v, i) => v === prior.factors[i]);
        return { ...Options.make(space, row, 1), held: same ? Math.min(36, prior.held + 1) : 1 };
    }
    #layers;
    constructor(data) {
        if (data.schema !== ArenaPolicy.schema) {
            throw new Error('Wrong challenger schema');
        }
        this.#layers = structuredClone(data.layers);
        if (!Array.isArray(this.#layers) || this.#layers.length !== 4) {
            throw new Error('Invalid challenger depth');
        }
        const widths = [158, 160, 160, 128, hold + 1 + 40];
        for (const [i, { w, b }] of this.#layers.entries()) {
            if (b.length !== widths[i + 1] || w.some((row) => row.length !== widths[i])) {
                throw new Error('Invalid layer shape');
            }
            if (!b.every(Number.isFinite) || w.length !== b.length || !w.every((r) => r.every(Number.isFinite))) {
                throw new Error('Invalid layer');
            }
        }
    }
    forward(features) {
        let y = features.x;
        for (const [k, { w, b }] of this.#layers.entries()) {
            if (w[0].length !== y.length) {
                throw new Error('Input schema mismatch');
            }
            y = w.map((row, i) => {
                const v = dot(row, y) + b[i];
                return k === this.#layers.length - 1 ? v : Math.max(v, v * 0.05);
            });
        }
        const query = y.slice(hold + 1);
        const scores = features.targets.map((t) => dot(t, query));
        if (!y.every(Number.isFinite) || !scores.every(Number.isFinite)) {
            throw new Error('Nonfinite scores');
        }
        return { control: y.slice(0, hold + 1), scores };
    }
    choose(view, space, previous, adapt) {
        const features = ArenaPolicy.features(view, space, previous);
        const { control: y, scores } = this.forward(features);
        adapt?.(features, y, scores);
        const continued = previous?.phase === 'castle' && Options.match(space, previous);
        // Mask targets by the current legal rows. Never infer target identity
        // from a training slot. Continuation expires if the target disappeared.
        let selected = continued,
            max = continued ? y[hold] : -Infinity;
        let bestAim = -Infinity;
        for (const row of space.actions) {
            const f = row.factors;
            if (f[0] !== INTENT.combat && f[0] !== INTENT.variant) {
                throw new Error('Unmapped challenger action');
            }
            const value = y[index(f)];
            const aim = f[0] === INTENT.combat ? scores[features.pointers.indexOf(f[1])] : 0;
            if (value > max || (value === max && selected && index(f) === index(selected.factors) && aim > bestAim)) {
                selected = row;
                max = value;
                bestAim = aim;
            }
        }
        if (!selected || !Number.isFinite(max)) {
            throw new Error('No valid challenger output');
        }
        return selected;
    }
}
