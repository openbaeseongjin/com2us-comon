import * as T from 'three';

const tau = Math.PI * 2;
const { sin, cos } = Math;
const V = (x, y, z) => new T.Vector3(x, y, z);
const offset = (p, a, r, dy) => V(p.x + r * cos(a), p.y + dy, p.z + r * sin(a));

// Unit-height meshes share a silhouette at all three distances. The custom
// vegetation shader reads display-space RGB, including baked occlusion.
export function treeGeometry(kind, variant, lod) {
    const positions = [],
        colors = [];
    const fir = kind === 'fir';
    let state = 18731 + variant * 47339 + (fir ? 0 : 5781);
    function rand() {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        return state / 4294967296;
    }
    const bark = fir
        ? [102, 77, 56]
        : [
              [123, 106, 82],
              [159, 148, 120],
              [116, 95, 73],
          ][variant];
    const needles = [
        [60, 104, 77],
        [59, 97, 86],
        [75, 114, 76],
    ][variant];
    const leaves = [
        [113, 150, 68],
        [153, 168, 68],
        [89, 139, 75],
    ][variant];
    function face(a, b, c, rgb, v = 1, bottom = v, top = v) {
        const value = (0.94 + rand() * 0.12) / 255;
        for (const [p, k] of [
            [a, v],
            [b, bottom],
            [c, top],
        ]) {
            positions.push(p.x, p.y, p.z);
            colors.push(rgb[0] * k * value, rgb[1] * k * value, rgb[2] * k * value);
        }
    }
    function wood(a, b, r, s, n) {
        const axis = b.clone().sub(a).normalize();
        const right = V(0, 0, 1).cross(axis).normalize();
        const up = axis.clone().cross(right);
        const ring = (origin, r) =>
            Array.from({ length: n }, (_, i) => {
                const angle = (i * tau) / n;
                return origin
                    .clone()
                    .addScaledVector(right, cos(angle) * r)
                    .addScaledVector(up, sin(angle) * r);
            });
        const lo = ring(a, r),
            hi = ring(b, s);
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            face(lo[i], lo[j], hi[i], bark, 0.74, 0.74, 0.96);
            if (s) {
                face(hi[i], lo[j], hi[j], bark, 0.96, 0.74, 0.96);
            }
        }
    }
    // A tilted, scalloped crown, with lower tips shaded by the upper sprays.
    function crown(p, w, h, n, shade, angle, stretch = 1, detail = false) {
        const rgb = fir ? needles : leaves;
        const base = offset(p, angle, 0, -h * (fir ? 0.3 : 0.83));
        const apex = offset(p, angle + 1, w * 0.09, h);
        const lower = [],
            upper = [];
        for (let i = 0; i < n; i++) {
            const a = (i * tau) / n;
            const b = angle + Math.atan2(sin(a), cos(a) * stretch);
            const r = w * Math.hypot(sin(a), cos(a) * stretch) * (0.82 + 0.26 * rand());
            lower.push(offset(p, b, r, h * ((rand() - 0.5) * 0.32 - (fir ? 0.14 : 0.07))));
            upper.push(offset(p, b + 0.26, r * (fir ? 0.59 : 0.81), h * (0.36 + rand() * 0.32)));
        }
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n,
                l = lower[i],
                r = lower[j],
                u = upper[i],
                v = upper[j];
            face(base, l, r, rgb, 0.53 * shade, 0.77 * shade, 0.77 * shade);
            if (detail) {
                face(l, u, r, rgb, 0.77 * shade, shade, 0.77 * shade);
                face(u, v, r, rgb, shade, shade, 0.77 * shade);
                face(u, apex, v, rgb, shade, 1.23 * shade, shade);
            } else {
                face(l, apex, r, rgb, 0.8 * shade, 1.23 * shade, 0.8 * shade);
            }
        }
    }
    const lean = [0.028, -0.049, 0.014][variant];
    const trunk = (y) => V(lean * y * y, y, 0.017 * sin(y * 4 + variant));
    const root = V(0, -0.08, 0);
    if (fir) {
        const spread = [0.208, 0.179, 0.217][variant];
        const start = [0.23, 0.29, 0.18][variant];
        if (lod === 0) {
            wood(root, trunk(0.085), 0.035, 0.016, 7);
            wood(trunk(0.085), trunk(0.41), 0.016, 0.011, 7);
            wood(trunk(0.41), trunk(0.88), 0.011, 0.004, 6);
        } else {
            wood(root, trunk(0.57), 0.019, 0, lod === 1 ? 5 : 3);
        }
        // Each whorl has a tight central skirt and longer drooping outer fans.
        const levels = [8, 6, 3][lod];
        for (let l = 0; l < levels; l++) {
            const t = l / (levels - 1),
                last = l === levels - 1;
            const y = start + (0.858 - start) * t,
                w = spread * (1 - 0.76 * t ** 1.45);
            const a = variant + l * 2.4;
            const h = last ? 1 - y : Math.min(1 - y, [0.225, 0.26, 0.41][lod] * (1 - 0.23 * t));
            const base = trunk(y);
            const shade = 0.77 + 0.35 * t;
            crown(
                base,
                w * (lod === 0 ? 0.79 : 1),
                h,
                lod === 0 ? 9 : lod === 1 ? 8 : l === 0 ? 4 : 3,
                shade,
                a,
                1,
                lod === 0,
            );
            if (lod !== 0 || last) {
                continue;
            }
            const count = 6 - (l > 4 ? 1 : 0);
            for (let j = 0; j < count; j++) {
                const angle = a + (j * tau) / count + rand() * 0.24;
                const tip = offset(base, angle, w * (0.64 + rand() * 0.18), -h * (0.04 + rand() * 0.22));
                if (l < 4) {
                    wood(trunk(y + 0.073), tip, 0.0048, 0, 3);
                }
                crown(tip, w * 0.236, h * (0.34 + 0.21 * rand()), 5, shade * (0.95 + 0.2 * rand()), angle, 1.65);
            }
        }
    } else {
        const width = [0.328, 0.276, 0.356][variant];
        const low = [0.46, 0.52, 0.401][variant];
        if (lod === 2) {
            wood(root, trunk(0.62), 0.025, 0, 3);
            crown(trunk(0.643), width, 0.357, 5, 1, variant, 1, true);
        } else {
            const fork = trunk(0.265);
            if (lod === 0) {
                wood(root, trunk(0.065), 0.043, 0.022, 7);
                wood(trunk(0.065), fork, 0.022, 0.017, 7);
                wood(fork, trunk(0.55), 0.017, 0.012, 6);
                wood(trunk(0.55), trunk(0.85), 0.012, 0.005, 6);
            } else {
                wood(root, trunk(0.68), 0.023, 0.008, 4);
            }
            const count = lod === 0 ? 10 : 7;
            for (let j = 0; j < count; j++) {
                const t = j / (count - 1),
                    a = variant * 0.9 + j * 2.39996;
                const y = low + t * (0.787 - low) + 0.034 * sin(j + variant);
                const spread = width * (0.59 + 0.083 * sin(j * 4 + variant) - 0.21 * t * t);
                const top = offset(trunk(y), a, spread, 0);
                const branch = trunk(0.215 + t * 0.365);
                const elbow = offset(branch, a, spread * 0.62, (y - branch.y) * 0.48);
                const w = width * (lod === 0 ? 0.44 : 0.55),
                    h = (0.15 + 0.026 * cos(j * 3)) * (lod === 0 ? 1 : 1.18);
                if (lod === 0) {
                    wood(branch, elbow, 0.011, 0.007, 4);
                    wood(elbow, top, 0.007, 0.0035, 3);
                    for (const side of [-1, 1]) {
                        const b = a + side * (1.18 + rand() * 0.77);
                        const twig = offset(top, b, w * 0.87, h * (rand() * 0.61 - 0.32));
                        wood(elbow, twig, 0.005, 0, 3);
                        crown(twig, w * 0.65, h * 0.69, 5, 0.81 + 0.22 * t + rand() * 0.1, b);
                    }
                } else if (j < 4) {
                    wood(fork, top, 0.013, 0, 3);
                }
                crown(top, w, h, lod === 0 ? 7 : 5, 0.82 + 0.25 * t, a, 1, lod === 0);
            }
            crown(trunk(0.813), width * 0.56, 0.187, lod === 0 ? 8 : 6, 1.06, variant, 1, lod === 0);
        }
    }
    const mesh = new T.BufferGeometry();
    mesh.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    mesh.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
    // Preserve the same crown envelope during mesh swaps.
    const radius = (fir ? [0.211, 0.184, 0.227] : [0.349, 0.29, 0.383])[variant];
    let maxRadius = 0,
        height = 0;
    for (let i = 0; i < positions.length; i += 3) {
        maxRadius = Math.max(maxRadius, Math.hypot(positions[i], positions[i + 2]));
        height = Math.max(height, positions[i + 1]);
    }
    mesh.scale(radius / maxRadius, 1 / height, radius / maxRadius);
    mesh.computeVertexNormals();
    mesh.computeBoundingSphere();
    return mesh;
}
