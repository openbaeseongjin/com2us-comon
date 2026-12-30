/** Episode-local adaptive readout. The engine supplies only public telegraphs
 * and confirmed combat outcomes. No scenario config, opponent state or RNG. */
const f = Math.fround;
const clamp = (x) => f(Math.max(-1, Math.min(1, x)));
const boundedGain = (params) =>
    Array.isArray(params) && params.length === 3 && params.every(Number.isFinite) && params[2] > 0;
const finite = (x) => Number.isFinite(x) && Math.abs(x) <= 1;
export class FastMemory {
    static schema = 'timing-delta-v1';
    static width = 18;
    static channels = 7;
    static size = this.width * this.channels;
    static initial() {
        return {
            trace: Array(this.width).fill(0),
            association: Array(this.width).fill(0),
            count: 0,
            pending: null,
            mean: 0,
            mass: 0,
            magnitude: 0,
            eligibility: 0,
            value: 0,
            modulation: 0,
        };
    }
    static valid(m, tick = Infinity) {
        return (
            !!m &&
            [m.trace, m.association].every((v) => Array.isArray(v) && v.length === this.width && v.every(finite)) &&
            Number.isSafeInteger(m.count) &&
            m.count >= 0 &&
            m.count <= tick &&
            [m.mean, m.mass, m.magnitude, m.eligibility, m.value, m.modulation].every(finite) &&
            m.mass >= 0 &&
            m.magnitude >= 0 &&
            m.eligibility >= 0 &&
            (m.pending === null || (!!m.pending && typeof m.pending.pattern === 'string' && finite(m.pending.delta)))
        );
    }
    #timing;
    #projection;
    #skills;
    #params;
    #bank;
    #innovation;
    static context(m, x) {
        return [m.mass ? f(m.mean / m.mass) : 0, ...x.slice(35, 45)];
    }
    constructor(config) {
        if (
            config.schema !== FastMemory.schema ||
            !Array.isArray(config.projection) ||
            config.projection.length !== FastMemory.size ||
            !config.projection.every(Number.isFinite) ||
            !Object.keys(config.timing).length ||
            !Object.values(config.timing).every(
                (r) => Array.isArray(r) && r.length && r.every((x) => Number.isFinite(x) && x > 0),
            )
        ) {
            throw new Error('Invalid fast memory parameters');
        }
        if (config.bank) {
            if (
                !config.bank.length ||
                !config.bank.every(
                    (r) =>
                        r.context.length === 11 &&
                        r.context.every(Number.isFinite) &&
                        r.projection.length === FastMemory.size &&
                        r.projection.every(Number.isFinite),
                )
            ) {
                throw new Error('Invalid memory bank');
            }
            this.#bank = structuredClone(config.bank);
        }
        if (config.skills) {
            if (
                !config.skills.length ||
                !config.skills.every(
                    (r) =>
                        (r.params === undefined || boundedGain(r.params)) &&
                        r.context.length === 10 &&
                        r.context.every(Number.isFinite) &&
                        r.prior.length === FastMemory.width &&
                        r.prior.every(Number.isFinite),
                ) ||
                !boundedGain(config.params)
            ) {
                throw new Error('Invalid plastic readout');
            }
            this.#skills = structuredClone(config.skills);
            this.#params = config.params.slice();
        }
        if (config.innovation !== undefined && typeof config.innovation !== 'boolean') {
            throw new Error('Invalid error estimator');
        }
        this.#innovation = config.innovation === true;
        this.#timing = structuredClone(config.timing);
        this.#projection = Float32Array.from(config.projection);
    }
    // Indices follow the frozen challenger-1 schema in ArenaPolicy.features:
    // 35..44 move descriptors, 54..93 boss token, 76 duration, 93 warning.
    static key(x) {
        // Phase, pattern, combo, variant are encoded in the existing public features.
        return [46, 78, 47, 79].map((i) => Math.round(x[i] * 1000)).join('/');
    }
    update(m, view, features, prior) {
        // Read the cue when it appears but commit its timing only after a
        // matching public release. The policy reads the update next tick.
        const next = { ...m, eligibility: f(m.eligibility * 0.96) };
        let reward = 0;
        for (const e of view.events) {
            if (!Number.isInteger(e.id)) {
                continue;
            }
            if (e.type === 'hit') {
                reward += e.damage / 100;
            }
            if (e.type === 'hurt') {
                reward -= e.damage / 30;
            }
            if (e.shadowId !== undefined) {
                continue;
            }
            if (e.type === 'warning') {
                const x = features.x;
                const reference = this.#timing[FastMemory.key(x)];
                const observed = x[76];
                const expected =
                    reference?.reduce((a, b) => (Math.abs(observed - a) <= Math.abs(observed - b) ? a : b)) ?? observed;
                next.pending = { pattern: e.pattern, delta: expected > 0 ? clamp(observed / expected - 1) : 0 };
            }
            if (e.type === 'release' && next.pending?.pattern === e.pattern) {
                const error = next.pending.delta;
                // Delta rule on signed and unsigned deviations. Canceled warnings
                // cannot train the timing estimate. A later cue replaces them.
                next.mass = clamp(m.mass + 0.65 * (1 - m.mass));
                next.mean = clamp(m.mean + 0.65 * (error - m.mean));
                const surprise = Math.abs(error - (this.#innovation ? m.mean : 0));
                next.magnitude = clamp(m.magnitude + 0.65 * (surprise - m.magnitude));
                next.eligibility = f(Math.abs(error));
                next.pending = null;
                next.count++;
            }
        }
        // A transient eligibility trace associates delayed outcomes with
        // recent changes. Only this match's state receives the update.
        const delta = clamp(reward) - m.value;
        next.value = clamp(m.value + 0.08 * delta);
        next.modulation = clamp(0.985 * m.modulation + next.eligibility * delta);
        // Three-factor association. Eligibility belongs to previous actions,
        // never to the response about to be chosen. All other columns decay.
        const f0 = prior?.phase === 'castle' ? prior.factors : undefined;
        const active = new Set(f0 ? [f0[3], 7 + f0[2], ...(f0[1] === 'none' ? [17] : [])] : []);
        next.trace = m.trace.map((v, j) => clamp(0.8 * v + 0.2 * Number(active.has(j))));
        next.association = m.association.map((v, j) => clamp(0.98 * v + delta * next.trace[j]));
        return next;
    }
    apply(m, x, control, scores) {
        const a = m.magnitude;
        const channels = [a, m.mean, m.modulation, a * x[93], a * x[50], a * x[45], a * x[9]];
        let weights = this.#projection;
        if (this.#bank) {
            const key = FastMemory.context(m, x);
            let best = Infinity;
            for (const item of this.#bank) {
                const distance = key.reduce((total, v, i) => total + (v - item.context[i]) ** 2, 0);
                if (distance < best) {
                    best = distance;
                    weights = item.projection;
                }
            }
        }
        const b = new Float32Array(FastMemory.width);
        for (let i = 0; i < channels.length; i++) {
            for (let j = 0; j < b.length; j++) {
                b[j] += weights[i * b.length + j] * channels[i];
            }
        }
        if (this.#skills) {
            const key = x.slice(35, 45);
            const nearest = this.#skills.reduce(
                (acc, s) => {
                    const distance = key.reduce((v, z, j) => v + (z - s.context[j]) ** 2, 0);
                    return distance < acc.distance ? { distance, prior: s.prior, params: s.params } : acc;
                },
                { distance: Infinity },
            );
            const { prior } = nearest;
            const [strength, feedback, scale] = nearest.params ?? this.#params;
            const gain = a / (a + scale);
            for (let i = 0; i < b.length; i++) {
                b[i] += gain * (strength * prior[i] + feedback * m.association[i]);
            }
        }
        for (let i = 0; i < 63; i++) {
            control[i] += b[i % 7] + b[7 + Math.floor(i / 7)];
        }
        control[66] += b[16];
        scores[0] += b[17];
    }
}
