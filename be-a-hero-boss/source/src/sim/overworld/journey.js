import { deterministicMath as M } from '../../../vendor/gamekit/deterministic.js';
// A road is a horizontal offset from the river at each northing. The same
// centre-lines drive the earthworks, terrain shader, vegetation and atlas.
import { makeMassif } from './massif.js';
import { clamp, N, STEP, R } from './terrain.js';
import { smooth } from './ecology.js';
const mix = (a, b, t) => a + (b - a) * t;
export function planJourney(w, prepared = false) {
    const startZ = -76,
        gateZ = -1026,
        end = startZ - gateZ;
    const startX = M.max(...Array.from({ length: 11 }, (_, i) => w.channel(startZ - i * 9))) + 61;
    const xCastle = M.max(...Array.from({ length: 25 }, (_, i) => w.channel(gateZ + 60 - i * 9))) + 210;
    const yaw = M.atan2(xCastle - startX, end),
        co = M.cos(yaw),
        si = M.sin(yaw);
    const origin = {
        x: startX,
        z: startZ,
        y: w.water(startZ) + 11,
        name: '잿빛 마을',
    };
    const castle = {
        x: xCastle,
        z: gateZ - 65,
        // The worker has already raised the summit in the transferred grid.
        // Read the finished foundation under the keep, never add its relief twice.
        y: prepared ? w.ground(xCastle, gateZ - 65) : clamp(w.ground(xCastle, gateZ) + 68, 150, 179),
        name: '마왕성',
    };
    const massif = makeMassif(w, castle);
    function villagePoint(x, z) {
        const u = x - startX,
            v = z - startZ;
        return { x: u * co + v * si, z: -u * si + v * co };
    }
    function worldPoint(x, z) {
        return { x: startX + x * co - z * si, z: startZ + x * si + z * co };
    }
    const samples = new Float32Array(4 * 2048);
    const paths = [[], []];
    for (let i = 0; i < 2048; i++) {
        const s = i - 32,
            z = startZ - s,
            r = w.channel(z),
            shore = r + w.radius(z);
        const direct = startX + (s * si) / co;
        const upper = M.max(shore + 102, M.min(shore + 174, direct + 9 * M.sin(s / 69)));
        const lower = shore + 48 + 20 * M.sin(s / 29 + (w.seed % 13)) + 12 * M.sin(s / 54 + 0.2);
        const high = mix(mix(direct, upper, smooth(100, 267, s)), xCastle, smooth(641, 921, s));
        const low = mix(mix(high, lower, smooth(82, 206, s)), high, smooth(682, 825, s));
        const x1 = s > 70 ? M.max(high, shore + 33) : high;
        const x2 = s > 70 ? M.min(x1, M.max(low, shore + 30)) : low;
        samples[i * 4] = x1;
        samples[i * 4 + 1] = x2;
        if (s >= 0 && s <= end) {
            paths[0].push({ x: x1, z });
            paths[1].push({ x: x2, z });
        }
    }
    // Smooth bends without changing endpoints.
    for (let pass = 0; pass < 4; pass++) {
        const a = samples.slice();
        for (let i = 106; i < 942; i++) {
            for (let k = 0; k < 2; k++) {
                samples[4 * i + k] = 0.25 * a[4 * i + k - 32] + 0.5 * a[4 * i + k] + 0.25 * a[4 * i + k + 32];
            }
        }
    }
    function road(z, k = 0) {
        const v = clamp(startZ - z + 32, 0, 2046),
            i = M.floor(v);
        return mix(samples[i * 4 + k], samples[i * 4 + 4 + k], v - i);
    }
    for (let k = 0; k < 2; k++) {
        for (let i = 0; i <= end; i++) {
            const point = paths[k][i];
            point.x = road(point.z, k);
            samples[4 * (i + 32) + 2 + k] = 1 / M.hypot(1, (road(point.z - 1, k) - road(point.z + 1, k)) * 0.5);
        }
    }
    function distance(x, z) {
        const s = startZ - z;
        if (s < -17 || s > end + 1) {
            return Infinity;
        }
        const j = 4 * (32 + M.round(clamp(s, 0, end)));
        return M.min(M.abs(x - road(z)) * samples[j + 2], M.abs(x - road(z, 1)) * samples[j + 3]);
    }
    const sites = [
        [178, 1, 'wolf', '잿빛 숲', -12],
        [299, 0, 'wolf', '늑대 고개', 12],
        [370, 1, 'challenger', '강변 초지', 13],
        [532, 1, 'wolf', '버드나무 여울', -12],
        [555, 0, 'challenger', '옛 경비대 길', -12],
        [697, 1, 'ember', '잉걸 둔치', 12],
        [773, 0, 'ember', '잉걸 황야', -12],
    ].map(([s, lane, kind, name, off]) => {
        const z = startZ - s;
        return { x: road(z, lane) + off, z, kind, name, lane };
    });
    function inside(x, z, extra = 0) {
        if (M.abs(z - startZ) < 115) {
            const v = villagePoint(x, z);
            if (M.abs(v.x) < 34 + extra && v.z >= -74 - extra && v.z <= 19 + extra) {
                return true;
            }
        }
        if (M.abs(x - castle.x) < 100 + extra && M.abs(z - castle.z) < 71 + extra) {
            return true;
        }
        return false;
    }
    function reserved(x, z) {
        if (inside(x, z, 3) || distance(x, z) < 5.6) {
            return true;
        }
        const s = startZ - z;
        if (s > 70 && s < 181 && M.abs(x - startX - (s * si) / co) < 5.5) {
            return true;
        }
        if (s >= 334 && s <= 386 && M.abs(x - mix(paths[1][342].x, sites[2].x, clamp((s - 342) / 28))) < 7.5) {
            return true;
        }
        for (const p of sites) {
            if ((x - p.x) ** 2 + (z - p.z) ** 2 < 16 * 16) {
                return true;
            }
        }
        return false;
    }
    if (!prepared) {
        const roadHeights = [[], []];
        for (let k = 0; k < 2; k++) {
            for (let s = 0; s <= end; s++) {
                const z = startZ - s,
                    level = w.water(z);
                const natural = clamp(w.sample(road(z, k), z), level + 3, level + (k === 1 ? 11 : 32));
                const hill = mix(natural, castle.y, smooth(619, 937, s));
                const town = origin.y - (0.17 * s) / co;
                roadHeights[k].push(mix(town, hill, smooth(76, 195, s)));
            }
        }
        for (const hs of roadHeights) {
            for (let t = 0; t < 5; t++) {
                const copy = hs.slice();
                for (let i = 80; i < end - 2; i++) {
                    hs[i] = copy[i] * 0.5 + 0.25 * (copy[i - 13] + copy[M.min(i + 13, end)]);
                }
            }
        }
        // Shape the town terrace, both traversable verges and the citadel foundation.
        // Never dam the channel or create a new traversable floor over the river.
        for (let j = 0; j < N; j++) {
            const z = j * STEP - R,
                s = startZ - z,
                r = w.channel(z) + w.radius(z);
            if (s < -90 || s > end + 585) {
                continue;
            }
            const a = road(z),
                b = road(z, 1),
                idx = clamp(s, 0, end);
            for (let i = 0; i < N; i++) {
                const x = i * STEP - R,
                    o = j * N + i;
                if (x < r + 4 || x > M.max(a, startX, xCastle) + 562) {
                    continue;
                }
                let h = w.H[o];
                if (s > 438) {
                    h = massif.height(x, z, h);
                }
                if (s >= -15 && s <= end) {
                    const deltaA = M.abs(x - a),
                        deltaB = M.abs(x - b);
                    const separation = M.abs(a - b);
                    const level = mix(
                        roadHeights[1][idx],
                        roadHeights[0][idx],
                        smooth(0, 1, (x - b) / M.max(0.01, separation)),
                    );
                    const blend = 1 - smooth(11, s > 760 ? 46 : 64, M.min(deltaA, deltaB));
                    h = mix(h, level, blend);
                    if (s < 245) {
                        h = mix(
                            M.min(h, origin.y + 0.13 * s + M.abs(x - startX - (s * si) / co) * 0.65),
                            h,
                            smooth(195, 245, s),
                        );
                    }
                }
                if (s < 160) {
                    const v = villagePoint(x, z),
                        edge = M.max(M.abs(v.x) - 35, -v.z - 76, v.z - 22);
                    h = mix(h, origin.y + 0.17 * v.z, 1 - smooth(0, 40, edge));
                }
                const edge = M.max(M.abs(x - xCastle) - 101, M.abs(z - castle.z) - 72);
                if (edge < 26) {
                    h = mix(h, castle.y, 1 - smooth(0, 26, edge));
                }
                w.H[o] = mix(w.H[o], h, smooth(4, 17, x - r));
            }
        }
    }
    const gate = { x: xCastle, z: gateZ + 4, name: '마왕성 앞' };
    const choices = [origin, { ...paths[1][342], name: '강변 사냥터' }, { ...paths[0][857], name: '마왕성 앞' }];
    const project = (x, z) => M.hypot(x - xCastle, z - gateZ);
    function region(x, z) {
        if (project(x, z) < 20) {
            return '마왕성 성문';
        }
        if (project(x, z) < 144) {
            return '마왕성 외곽';
        }
        const v = villagePoint(x, z);
        if (M.abs(v.x) < 45 && v.z >= -78 && v.z < 31) {
            return '잿빛 마을';
        }
        const site = sites.reduce(
            (best, p) => (M.hypot(p.x - x, p.z - z) < (best ? M.hypot(best.x - x, best.z - z) : 56) ? p : best),
            null,
        );
        if (site) {
            return site.name;
        }
        if (massif.contour(x, z) > 0.5) {
            return '검은 암릉';
        }
        if (distance(x, z) < 15) {
            return M.abs(x - road(z)) < M.abs(x - road(z, 1)) ? '마왕성 옛길' : '강변 오솔길';
        }
        return null;
    }
    return {
        massif,
        origin,
        castle,
        gate,
        choices,
        paths,
        sites,
        yaw,
        startZ,
        end,
        samples,
        road,
        inside,
        reserved,
        distance,
        region,
        villagePoint,
        worldPoint,
        project,
    };
}
