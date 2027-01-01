import * as T from 'three';

// All dimensions are metres about the centre of the hilltop. The gate faces +Z.
// Stone, stained glass and fire are batched separately, never one mesh per detail.
export function createCitadel() {
    const group = new T.Group();
    group.name = 'The crown of cinders';
    const { PI, sin, cos } = Math,
        tau = 2 * PI;
    const ash = 0x373549,
        basalt = 0x232537,
        stone = 0x48455a,
        edge = 0x70667a;
    const pitch = 0x14131f,
        slate = 0x242137,
        matGold = 0xa16d3f,
        brass = 0xda9751;
    const cloth = 0x871d2a,
        shadeCloth = 0x571524,
        wood = 0x36202a,
        iron = 0x24212c;
    const ember = 0xff381a,
        fire = 0xff8730,
        light = 0xffdc84;
    const parts = Array.from({ length: 3 }, () => ({
        positions: [],
        colors: [],
    }));
    const palette = new Map();
    let randomState = 2898;
    const rand = () => (randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0) / 4294967296;
    function tri(a, b, c, color, layer = 0, k = 1) {
        if (!palette.has(color)) {
            palette.set(color, new T.Color(color));
        }
        const { r, g, b: blue } = palette.get(color),
            part = parts[layer];
        part.positions.push(...a, ...b, ...c);
        for (let i = 0; i < 3; i++) {
            part.colors.push(k * r, k * g, k * blue);
        }
    }
    function quad(a, b, c, d, col, layer = 0, k = 1) {
        tri(a, b, c, col, layer, k);
        tri(a, c, d, col, layer, k);
    }
    // A facade coordinate system along a tangent, height and outward distance.
    function facade(x, z, a = 0) {
        const u = cos(a),
            v = sin(a);
        return (s, y, f = 0) => [x + s * u + f * v, y, z - s * v + f * u];
    }
    function box(x, y, z, w, h, d, col, angle = 0, top = col) {
        const q = facade(x, z, angle),
            b = w * 0.5,
            e = d * 0.5;
        const row = (t) => [q(-b, t, e), q(b, t, e), q(b, t, -e), q(-b, t, -e)];
        const low = row(y),
            high = row(y + h);
        for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4;
            quad(low[i], low[j], high[j], high[i], col, 0, i % 2 ? 0.83 : 1);
        }
        quad(...high, top);
        quad(...low.reverse(), col, 0, 0.45);
    }
    function taper(x, z, y, r, t, s, n, col, rotation = 0, layer = 0) {
        const ring = (alt, rad) =>
            Array.from({ length: n }, (_, i) => {
                const angle = ((i - 0.5) * tau) / n + rotation;
                return [x + sin(angle) * rad, alt, z + cos(angle) * rad];
            });
        const a = ring(y, r),
            b = ring(t, s);
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n,
                k = layer ? 1 : 0.85 + 0.25 * rand();
            if (r > 0) {
                tri(a[i], a[j], b[i], col, layer, k);
            }
            if (s > 0) {
                tri(a[j], b[j], b[i], col, layer, k);
                tri([x, t, z], b[i], b[j], col, layer);
            }
        }
    }
    function strip(q, x, y, u, v, width, depth, col, layer = 0) {
        const l = (width * 0.5) / Math.hypot(u - x, v - y),
            a = (v - y) * l,
            b = (x - u) * l;
        quad(
            q(x - a, y - b, depth),
            q(x + a, y + b, depth),
            q(u + a, v + b, depth),
            q(u - a, v - b, depth),
            col,
            layer,
        );
    }
    function lozenge(q, y, w, h, d, col, layer = 0) {
        quad(q(-w, y, d), q(0, y - h, d), q(w, y, d), q(0, y + h, d), col, layer);
    }
    function lancet(q, y, w, h, f, c, layer = 0) {
        const t = y + h,
            b = t - Math.min(w * 1.9, h * 0.32);
        quad(q(-w, y, f), q(w, y, f), q(w, b, f), q(-w, b, f), c, layer);
        tri(q(-w, b, f), q(w, b, f), q(0, t, f), c, layer);
    }
    function frieze(x, z, r, y, n, size) {
        for (let i = 0; i < n; i++) {
            const a = (i * tau) / n;
            box(x + r * sin(a), y, z + r * cos(a), size * 1.5, size * 1.5, size, stone, a, edge);
        }
    }
    // A steep double-pitch roof with a folded eave and an iron finial.
    function roof(x, z, y, r, h, n, ornate) {
        taper(x, z, y, r * 0.92, y + h * 0.04, r, n, edge);
        taper(x, z, y + 0.04 * h, r, y + 0.27 * h, r * 0.56, n, slate);
        taper(x, z, y + 0.27 * h, r * 0.56, y + 0.88 * h, r * 0.064, n, pitch);
        taper(x, z, y + 0.86 * h, r * 0.115, y + 0.886 * h, r * 0.12, n, matGold);
        taper(x, z, y + 0.886 * h, r * 0.07, y + h, 0, n, ornate ? brass : iron);
        if (ornate) {
            for (let i = 0; i < n; i++) {
                const a = ((i + 0.5) * tau) / n;
                const q = facade(x, z, a),
                    w = r * 0.043;
                quad(
                    q(-w, y + 0.04 * h, r),
                    q(w, y + 0.04 * h, r),
                    q(w * 0.6, y + 0.27 * h, r * 0.566),
                    q(-w * 0.6, y + 0.27 * h, r * 0.566),
                    matGold,
                );
                tri(
                    q(-w * 0.6, y + 0.27 * h, r * 0.566),
                    q(w * 0.6, y + 0.27 * h, r * 0.566),
                    q(0, y + 0.88 * h, r * 0.069),
                    matGold,
                );
            }
        }
    }
    function tower(x, z, y, r, h, major = false) {
        const n = 8,
            t = y + h * 0.68,
            ring = (a, b, c, d, col) => taper(x, z, y + h * a, r * b, y + h * c, r * d, n, col);
        ring(0, 1.12, 0.16, 0.92, basalt);
        ring(0.16, 0.92, 0.58, 0.81, ash);
        ring(0.145, 1.02, 0.16, 1, edge);
        ring(0.405, 0.93, 0.421, 0.91, stone);
        ring(0.55, 0.86, 0.59, 1.04, stone);
        ring(0.59, 1.04, 0.61, 1.04, edge);
        ring(0.61, 0.93, 0.68, 0.93, basalt);
        ring(0.665, 1, 0.68, 1, matGold);
        for (let i = 0; i < n; i++) {
            const a = (i * tau) / n,
                q = facade(x, z, a),
                f = r * 0.835;
            lancet(q, y + h * 0.432, r * 0.187, h * 0.106, f, pitch);
            lancet(
                q,
                y + h * 0.439,
                r * 0.088,
                h * 0.086,
                f + 0.031,
                i % 3 === 2 ? matGold : ember,
                i % 3 === 2 ? 0 : 1,
            );
            if (major) {
                for (let j = 0; j < 3; j++) {
                    const alt = y + (0.202 + 0.068 * j) * h;
                    lancet(q, alt, r * 0.093, h * 0.039, r * 0.87, pitch);
                    if ((i + j) % 3 === 0) {
                        lancet(q, alt, r * 0.045, h * 0.031, r * 0.87 + 0.05, fire, 1);
                    }
                }
                const tx = x + r * 0.932 * sin(a + PI / n),
                    tz = z + r * 0.932 * cos(a + PI / n);
                taper(tx, tz, y, r * 0.147, t, r * 0.079, 5, stone);
                taper(tx, tz, t, r * 0.118, t + h * 0.102, 0, 5, pitch);
            }
        }
        frieze(x, z, r * 0.925, t - 0.02 * h, 16, r * 0.146);
        roof(x, z, t, r * 0.96, 0.32 * h, n, major);
    }

    // A central stepped donjon. Projecting piers and smaller roofs break up the
    // upper silhouette even where only the top of the hill is visible.
    const cz = -8;
    const shaft = (y, r, t, s, col) => taper(0, cz, y, r, t, s, 8, col);
    shaft(-7, 45, 49, 39, basalt);
    shaft(49, 39, 98, 33, ash);
    shaft(98, 33, 118, 30, stone);
    shaft(118, 30, 204, 25, basalt);
    shaft(198, 26, 212, 32, stone);
    shaft(211, 32, 214, 32, matGold);
    shaft(214, 29, 231, 29, ash);
    shaft(229, 31, 233, 31, edge);
    for (const [height, radius] of [
        [45, 42],
        [80, 38],
        [99, 35],
        [115, 32],
        [195, 28],
    ]) {
        shaft(height, radius, height + 2, radius, stone);
        shaft(height + 2, radius, height + 2.7, radius, matGold);
    }
    roof(0, cz, 231, 30, 99, 8, true);
    for (let i = 0; i < 8; i++) {
        const a = (i * PI) / 4,
            q = facade(0, cz, a);
        const [x, , z] = q(0, 0, 30);
        taper(x, z, 32, 8, 106, 5.2, 6, basalt);
        taper(x, z, 106, 5.2, 147, 0, 6, edge);
        const [tx, , tz] = q(0, 0, 27);
        tower(tx, tz, 194, 5.8, i % 2 ? 72 : 60, false);
        lancet(q, 128, 7.6, 64, 27.92, pitch);
        lancet(q, 131, 5.5, 58, 28.02, 0xa31b16, 1);
        lancet(q, 136, 2.1, 50, 28.1, ember, 1);
        for (const s of [-1, 1]) {
            strip(q, 7.7 * s, 128, 7.7 * s, 178, 1.1, 28.12, matGold);
            strip(q, 7.7 * s, 178, 0, 193, 1.1, 28.12, brass);
        }
        const ca = a + PI / 8;
        const x1 = sin(ca) * 28,
            z1 = cz + cos(ca) * 28;
        taper(x1, z1, 90, 5.8, 221, 3, 6, stone);
        taper(x1, z1, 221, 3.9, 275, 0, 6, basalt);
        taper(x1, z1, 254, 1.85, 276, 0, 6, matGold);
        const off = facade(0, cz, ca);
        for (const side of [-1, 1]) {
            tri(off(0, 183, 30), off(side * 2, 212, 30), off(0, 245, 43), stone);
            tri(off(side * 2, 212, 30), off(0, 218, 27), off(0, 245, 43), matGold);
        }
    }
    // A burning heraldic seal sits over the central lancet.
    function crest(q, y, scale, d) {
        lozenge(q, y, 11 * scale, 22 * scale, d, matGold);
        lozenge(q, y, 9.5 * scale, 19.8 * scale, d + 0.03, pitch);
        lozenge(q, y, 6.9 * scale, 14 * scale, d + 0.06, ember, 1);
        lozenge(q, y, 3.4 * scale, 10 * scale, d + 0.09, 0x660d18, 1);
        lozenge(q, y, 0.93 * scale, 7.2 * scale, d + 0.12, light, 2);
        for (const s of [-1, 1]) {
            for (let j = 0; j < 3; j++) {
                const t = y + (3 - j * 4) * scale;
                tri(
                    q(8 * s * scale, t, d),
                    q(8 * s * scale, t - 4 * scale, d),
                    q((21 - j * 3) * s * scale, t + (12 - j) * scale, d),
                    j === 0 ? brass : matGold,
                );
            }
        }
    }
    crest(facade(0, cz), 163, 1, 33);
    for (const s of [-1, 1]) {
        tower(s * 48, -21, -4, 15.5, s < 0 ? 187 : 168, true);
        tower(s * 32, 18, 4, 13.5, s < 0 ? 129 : 146, true);
        tower(s * 73, 4, -3, 11.5, s < 0 ? 109 : 122, true);
        tower(s * 67, -39, -3, 7.3, s < 0 ? 142 : 128);
        tower(s * 18, 33, 10, 8.2, 95, true);
        tower(s * 54, 31, -3, 8.2, 87);
        box(s * 50, 0, 0, 28, 48, 48, basalt);
        for (let i = 0; i < 5; i++) {
            const x = s * (41 + 5 * i);
            box(x, 28, 24.4, 3, 20, 2, stone);
            const q = facade(x, 25.5);
            lancet(q, 34, 1, 9, 0, pitch);
            lancet(q, 35, 0.36, 7, 0.06, ember, 1);
        }
    }
    function curtain(x, z, len, angle, h) {
        const q = facade(x, z, angle);
        box(x, -7, z, len, h + 7, 6, ash, angle);
        box(x, h - 2, z, len, 2, 7, stone, angle, edge);
        box(x, h - 2.3, z, len, 0.45, 7.15, basalt, angle);
        box(x, 0, z, len, 2.8, 7, basalt, angle);
        const n = Math.round(len / 3.4);
        for (let j = 0; j < n; j++) {
            const at = -len * 0.5 + ((j + 0.5) * len) / n;
            const [cx, , cz] = q(at, 0, 2.2);
            box(cx, h, cz, 2.1, 1.94, 1.7, stone, angle, edge);
            box(cx, h + 1.87, cz, 2.28, 0.25, 1.86, edge, angle);
            if (j % 3 === 1) {
                const [u, , v] = q(at, 0, 3);
                box(u, -3, v, 2.1, h + 1, 2, basalt, angle);
                box(u, h - 5, v, 2.7, 0.5, 2.6, edge, angle);
            } else {
                const [u, , v] = q(at, 0, 3.05);
                lancet(facade(u, v, angle), h - 8, 0.23, 2, 0, pitch);
            }
        }
    }
    for (const s of [-1, 1]) {
        curtain(s * 47, 45, 69, s * 0.16, 21);
        curtain(s * 82, -6, 94, (s * PI) / 2, 19);
        tower(s * 82, 39, -5, 10.3, s < 0 ? 78 : 73, true);
        tower(s * 79, -50, -5, 10, 92, true);
        tower(s * 48, 45, -3, 7, 55);
        tower(s * 20, 48, -5, 13.5, 89, true);
    }
    curtain(0, -54, 156, PI, 23);

    // Human-scale gatehouse. Recessed leaves, converging archivolts, hinge
    // straps, lock bosses, individual stone courses and two hanging standards.
    box(0, -5, 45, 27, 37, 21, basalt);
    box(0, 29, 45, 28.4, 2.5, 23, stone);
    box(0, 31.5, 45, 28.9, 0.5, 23.5, edge);
    const front = facade(0, 0);
    for (let i = -4; i <= 4; i++) {
        box(3 * i, 32, 55, 1.68, 2, 2, stone, 0, edge);
    }
    for (let row = 0; row < 25; row++) {
        const w = 2.9,
            h = 1.17;
        for (let j = -4; j <= 4; j++) {
            const x = (j + 0.5 * (row % 2)) * w;
            if (Math.abs(x) > 12) {
                continue;
            }
            box(
                x,
                row * h,
                55.54,
                w - 0.055,
                h - 0.043,
                0.33 + rand() * 0.12,
                [ash, stone, 0x38394e, 0x474051][Math.floor(rand() * 4)],
            );
        }
    }
    function arch(base, w, top, spring, z, col, depth) {
        for (const s of [-1, 1]) {
            box(s * (w + 0.5 * base), -2, z, base, spring + 2, depth, col);
            for (let j = 0; j < 10; j++) {
                const curve = (t, r, d) => front(s * (w + r) * (1 - t * t), spring + (top + r - spring) * t, d);
                const a = (j + 0.01) / 10,
                    b = (j + 0.99) / 10,
                    d = z + depth / 2;
                const i = curve(a, 0, d),
                    k = curve(b, 0, d),
                    o = curve(a, base, d),
                    p = curve(b, base, d);
                quad(i, k, p, o, col, 0, 0.83 + 0.28 * rand());
                quad(i, k, curve(b, 0, d - depth), curve(a, 0, d - depth), col, 0, 0.52);
                quad(o, p, curve(b, base, d - depth), curve(a, base, d - depth), col, 0, 0.77);
            }
        }
    }
    for (const s of [-1, 1]) {
        box(s * 9.9, -2, 58, 6, 28, 5, basalt);
        box(s * 7.7, -2, 60, 1.24, 24, 5.2, ash);
        box(s * 7.7, 21.8, 60, 1.5, 0.67, 5.6, matGold);
        taper(s * 7.7, 60, 22.47, 1.02, 29, 0, 4, slate, PI / 4);
        for (const y of [0, 1.1, 5, 9, 12, 17]) {
            box(s * 7.7, y, 60, 1.55, 0.34, 5.55, edge);
        }
    }
    // A single pointed profile shared by the inset door and surrounding masonry.
    const profile = (x) => 8 + 8 * Math.sqrt(Math.max(0, 1 - Math.abs(x) / 5.2));
    for (let j = -12; j < 12; j++) {
        const a = (j * 5.2) / 12 + 0.014,
            b = ((j + 1) * 5.2) / 12 - 0.014;
        quad(
            front(a, -1, 56),
            front(b, -1, 56),
            front(b, profile(b), 56),
            front(a, profile(a), 56),
            j % 2 ? wood : 0x41242a,
        );
    }
    arch(0.42, 5.18, 16, 8, 57, iron, 2.3);
    arch(0.33, 5.6, 16.42, 8, 58.1, matGold, 2.7);
    arch(0.72, 5.93, 16.75, 8, 58.9, stone, 3.4);
    arch(0.2, 6.65, 17.47, 8, 59.4, brass, 3.65);
    arch(0.53, 6.85, 17.67, 8, 59.8, ash, 3.9);
    for (const s of [-1, 1]) {
        box(s * 0.11, -1, 56.07, 0.17, 16.3, 0.15, iron);
        for (const y of [0.56, 3.5, 7.26, 10.16, 12.31]) {
            const w = y > 12 ? 3.5 : y > 10 ? 4.7 : 5;
            box(s * (w * 0.5 + 0.16), y, 56.085, w, 0.36, 0.13, iron);
            box(s * (w * 0.5 + 0.16), y + 0.31, 56.17, w, 0.035, 0.067, matGold);
            for (let j = 0.43; j < w; j += 0.66) {
                lozenge(facade(s * j, 56.17), y + 0.17, 0.071, 0.08, 0.02, brass);
            }
        }
        for (let i = 1; i < 6; i++) {
            const x = s * (0.6 + i * 0.72);
            box(x, 0, 56.075, 0.085, profile(x) - 0.18, 0.13, iron);
        }
        const door = facade(s * 0.84, 56.23);
        lozenge(door, 2.02, 0.38, 0.63, 0.01, matGold);
        lozenge(door, 2.02, 0.28, 0.47, 0.025, basalt);
        for (let j = 0; j < 10; j++) {
            const a = (tau * j) / 10,
                b = (tau * (j + 1)) / 10;
            strip(door, 0.18 * sin(a), 1.89 + 0.22 * cos(a), 0.18 * sin(b), 1.89 + 0.22 * cos(b), 0.046, 0.075, brass);
        }
        const banner = facade(s * 10.25, 60.7);
        box(s * 10.25, 20.9, 60.7, 4.3, 0.23, 0.28, brass);
        for (const t of [-1, 1]) {
            quad(
                banner(0, 21),
                banner(t * 1.72, 21),
                banner(t * 1.63, 9.1),
                banner(0, 7.55, 0.24),
                t === s ? cloth : shadeCloth,
            );
            strip(banner, t * 1.47, 20.9, t * 1.39, 9.35, 0.096, 0.31, brass);
            strip(banner, t * 1.39, 9.35, 0, 8.02, 0.096, 0.31, brass);
        }
        crest(banner, 14, 0.073, 0.32);
        // Tiers of cut stone and bronze fire bowls.
        const x = s * 8.18,
            z = 63.5;
        for (const [y, r, h, c] of [
            [-0.6, 1.13, 0.98, basalt],
            [0.38, 0.98, 0.22, edge],
            [0.6, 0.74, 1.72, stone],
            [2.32, 0.94, 0.19, matGold],
            [2.51, 0.79, 0.26, iron],
        ]) {
            taper(x, z, y, r, y + h, r, 8, c);
        }
        taper(x, z, 2.77, 0.68, 3.47, 1.26, 8, iron);
        taper(x, z, 3.4, 1.26, 3.56, 1.27, 8, brass);
        for (let j = 0; j < 13; j++) {
            const a = j * 2.39996,
                r = 0.73 * Math.sqrt(j / 13);
            taper(
                x + r * cos(a),
                z + r * sin(a),
                3.47,
                0.39,
                4.4 + rand() * 1.44 - r,
                0,
                5,
                j % 3 === 0 ? light : fire,
                2 * a,
                2,
            );
        }
    }
    box(0, 0, 56.13, 0.041, 15.76, 0.04, ember);
    crest(front, 8.1, 0.197, 56.38);
    crest(front, 24.1, 0.315, 60.91);
    for (let j = -4; j <= 4; j++) {
        const x = j * 1.31;
        box(x, 19.52, 56, 0.69, 9.3, 0.94, basalt);
        lancet(facade(x, 56.51), 19.91, 0.209, 8.2, 0.04, j % 3 === 0 ? ember : matGold, 1);
    }
    const meshes = parts.map(({ positions, colors }, i) => {
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
        g.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
        g.computeVertexNormals();
        g.computeBoundingSphere();
        const opts = { vertexColors: true, side: T.DoubleSide };
        const m = i === 0 ? new T.MeshLambertMaterial(opts) : new T.MeshBasicMaterial({ ...opts, fog: false });
        const mesh = new T.Mesh(g, m);
        group.add(mesh);
        return mesh;
    });
    return {
        group,
        update(time) {
            const t = time || 0;
            meshes[1].material.color.setRGB(1, 0.81 + 0.18 * sin(t * 1.8), 0.74 + 0.19 * sin(t * 1.8));
            const flame = 0.84 + 0.095 * sin(17 * t) + 0.055 * sin(31 * t);
            meshes[2].material.color.setRGB(1, flame, 0.65 * flame);
        },
    };
}
