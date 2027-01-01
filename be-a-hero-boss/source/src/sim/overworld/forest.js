import { deterministicMath as M } from '../../../vendor/gamekit/deterministic.js';
import { R, clamp } from './terrain.js';
import { smooth, randomAt } from './ecology.js';
const SIDE = 64;
export function canopy(w, eco) {
    const cells = new Array(SIDE * SIDE);
    const key = (i, j) => j * SIDE + i;
    const cell = (n) => M.floor((n + R) / 64);
    const lookouts = w.points.map((p, i) => {
        const dz = i === 2 ? 290 : -280;
        const a = M.atan2(w.channel(p.z + dz) - p.x, -dz) + (i === 0 ? -0.12 : i === 1 ? -0.15 : 0);
        return { ...p, s: M.sin(a), c: -M.cos(a) };
    });
    function generate(i, j) {
        const trees = [];
        const x0 = i * 64 - R,
            z0 = j * 64 - R;
        for (let iz = 0; iz < 11; iz++) {
            for (let ix = 0; ix < 11; ix++) {
                const rnd = randomAt(w.seed ^ 903271, 11 * i + ix, 11 * j + iz);
                const x = x0 + ((ix + 0.18 + rnd() * 0.64) * 64) / 11,
                    z = z0 + ((iz + 0.18 + rnd() * 0.64) * 64) / 11;
                const f = w.sample(x, z, eco.forest);
                if (rnd() > 0.91 * f + 0.008 || w.journey.reserved(x, z) || w.sample(x, z, eco.basalt) > 0.73) {
                    continue;
                }
                const y = w.sample(x, z),
                    h = w.waterAt(x, z);
                if (y < 2 || y < h + 1.0 || w.sample(x, z, eco.slope) > 0.87) {
                    continue;
                }
                const d = M.abs(x - w.channel(z)),
                    edge = d - w.radius(z);
                if (w.radius(z) > 0 && edge < 3.4) {
                    continue;
                }
                if (
                    lookouts.some((p) => {
                        const u = x - p.x,
                            v = z - p.z,
                            a = u * p.s + v * p.c,
                            b = M.abs(u * p.c - v * p.s);
                        return u * u + v * v < 58 || (a > 0 && a < (p === lookouts[1] ? 112 : 45) && b < 3.7 + a * 0.2);
                    })
                ) {
                    continue;
                }
                const wet = w.sample(x, z, eco.wet);
                const fir =
                    rnd() <
                    clamp(0.15 + smooth(45, 183, y) * 0.8 + 0.22 * (1 - wet) - 0.68 * (1 - smooth(0, 38, edge)));
                const size = (fir ? 8.8 : 5.7) * (1 + f * 0.36) * (0.67 + 0.61 * rnd());
                const sun = w.sample(x, z, eco.sun);
                const width = (0.76 + 0.41 * rnd()) * size;
                const value = (0.8 + 0.3 * rnd()) * (0.69 + 0.43 * sun);
                trees.push({
                    id: (j * 64 + i) * 121 + iz * 11 + ix,
                    x,
                    z,
                    y,
                    kind: fir ? 'fir' : 'alder',
                    variant: M.floor(rnd() * 3),
                    size,
                    width,
                    angle: rnd() * M.PI * 2,
                    value,
                    red: 0.89 + 0.28 * rnd(),
                    range: 0.78 + 0.4 * rnd(),
                    radius: 0.245 + size * (fir ? 0.015 : 0.019),
                });
            }
        }
        return trees;
    }
    function query(x, z, r, visit) {
        const x0 = M.max(0, cell(x - r)),
            x1 = M.min(SIDE - 1, cell(x + r)),
            z0 = M.max(0, cell(z - r)),
            z1 = M.min(SIDE - 1, cell(z + r));
        for (let j = z0; j <= z1; j++) {
            for (let i = x0; i <= x1; i++) {
                const trees = (cells[key(i, j)] ??= generate(i, j));
                for (const t of trees) {
                    const dx = t.x - x,
                        dz = t.z - z,
                        d = dx * dx + dz * dz;
                    if (d < r * r) {
                        visit(t, d);
                    }
                }
            }
        }
    }
    return query;
}
