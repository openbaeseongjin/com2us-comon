import { deterministicMath as M } from '../../../vendor/gamekit/deterministic.js';
// Distances in metres. x east, z south. Entire catchment solved before tiling.
export const N = 1025,
    STEP = 4,
    R = 2048;
export const clamp = (v, l = 0, h = 1) => M.min(h, M.max(l, v));
const lerp = (a, b, t) => a + (b - a) * t;
function curve(t) {
    return t * t * (3 - 2 * t);
}
function smooth(a, b, v) {
    return curve(clamp((v - a) / (b - a)));
}
function bell(t) {
    return M.exp(-t * t);
}
export function noiseField(seed) {
    let state = seed >>> 0;
    const table = new Float32Array(65536);
    for (let i = 0; i < table.length; i++) {
        state = (M.imul(1664525, state) + 1013904223) >>> 0;
        table[i] = state / 2147483648 - 1;
    }
    return (x, z) => {
        const i = M.floor(x),
            j = M.floor(z),
            a = curve(x - i),
            b = curve(z - j);
        const p = (i & 255) + ((j & 255) << 8),
            q = ((i + 1) & 255) + ((j & 255) << 8);
        return lerp(lerp(table[p], table[q], a), lerp(table[(p + 256) & 65535], table[(q + 256) & 65535], a), b);
    };
}
// Priority flood on the coarse DEM. Each sample drains to an earlier sample;
// on slopes prefer the steepest downhill neighbour, including diagonal distance.
function drainage(h) {
    const n = 513,
        L = n * n,
        f = new Float32Array(L),
        q = new Float32Array(L).fill(1),
        parent = new Int32Array(L).fill(-1),
        order = new Int32Array(L),
        heap = new Int32Array(L),
        seen = new Uint8Array(L);
    let num = 0;
    function push(i, v) {
        f[i] = v;
        seen[i] = 1;
        let j = num++;
        while (j > 0) {
            const p = (j - 1) >> 1;
            if (f[heap[p]] <= v) {
                break;
            }
            heap[j] = heap[p];
            j = p;
        }
        heap[j] = i;
    }
    function pop() {
        const i = heap[0],
            v = heap[--num];
        let j = 0;
        while (2 * j + 1 < num) {
            let k = 2 * j + 1;
            if (k + 1 < num && f[heap[k + 1]] < f[heap[k]]) {
                k++;
            }
            if (f[heap[k]] >= f[v]) {
                break;
            }
            heap[j] = heap[k];
            j = k;
        }
        heap[j] = v;
        return i;
    }
    for (let i = 0; i < L; i++) {
        if (i < n || i >= L - n || i % n === 0 || i % n === n - 1) {
            push(i, h[i]);
        }
    }
    const offsets = [-1, 1, -n, n, -n - 1, -n + 1, n - 1, n + 1];
    for (let t = 0; t < L; t++) {
        const i = pop();
        order[t] = i;
        const x = i % n;
        for (let k = 0; k < 8; k++) {
            const j = i + offsets[k];
            if (j < 0 || j >= L || seen[j] || M.abs((j % n) - x) > 1) {
                continue;
            }
            parent[j] = i;
            push(j, M.max(h[j], f[i]));
        }
        if (parent[i] >= 0) {
            let best = 0;
            for (let k = 0; k < 8; k++) {
                const j = i + offsets[k],
                    s = (f[i] - f[j]) * (k < 4 ? 1 : M.SQRT1_2);
                if (seen[j] && s > best) {
                    parent[i] = j;
                    best = s;
                }
            }
        }
    }
    for (let t = L - 1; t >= 0; t--) {
        const i = order[t];
        if (parent[i] >= 0) {
            q[parent[i]] += q[i];
        }
    }
    return { q, parent, order };
}
function blur(a, n, passes) {
    const b = new Float32Array(a);
    for (let t = 0; t < passes; t++) {
        for (let i = n; i < a.length - n; i++) {
            b[i] = (a[i - 1] + 2 * a[i] + a[i + 1]) * 0.25;
        }
        for (let i = n; i < a.length - n; i++) {
            a[i] = (b[i - n] + 2 * b[i] + b[i + n]) * 0.25;
        }
    }
    return a;
}
export function generate(seed, baked) {
    const noise = noiseField(seed),
        phase = (seed % 997) * 0.0063;
    const saddle = 101 + 29 * noise(57, 14),
        southScale = 365 + 62 * noise(26, 75),
        northScale = 287 + 50 * noise(12, 109);
    const drift = 160 * noise(44, 24),
        lean = 230 * noise(118, 99);
    const channel = (z) => {
        const a = M.abs(z),
            k = z > 0 ? 1 : -1;
        const bend = 0.94 + 0.24 * M.sin(phase);
        return (
            drift +
            lean * M.tanh(z / 700) +
            k * bend * (46 * M.sin(a / 102 + 0.5) + 15 * M.sin(a / 53 - 0.4) - 16) +
            smooth(180, 850, a) * (90 * M.sin(z / 210 + phase) + 51 * M.sin(z / 101 + phase)) +
            12 * noise(18, z / 148) +
            smooth(140, 630, a) * 42 * noise(14, z / 232)
        );
    };
    const water = (z) => {
        const a = M.abs(z);
        return (
            7 + saddle * bell(a / (z > 0 ? southScale : northScale)) + 36 * bell(a / 1040) - 32 * smooth(1100, 1990, a)
        );
    };
    const radius = (z) =>
        smooth(100, 255, M.abs(z)) *
        (5 + 10 * smooth(150, 530, M.abs(z)) + 9 * smooth(580, 1300, M.abs(z))) *
        (1 + 0.17 * noise(z / 87, 31));
    const pass = channel(0);
    function solve() {
        const size = N * N,
            H = new Float32Array(size),
            wet = new Float32Array(size),
            resist = new Float32Array(size);
        for (let j = 0; j < N; j++) {
            const z = j * STEP - R,
                az = M.abs(z),
                cx = channel(z),
                level = water(z),
                half = radius(z);
            const valley = 0.35 + 0.72 * smooth(0, 550, az);
            for (let i = 0; i < N; i++) {
                const x = i * STEP - R,
                    id = j * N + i;
                const dx = x - cx,
                    d = M.abs(dx),
                    edge = d - half;
                const warpX = noise(x / 400 + 9, z / 420 - 1) * 69 + noise(x / 132, z / 128) * 11;
                const warpZ = noise(x / 467, z / 413) * 73 + noise(x / 139 + 5, z / 139) * 17;
                const u = x + warpX - drift,
                    v = z + warpZ;
                const fold = v - 90 * M.sin(u / 222 + phase) - 105 * M.sin(u / 590);
                const neck = (z > 0 ? 140 : 230) * valley;
                const slope = smooth(32, 465 * valley + 190, d);
                const relief = smooth(28, 165, d);
                const backbone =
                    (301 + 86 * noise(u / 208, 9) + 69 * M.sin(u / 170 + phase)) * bell(fold / (dx > 0 ? 387 : 311));
                const shoulder =
                    208 * bell((M.abs(u) - 970 + 200 * M.cos(v / 310)) / 485) * (0.8 + 0.32 * M.sin(v / 201 + phase));
                const far = (298 + 126 * noise(u / 299, 7)) * bell((v + 1320 - 180 * M.cos(u / 287)) / 297);
                const fingers = M.pow(1 - M.abs(noise((u + 0.68 * v) / 281, (v - 0.2 * u) / 420)), 2);
                const apron = 1 - 0.74 * bell((z + 730) / 380) * bell(x / 990);
                const massif =
                    slope * (backbone + shoulder * 0.78 + far + 42 + noise(u / 430 + 6, v / 380) * 67) * apron;
                const steep = clamp(massif / 250);
                const fine =
                    (fingers - 0.47) * 81 +
                    noise(u / 115, v / 142) * 31 +
                    noise(u / 61 + 16, v / 64) * 14 +
                    noise(x / 30, z / 30) * 5 +
                    noise(x / 13, z / 13) * 1.9;
                const base = level + massif + smooth(16, neck + 92, d) * 17 + relief * noise(u / 176, v / 189) * 10;

                let ht = base + fine * (0.025 + 0.16 * relief + steep * 0.91);
                // Low saddles and asymmetric alluvial terraces leave room for a walking line.
                const terrace =
                    1.65 +
                    M.max(0, edge) * (0.078 + 0.026 * noise(x / 55, z / 72)) +
                    smooth(5, 43, edge) * (1.75 * noise(x / 44, z / 60) + 0.55 * noise(x / 19, z / 17));
                const blend = smooth(30, 126, edge);
                ht = lerp(level + terrace, ht, blend);
                if (half > 0) {
                    const depth = 0.35 + 0.8 * smooth(2, 14, half);
                    const bank = level + clamp(edge / 4, -1, 1) * depth;
                    ht = lerp(bank, ht, smooth(0, 12, edge));
                }
                const crest = 7 * bell(z / 62) * bell(dx / 75) * (1 - smooth(72, 100, az));
                H[id] = ht + crest + smooth(4, 32, edge) * (0.48 * noise(x / 14, z / 20) + 0.25 * noise(x / 9, z / 7));
                wet[id] = half > 0 ? 1 - smooth(-2, 3, edge) : 0;
                resist[id] = smooth(20, 96, edge) * (0.22 + 0.78 * steep);
            }
        }
        const m = 513,
            small = new Float32Array(m * m);
        let flow;
        for (let pass = 0; pass < 2; pass++) {
            for (let j = 0; j < m; j++) {
                for (let i = 0; i < m; i++) {
                    small[j * m + i] = H[j * N * 2 + i * 2];
                }
            }
            const drains = drainage(small);
            flow = drains.q;
            const cut = new Float32Array(flow.length);
            for (let i = m; i < flow.length - m; i++) {
                const grad = M.hypot(small[i - 1] - small[i + 1], small[i - m] - small[i + m]) / 16;
                cut[i] = M.min(15, M.pow(flow[i], 0.38) * M.min(1, grad) * 2.6);
            }
            // Redistribute eroded material down the drainage tree. Low-gradient reaches
            // retain sediment; steep slopes pass most of it to the next sample.
            const load = new Float32Array(m * m);
            for (let t = load.length - 1; t >= 0; t--) {
                const i = drains.order[t],
                    j = drains.parent[i];
                if (j < 0) {
                    continue;
                }
                const slope = M.max(0, small[i] - small[j]) / 8;
                const deposit = M.min(3.5, load[i] * 0.36 * M.exp(-slope * 9));
                load[j] += load[i] + cut[i] - deposit;
                cut[i] -= deposit;
            }
            blur(cut, m, pass ? 1 : 4);
            for (let j = 1; j < N - 1; j++) {
                for (let i = 1; i < N - 1; i++) {
                    const k = j * N + i,
                        o = (j >> 1) * m + (i >> 1),
                        r = resist[k];
                    const erosion = lerp(
                        lerp(cut[o], cut[o + 1], (i & 1) * 0.5),
                        lerp(cut[o + m], cut[o + m + 1], (i & 1) * 0.5),
                        (j & 1) * 0.5,
                    );
                    const talus = (H[k - 1] + H[k + 1] + H[k - N] + H[k + N]) * 0.25 - H[k];
                    H[k] += r * (-erosion * 1.25 + clamp(talus, -2.5, 2.5) * 0.45);
                }
            }
        }
        for (let j = 0; j < m; j++) {
            for (let i = 0; i < m; i++) {
                small[j * m + i] = H[j * N * 2 + i * 2];
            }
        }
        flow = drainage(small).q;
        return { H, wet, flow };
    }
    const { H, wet, flow } = baked ?? solve();
    function sample(x, z, field = H) {
        const u = clamp((x + R) / STEP, 0, N - 1.001),
            v = clamp((z + R) / STEP, 0, N - 1.001),
            i = u | 0,
            j = v | 0,
            a = u - i,
            b = v - j,
            o = j * N + i;
        return a + b <= 1
            ? field[o] * (1 - a - b) + field[o + 1] * a + field[o + N] * b
            : field[o + N + 1] * (a + b - 1) + field[o + N] * (1 - a) + field[o + 1] * (1 - b);
    }
    const ground = (x, z) => M.max(sample(x, z), 0);
    const waterAt = (x, z) => (M.abs(x - channel(z)) <= radius(z) + 4 && radius(z) > 0 ? M.max(0, water(z)) : 0);
    const points = [450, -78, -710].map((z, k) => ({
        x: channel(z) + [44, 7, -42][k],
        z,
        name: ['강변', '고갯마루', '하류 평원'][k],
    }));
    return {
        seed,
        H,
        flow,
        wet,
        channel,
        water,
        radius,
        sample,
        ground,
        waterAt,
        points,
        pass,
    };
}
