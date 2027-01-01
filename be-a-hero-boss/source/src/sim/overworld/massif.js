import { deterministicMath as M } from '../../../vendor/gamekit/deterministic.js';
import { noiseField } from './terrain.js';
import { smooth } from './ecology.js';

const gauss = (t) => M.exp(-t * t);
// The keep sits in the saddle between two broken spurs. The same local coordinates
// determine relief, the thinning forest and the direction of the rock strata.
export function makeMassif(w, castle) {
    const noise = noiseField(w.seed ^ 0x4ad36bf1);
    function contour(x, z) {
        const a = x - castle.x,
            b = z - castle.z;
        if (a < -460 || a > 630 || b < -582 || b > 495) {
            return 0;
        }
        const s = noise(x / 86, z / 95) * 44 + noise(x / 36, z / 33) * 16;
        const radius = M.hypot((a - b * 0.13) * 1.04, b * 0.86);
        const inland = x - w.channel(z) - w.radius(z);
        return (1 - smooth(148, 355, radius + s)) * smooth(6, 49, inland);
    }
    function height(x, z, h) {
        const a = x - castle.x,
            b = z - castle.z;
        const f = noise(x * 0.017, z * 0.014),
            g = noise(x * 0.046, z * 0.034),
            j = noise(x * 0.095, z * 0.09);
        const crinkle = f * 22 + g * 8 + j * 2;
        const u = a + crinkle,
            v = b + noise(x * 0.009, z * 0.011) * 24;
        const base = castle.y;
        const ridge = (dx, dz, width, length, shear) =>
            gauss((u - dx + (v - dz) * shear) / width) * gauss((v - dz) / length);
        const peaks = M.max(
            194 * ridge(-133, -103, 58, 121, -0.19),
            235 * ridge(171, -124, 98, 157, 0.52),
            148 * ridge(285, -38, 74, 195, -0.27),
            112 * ridge(-119, 64, 41, 98, 0.22),
            120 * ridge(124, 81, 63, 102, -0.45),
        );
        const promontory = base * (1 - smooth(110, 353, M.hypot(u, v * 0.81)));
        const teeth = (0.7 + 0.35 * f + 0.2 * g + 0.12 * j) * peaks;
        const shelf = promontory + teeth + (6 * g + 4 * j + 7 * f);
        const shoulder = base - 15 + crinkle * 0.75 - M.max(0, M.hypot(a, b) - 117) * 0.66;
        const upper = M.max(h, shelf, shoulder);
        const edge = M.max(M.abs(a) - 93, M.abs(b) - 64);
        const inside = 1 - smooth(0, 29 + 8 * f, edge);
        const high = upper + (base - upper) * inside;
        return h + (high - h) * smooth(4, 55, x - w.channel(z) - w.radius(z));
    }
    return { contour, height };
}
// Fractured tilted slabs on the spurs, with smaller scree at their feet.
export function placeCrags(w) {
    const q = w.journey,
        c = q.castle;
    let r = w.seed ^ 0x882043;
    const rand = () => {
        r = (M.imul(r, 1664525) + 1013904223) >>> 0;
        return r / 4294967296;
    };
    const rocks = [];
    function spire(x, y, z, r, h, lean) {
        rocks.push({
            x,
            y,
            z,
            radius: r * 0.92 + 0.28,
            r,
            h,
            lean,
            a: rand() * 6.28,
            k: 0.69 + rand() * 0.4,
            tint: 0.74 + rand() * 0.34,
            rand: Array.from({ length: 18 }, rand),
        });
    }
    for (let i = 0; i < 420; i++) {
        const side = rand() < 0.5 ? -1 : 1;
        const z = c.z - 178 + rand() * 472,
            x = c.x + side * (33 + rand() * 212);
        const mask = q.massif.contour(x, z),
            h = w.ground(x, z);
        if (mask < 0.45 || h < 40 || q.inside(x, z, -6) || q.distance(x, z) < 26) {
            continue;
        }
        const strength = smooth(45, 195, h);
        const scale = (2 + rand() ** 2 * 14) * (0.31 + strength);
        const rise = scale * (1.45 + 1.9 * rand());
        for (let j = 0; j < 4; j++) {
            const xx = x + (rand() - 0.5) * scale * 1.65,
                zz = z + (rand() - 0.5) * scale;
            const size = scale * (0.47 + rand() * 0.5);
            if (
                q.distance(xx, zz) < size * 1.7 + 11 ||
                q.inside(xx, zz, -6) ||
                w.ground(xx, zz) < 24 ||
                xx < w.channel(zz) + w.radius(zz) + size * 1.7 + 4
            ) {
                continue;
            }
            spire(xx, w.ground(xx, zz), zz, size, rise * (0.51 + rand() * 0.51), side * (0.07 + 0.15 * rand()));
        }
    }
    // Rock wedges root the front curtain wall in the actual slope.
    for (const side of [-1, 1]) {
        for (let i = 0; i < 95; i++) {
            const x = c.x + side * (16 + rand() * 86),
                z = c.z + 54 + rand() * 34;
            const size = 2 + rand() * 6;
            spire(x, w.ground(x, z) - 2, z, size, size * (0.76 + rand() * 1.8), side * 0.18);
        }
    }
    return rocks;
}
