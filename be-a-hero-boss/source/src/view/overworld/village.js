import { plots } from '../../sim/overworld/town.js';
import * as T from 'three';

// Village coordinates use the ridge road as the local -Z axis. The timber
// houses stand upright on stepped masonry rather than following the hillside.
export function createVillage(ground) {
    const group = new T.Group();
    group.name = 'Highland hamlet';
    const p = [],
        c = [],
        col = new T.Color();
    const beam = 0x603b2a,
        oak = 0x865038,
        dark = 0x3d2c29,
        honey = 0xb47a46,
        iron = 0x38383b;
    const rock = 0x897e72,
        stone = 0xb4a597,
        frost = 0xffecc8,
        warm = 0xffc370,
        teal = 0x316364;
    const red = 0xb23e2c,
        gold = 0xf3bf66,
        pi = Math.PI;
    let key = 41;
    function rnd() {
        key = (Math.imul(key, 1664525) + 1013904223) >>> 0;
        return key / 4294967296;
    }
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    function tri(a, b, d, color) {
        col.set(color);
        p.push(...a, ...b, ...d);
        for (let i = 0; i < 3; i++) {
            c.push(col.r, col.g, col.b);
        }
    }
    function quad(a, b, d, e, color) {
        tri(a, b, d, color);
        tri(a, d, e, color);
    }
    function box(x, y, z, w, h, d, color) {
        const l = x - w / 2,
            r = x + w / 2,
            b = y - h / 2,
            t = y + h / 2,
            n = z - d / 2,
            f = z + d / 2;
        const a = [l, b, n],
            e = [r, b, n],
            g = [l, b, f],
            j = [r, b, f],
            s = [l, t, n],
            u = [r, t, n],
            v = [l, t, f],
            m = [r, t, f];
        quad(g, j, m, v, color);
        quad(e, a, s, u, color);
        quad(a, g, v, s, color);
        quad(j, e, u, m, color);
        quad(v, m, u, s, color);
        quad(a, e, j, g, color);
    }
    function cyl(x, y, z, r, h, color, rt = r, n = 10) {
        const a = y - h / 2,
            b = y + h / 2;
        for (let i = 0; i < n; i++) {
            const t = (i * pi * 2) / n,
                s = ((i + 1) * pi * 2) / n;
            const point = (k, r, y) => [x + r * Math.sin(k), y, z + r * Math.cos(k)];
            const u = point(t, rt, b),
                v = point(s, rt, b);
            quad(point(t, r, a), point(s, r, a), v, u, color);
            tri([x, b, z], u, v, color);
        }
    }
    // Local façade axes, +u to the right and +v out of the façade.
    function face(x, y, z, side = 0) {
        const X = (u, v) => x + (side ? side * v : u),
            Z = (u, v) => z + (side ? -side * u : v);
        const rect = (u, t, v, w, h, d, tint) => box(X(u, v), y + t, Z(u, v), side ? d : w, h, side ? w : d, tint);
        function brace(u, t, a, b, v, width, depth, tint) {
            const len = Math.hypot(a - u, b - t),
                du = (width * 0.5 * (b - t)) / len,
                dt = (-width * 0.5 * (a - u)) / len;
            const point = (u, t, v) => [X(u, v), y + t, Z(u, v)];
            const ring = (k) => [
                point(u + du, t + dt, k),
                point(a + du, b + dt, k),
                point(a - du, b - dt, k),
                point(u - du, t - dt, k),
            ];
            const q = ring(v + depth / 2),
                r = ring(v - depth / 2);
            quad(...q, tint);
            quad(...r.reverse(), tint);
            r.reverse();
            for (let i = 0; i < 4; i++) {
                const j = (i + 1) % 4;
                quad(q[i], r[i], r[j], q[j], tint);
            }
        }
        function windowAt(u, t, shutters = false, lit = false, w = 0.76, h = 0.94) {
            rect(u, t, 0.035, w + 0.18, h + 0.19, 0.095, dark);
            rect(u, t, 0.093, w, h, 0.026, lit ? warm : 0x39454a);
            rect(u, t, 0.12, 0.056, h, 0.06, beam);
            rect(u, t + 0.056, 0.124, w, 0.064, 0.06, beam);
            rect(u, t - h / 2 - 0.08, 0.155, w + 0.35, 0.1, 0.32, oak);
            rect(u, t + h / 2 + 0.11, 0.1, w + 0.26, 0.095, 0.22, oak);
            if (shutters) {
                for (const s of [-1, 1]) {
                    const a = u + s * (w * 0.5 + 0.232);
                    rect(a, t, 0.072, 0.282, h, 0.1, teal);
                    for (const k of [-1, 1]) {
                        rect(a, t + k * h * 0.32, 0.13, 0.29, 0.06, 0.05, 0x25494c);
                    }
                }
            }
        }
        function entry(u) {
            rect(u, 1.07, 0.078, 1.36, 2.21, 0.169, dark);
            for (let i = -2; i <= 2; i++) {
                rect(u + i * 0.211, 1.014, 0.174, 0.203, 2.014, 0.05, i % 2 ? oak : 0x915537);
            }
            for (const h of [0.28, 1.74]) {
                rect(u, h, 0.212, 1.02, 0.088, 0.054, iron);
            }
            rect(u, 2.223, 0.13, 1.57, 0.177, 0.28, beam);
            rect(u + 0.364, 1.064, 0.246, 0.082, 0.13, 0.066, gold);
            for (const s of [-1, 1]) {
                rect(u + s * 0.62, 1.012, 0.173, 0.11, 2.14, 0.09, oak);
            }
        }
        return { rect, brace, windowAt, entry };
    }
    function roof(x, base, z, w, d, rise, color, tile = true) {
        const e = w * 0.5,
            k = d * 0.5;
        const roofPoint = (s, t, end, bias = 0) => [x + s * e * t, base + rise * (1 - t) + bias, z + end * k];
        for (const s of [-1, 1]) {
            const sheet = (u, v, extra, tint) => {
                const a = roofPoint(s, u, -s, extra),
                    b = roofPoint(s, u, s, extra),
                    c = roofPoint(s, v, s, extra),
                    f = roofPoint(s, v, -s, extra);
                quad(a, b, c, f, tint);
            };
            sheet(0, 1, 0, color);
            if (tile) {
                const n = Math.ceil(Math.hypot(e, rise) / 0.29);
                for (let i = 0; i < n; i++) {
                    sheet(i / n, (i + 1) / n, 0.028, new T.Color(color).multiplyScalar(0.88 + rnd() * 0.23));
                    sheet((i + 0.875) / n, (i + 1) / n, 0.042, new T.Color(color).multiplyScalar(0.62));
                }
            }
            box(x + s * e, base - 0.05, z, 0.15, 0.195, d + 0.04, beam);
            for (const end of [-1, 1]) {
                face(x, base, z + end * k).brace(0, rise, s * e, 0, 0, 0.211, 0.138, oak);
            }
        }
        box(x, base + rise + 0.052, z, 0.182, 0.162, d + 0.24, 0x803928);
    }
    function house(x, z, w, d, two, tint, roofTint, rich) {
        const side = -Math.sign(x),
            front = z + d / 2;
        const y = ground(x, front) + 0.085;
        const bottom =
            Math.min(...[-1, 1].flatMap((s) => [-1, 1].map((t) => ground(x + (s * w) / 2, z + (t * d) / 2)))) - 0.45;
        const h = two ? 5.035 : 2.84,
            rise = w * (two ? 0.46 : 0.41);
        box(x, (bottom + y) / 2, z, w + 0.16, y - bottom, d + 0.16, rock);
        box(x, y + h / 2, z, w, h, d, tint);
        for (const end of [-1, 1]) {
            const q = z + (end * d) / 2;
            tri([x - (end * w) / 2, y + h, q], [x + (end * w) / 2, y + h, q], [x, y + h + rise, q], tint);
            const f = face(x, y, q);
            for (const s of [-1, 1]) {
                f.brace(0, h + rise - 0.055, (s * w) / 2, h - 0.085, 0, 0.146, 0.145, beam);
                f.rect(s * w * 0.29, h + rise * 0.191, 0, 0.127, rise * 0.39, 0.144, beam);
            }
            f.rect(0, h + rise * 0.5, 0, 0.145, rise, 0.15, beam);
            if (end === 1) {
                f.entry(0);
                for (const s of [-1, 1]) {
                    f.windowAt(s * w * 0.295, 1.286, rich, rnd() > 0.65, 0.67, 0.85);
                    if (two) {
                        f.windowAt(s * w * 0.22, 3.756, true, rnd() > 0.63);
                    }
                    if (two) {
                        f.brace(s * (w / 2 - 0.06), 4.66, s * (w / 2 - 0.71), 2.64, 0.055, 0.144, 0.111, beam);
                    }
                }
                f.windowAt(0, h + rise * 0.365, false, false, 0.52, 0.648);
                box(x, y - 0.102, front + 0.28, 1.81, 0.207, 0.68, stone);
                box(x, y - 0.26, front + 0.59, 2.08, 0.16, 0.674, rock);
            }
        }
        for (const s of [-1, 1]) {
            const xx = x + (s * w) / 2,
                b = face(xx, y, z, s);
            for (const k of [-1, 1]) {
                b.rect((k * d) / 2, h / 2, 0, 0.19, h, 0.188, beam);
                b.rect(k * d * 0.226, h / 2, 0.014, 0.139, h, 0.14, beam);
                b.windowAt(k * d * 0.342, 1.365, rich, rnd() > 0.72, 0.703, 0.833);
                if (two) {
                    b.windowAt(k * d * 0.342, 3.752, true, rnd() > 0.57);
                }
                if (two) {
                    b.brace(k * d * 0.204, 2.65, k * d * 0.074, 4.88, 0.055, 0.13, 0.116, beam);
                }
            }
            if (s === side) {
                b.entry(0);
                const steps = Math.max(
                    1,
                    Math.min(
                        Math.floor((Math.abs(xx) - 4.8) / 0.215),
                        Math.ceil((y - ground(xx + s * 0.58, z)) / 0.21),
                    ),
                );
                for (let i = 0; i < steps; i++) {
                    b.rect(0, -(i + 0.5) * 0.21, 0.24 + 0.215 * i, 1.76 + 0.087 * i, 0.21, 0.39, stone);
                }
            }
            if (two) {
                b.windowAt(0, 3.78, false, true, 0.817, 1.04);
            }
            for (let i = 0; i < Math.floor(d / 0.59); i++) {
                b.rect(-d / 2 + 0.35 + i * 0.59, h + 0.024, 0.22, 0.113, 0.16, 0.549, oak);
            }
            if (rich) {
                for (let j = 0; j < Math.min(6, Math.floor((y - bottom) / 0.315)); j++) {
                    for (let k = 0; k < 6; k++) {
                        b.rect(
                            -d * 0.417 + (k * d) / 6 - (j % 2) * 0.2,
                            -0.16 - j * 0.315,
                            0.082,
                            d / 6 - 0.02,
                            0.294,
                            0.046,
                            pick([rock, 0x9c8b7b, 0x817769]),
                        );
                    }
                }
            }
        }
        for (const level of two ? [0.12, 2.544, h - 0.04] : [0.12, h - 0.04]) {
            box(x, y + level, z, w + 0.252, 0.177, d + 0.231, beam);
        }
        roof(x, y + h, z, w + 1, d + 0.96, rise + 0.411, roofTint);
        const cx = x - side * w * 0.216,
            cz = z + d * 0.153,
            cy = y + h + rise - 0.04;
        box(cx, cy, cz, 0.535, 2.44, 0.59, stone);
        box(cx, cy + 1.106, cz, 0.73, 0.226, 0.731, 0x7c5040);
        box(cx, cy + 1.244, cz, 0.607, 0.071, 0.624, 0x423834);
        if (rich) {
            for (const s of [-1, 1]) {
                box(cx + 0.045 * s, cy + 0.27 * s, cz + 0.298, 0.29, 0.099, 0.028, rock);
                box(cx + 0.275 * side, cy + 0.27 * s + 0.174, cz + 0.101 * s, 0.026, 0.121, 0.293, rock);
            }
        }
    }

    const colors = [0xf0d6a1, 0xe6c798, 0xf4dcb1, 0xdab98f];
    const tiles = [0x9f4027, 0xbb5334, 0x99402b, 0xb55a34, 0x88412c];
    for (const [x, z, w, d, high] of plots) {
        house(x, z, w, d, high, pick(colors), pick(tiles), Math.abs(x) < 15);
    }

    function banner(x, z, high, color) {
        const y = ground(x, z);
        box(x, y + 0.111, z, 0.686, 0.83, 0.688, rock);
        box(x, y + 0.521, z, 0.756, 0.153, 0.754, stone);
        box(x, y + high / 2, z, 0.201, high, 0.212, oak);
        box(x, y + high - 0.31, z, 1.47, 0.105, 0.124, beam);
        cyl(x, y + high + 0.034, z, 0.149, 0.337, gold, 0.003, 6);
        const f = face(x, y + high - 0.4, z + 0.097);
        f.rect(0, -0.864, 0, 1.157, 1.792, 0.04, color);
        for (const k of [-1, 1]) {
            f.rect(k * 0.496, -0.858, 0.039, 0.043, 1.7, 0.026, gold);
            f.brace(k * 0.364, -0.884, 0, -0.378, 0.056, 0.083, 0.031, frost);
            f.brace(k * 0.364, -0.884, 0, -1.277, 0.056, 0.069, 0.031, frost);
        }
        f.rect(0, -0.838, 0.073, 0.09, 0.458, 0.027, gold);
        tri(
            [x - 0.578, y + high - 2.151, z + 0.1],
            [x, y + high - 2.61, z + 0.103],
            [x + 0.578, y + high - 2.151, z + 0.1],
            color,
        );
    }
    for (const s of [-1, 1]) {
        banner(s * 5.61, -60.57, 5.4, red);
        banner(s * 5.82, -25.42, 4.39, teal);
        const x = s * 6.97,
            z = -61.46,
            y = ground(x, z);
        box(x, y + 1.89, z, 1.85, 5.19, 1.85, rock);
        for (let i = 0; i < 6; i++) {
            box(x, y + i * 0.753, z, 1.937, 0.093, 1.939, stone);
        }
        box(x, y + 4.535, z, 2.155, 0.345, 2.155, beam);
        roof(x, y + 4.775, z, 2.5, 2.47, 1.44, tiles[0]);
    }

    function barrel(x, z) {
        const y = ground(x, z);
        cyl(x, y + 0.205, z, 0.282, 0.5, oak, 0.34);
        cyl(x, y + 0.646, z, 0.34, 0.404, honey, 0.29);
        for (const h of [0.105, 0.43, 0.758]) {
            cyl(x, y + h, z, h === 0.43 ? 0.353 : 0.318, 0.065, iron);
        }
    }
    function stall(x, z) {
        const y = ground(x, z);
        for (const s of [-1, 1]) {
            for (const r of [-1, 1]) {
                box(x + s * 1.443, y + 1.063, z + r * 0.701, 0.118, 2.972, 0.118, beam);
            }
        }
        box(x, y + 0.425, z, 3.168, 1.064, 1.35, oak);
        box(x, y + 0.975, z, 3.301, 0.153, 1.615, honey);
        for (let i = 0; i < 9; i++) {
            const a = x - 1.89 + i * 0.42,
                b = a + 0.425,
                tint = i % 2 ? frost : red;
            quad(
                [a, y + 2.903, z - 1.104],
                [a, y + 2.46, z + 1.073],
                [b, y + 2.46, z + 1.073],
                [b, y + 2.903, z - 1.104],
                tint,
            );
            box(a + 0.21, y + 2.336, z + 1.073, 0.42, 0.282, 0.04, tint);
        }
        for (let i = 0; i < 3; i++) {
            const a = x - 0.983 + 0.983 * i;
            box(a, y + 1.091, z, 0.891, 0.125, 1, beam);
            for (let k = 0; k < 8; k++) {
                cyl(
                    a + ((k % 4) - 1.5) * 0.191,
                    y + 1.224,
                    z + (Math.floor(k / 4) - 0.5) * 0.3,
                    0.102,
                    0.168,
                    [0xc14426, 0xe8a644, 0x82934c][i],
                    0.092,
                    6,
                );
            }
        }
    }
    stall(7.32, -5.72);
    stall(-7.21, -15.05);
    for (const [x, z] of [
        [5.46, -3.46],
        [6.28, -3.72],
        [-5.4, -6.81],
        [-6.14, -6.12],
        [-5.37, -12.31],
        [5.3, -19.92],
        [5.64, -32.19],
        [-5.26, -39.4],
    ]) {
        barrel(x, z);
    }
    const wx = 6.61,
        wz = -30.302,
        wy = ground(wx, wz);
    cyl(wx, wy + 0.21, wz, 1.154, 1.06, rock);
    cyl(wx, wy + 0.788, wz, 1.222, 0.247, stone);
    cyl(wx, wy + 0.916, wz, 0.848, 0.038, 0x284547);
    for (const s of [-1, 1]) {
        box(wx + s * 0.986, wy + 1.613, wz, 0.164, 1.914, 0.213, beam);
    }
    box(wx, wy + 2.571, wz, 2.41, 0.193, 0.315, oak);
    roof(wx, wy + 2.636, wz, 2.91, 2.37, 0.817, tiles[2]);
    cyl(wx, wy + 2.049, wz, 0.029, 1.19, honey);
    cyl(wx, wy + 1.44, wz, 0.186, 0.354, oak, 0.235);
    for (const [x, z, h] of [
        [-5.76, -4.31, 3.56],
        [5.57, -14.88, 3.35],
        [-5.57, -30, 3.264],
        [5.47, -41.69, 3.12],
    ]) {
        const y = ground(x, z),
            s = Math.sign(x),
            a = x - 0.602 * s;
        box(x, y + h / 2, z, 0.151, h + 0.36, 0.154, oak);
        box(x - 0.33 * s, y + h - 0.077, z, 1.073, 0.126, 0.16, beam);
        box(a, y + h - 0.345, z, 0.063, 0.51, 0.073, iron);
        box(a, y + h - 0.708, z, 0.372, 0.483, 0.365, warm);
        for (const t of [-1, 1]) {
            box(a, y + h - 0.713 + t * 0.247, z, 0.463, 0.095, 0.451, iron);
            box(a + t * 0.168, y + h - 0.71, z + 0.176, 0.041, 0.535, 0.045, iron);
        }
        cyl(a, y + h - 0.33, z, 0.365, 0.243, iron, 0.08, 4);
    }

    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(p, 3));
    geometry.setAttribute('color', new T.Float32BufferAttribute(c, 3));
    geometry.computeVertexNormals();
    const mesh = new T.Mesh(
        geometry,
        new T.MeshStandardMaterial({
            vertexColors: true,
            roughness: 0.92,
            flatShading: true,
            side: T.DoubleSide,
        }),
    );
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    return group;
}
