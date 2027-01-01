import { deterministicMath as M } from '../../../vendor/gamekit/deterministic.js';
import { N, R, STEP, clamp, noiseField } from './terrain.js';
export function smooth(lo, hi, x) {
    const t = clamp((x - lo) / (hi - lo));
    return t * t * (3 - 2 * t);
}
export function randomAt(seed, x, z) {
    let u = seed ^ M.imul(x, 0x5bd1e995) ^ M.imul(z, 0x27d4eb2d);
    u = M.imul(u ^ (u >>> 16), 0x7feb352d);
    u = M.imul(u ^ (u >>> 15), 0x846ca68b);
    u ^= u >>> 16;
    return () => {
        u = (M.imul(u, 1664525) + 1013904223) >>> 0;
        return u / 4294967296;
    };
}
// All vegetation and ground shaders use the same metres, slopes and river datum.
// Sample these maps at the original DEM resolution, independent of render LOD.
export function habitats(w) {
    const noise = noiseField(w.seed ^ 0x65af63cf);
    const field = () => new Float32Array(N * N);
    const basalt = field();
    const wet = field(),
        forest = field(),
        rock = field(),
        grass = field(),
        shore = field(),
        sun = field(),
        slope = field(),
        dry = field();
    const H = w.H;
    for (let j = 0; j < N; j++) {
        const z = j * STEP - R,
            river = w.channel(z),
            water = w.water(z),
            width = w.radius(z);
        for (let i = 0; i < N; i++) {
            const x = i * STEP - R,
                k = j * N + i,
                h = H[k];
            const left = H[k - (i > 0 ? 1 : 0)],
                right = H[k + (i < N - 1 ? 1 : 0)],
                top = H[k - (j > 0 ? N : 0)],
                bottom = H[k + (j < N - 1 ? N : 0)];
            const gx = (right - left) / 8,
                gz = (bottom - top) / 8,
                s = M.sqrt(gx * gx + gz * gz),
                hollow = clamp((left + right + top + bottom - 4 * h) * 0.38, -1, 1);
            slope[k] = s;
            const exposure = clamp(0.54 + ((0.78 * gx + 0.59 * gz + 0.17) / M.sqrt(1 + s * s)) * 0.56);
            sun[k] = exposure;
            const dist = M.abs(x - river),
                bank = dist - width,
                above = h - water;
            const stream = width > 0 ? (1 - smooth(4, 44, bank)) * (1 - smooth(1, 10, above)) : 0;
            const damp = clamp(M.log2(1 + w.flow[(j >> 1) * 513 + (i >> 1)]) * 0.105);
            const fieldNoise = noise(x / 119 + 51, z / 139 + 2),
                fine = noise(x / 29, z / 38),
                detail = noise(x / 11, z / 9);
            const patch = fieldNoise * 0.57 + noise(x / 52, z / 75) * 0.33 + fine * 0.21 + detail * 0.11;
            shore[k] = M.max(
                (width > 0 ? 1 - smooth(1, 13, M.abs(bank)) : 0) * (1 - smooth(2, 5, M.abs(above))),
                1 - smooth(1, 6, M.abs(h)),
            );
            wet[k] = clamp(
                0.38 +
                    stream * 0.53 +
                    0.19 * hollow +
                    0.27 * damp +
                    0.48 * (0.66 - exposure) +
                    0.17 * fine +
                    0.11 * fieldNoise,
            );
            const ash = (basalt[k] = w.journey.massif.contour(x, z));
            const summit = smooth(275, 440, h + patch * 65);
            const cliff = smooth(0.44, 0.99, s + patch * 0.19 - hollow * 0.11);
            rock[k] = clamp(cliff + summit * (1 - cliff) * 0.84);
            dry[k] = clamp(
                0.33 +
                    0.37 * noise(x / 54 + 63, z / 65 - 41) +
                    0.22 * detail +
                    0.21 * fieldNoise +
                    0.64 * (exposure - 0.5) -
                    0.53 * wet[k] +
                    0.3 * summit,
            );
            if (h < 0.03 || (width > 0 && bank < 0 && above < 0)) {
                continue;
            }
            const inland = (1 - smooth(0.61, 0.94, s)) * (1 - smooth(236, 366, h + patch * 42)) * smooth(1.8, 8, h);
            const climate =
                0.26 +
                patch +
                0.17 * wet[k] +
                0.26 * smooth(36, 128, dist) +
                0.18 * (0.65 - exposure) -
                0.15 * smooth(130, 320, h);
            const clusters = smooth(0.15, 0.68, climate);
            // The divide has exposed meadow down the centre; its shoulders frame the view.
            const clearing = smooth(10, 53, dist + fine * 6);
            const grove =
                stream * smooth(1, 8, bank) * (1 - smooth(13, 34, bank)) * (0.61 + 0.38 * fine + 0.19 * fieldNoise);
            forest[k] = (1 - smooth(0.06, 0.78, ash)) * inland * M.max(clusters * clearing, grove);
            grass[k] =
                (1 - smooth(0, 0.84, ash)) *
                clamp(
                    (1 - rock[k]) *
                        (1 - forest[k] * 0.59) *
                        (1 - 0.78 * dry[k]) *
                        (1 - 0.76 * shore[k]) *
                        smooth(0.05, 2.4, h),
                );
        }
    }
    const sample = w.sample;
    function at(x, z) {
        return {
            height: sample(x, z),
            basalt: sample(x, z, basalt),
            slope: sample(x, z, slope),
            forest: sample(x, z, forest),
            grass: sample(x, z, grass),
            wet: sample(x, z, wet),
            shore: sample(x, z, shore),
            rock: sample(x, z, rock),
            sun: sample(x, z, sun),
        };
    }
    return { basalt, wet, forest, rock, grass, shore, sun, slope, dry, at };
}
