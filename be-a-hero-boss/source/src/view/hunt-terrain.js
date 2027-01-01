import * as T from 'three';
import { createRandom, place } from './space.js';
import { GATES, FIELD_WIDTH as width, FIELD_HEIGHT as depth, fieldLayout, hasLine } from '../sim/world-map.js';

// Horizontal positions match the simulation. Mesh dimensions are in metres.
const tau = Math.PI * 2;
const { sin, cos } = Math;
const palette = {
    moss: [0x284338, 0x435c3a, 0x577342, 0x758b4e, 0x93a453],
    slate: [0x3b3a42, 0x413d43, 0x615454, 0x524645, 0x725e50],
    grey: [0x3b4845, 0x535c50, 0x707865, 0x616959, 0x817d67],
};
const stone = 0x6b6860,
    iron = 0x383b40,
    brass = 0xb58a44,
    coal = 0x382d32;
function batches() {
    const group = new T.Group();
    const material = new T.MeshStandardMaterial({ roughness: 1, flatShading: true });
    // Near-camera scenery dissolves before it can hide the hero. The shadow pass
    // keeps the full silhouettes, including when the camera crosses a gate.
    const glow = new T.MeshBasicMaterial();
    for (const surface of [material, glow]) {
        surface.onBeforeCompile = (shader) => {
            // This camera keeps its near plane a fixed distance from its focus.
            // Express the fade relative to that plane so zoom cannot expose a wall.
            shader.vertexShader =
                'varying vec3 vHuntView;\n' +
                shader.vertexShader.replace(
                    '#include <project_vertex>',
                    `
    #include <project_vertex>
    float nearPlane=projectionMatrix[3][2]/(projectionMatrix[2][2]-1.0);
    vHuntView=vec3(mvPosition.xy,instanceMatrix[3].y<0.25 ? 8.0 : -mvPosition.z-nearPlane);
   `,
                );
            shader.fragmentShader =
                'varying vec3 vHuntView;\n' +
                shader.fragmentShader.replace(
                    '#include <clipping_planes_fragment>',
                    `
    #include <clipping_planes_fragment>
    float corridor = 1.0 - smoothstep(0.5, 2.25, abs(vHuntView.x));
    float nearFade = 1.0 - smoothstep(1.80, 2.95, vHuntView.z);
    if (corridor * nearFade > fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(.06711,.00583))))) discard;
   `,
                );
        };
    }
    const geo = {
        block: new T.BoxGeometry(),
        column: new T.CylinderGeometry(0.39, 0.5, 1, 7),
        leaf: new T.ConeGeometry(0.5, 1, 7),
        rock: new T.IcosahedronGeometry(0.5),
        shard: new T.OctahedronGeometry(0.5),
    };
    const sets = new Map(),
        matrix = new T.Matrix4(),
        q = new T.Quaternion(),
        size = new T.Vector3(),
        angles = new T.Euler();
    function put(shape, color, x, y, h, w, t, d, yaw = 0, lean = 0, lit = false, roll = 0) {
        // Keep contiguous patches in separate batches so the camera and the
        // shadow pass both skip unseen stands of trees and ruins.
        const patch = (x < width / 2 ? 0 : 1) + (y < depth / 2 ? 0 : 2);
        const key = shape + (lit ? 'Light' : patch);
        if (!sets.has(key)) {
            sets.set(key, { shape, lit, members: [] });
        }
        q.setFromEuler(angles.set(lean, yaw, roll, 'YXZ'));
        matrix.compose(place(x, y, h), q, size.set(w, t, d));
        sets.get(key).members.push({ m: matrix.clone(), color: new T.Color(color) });
    }
    function build() {
        for (const { shape, lit, members } of sets.values()) {
            const mesh = new T.InstancedMesh(geo[shape], lit ? glow : material, members.length);
            members.forEach(({ m, color }, i) => {
                mesh.setMatrixAt(i, m);
                mesh.setColorAt(i, color);
            });
            mesh.castShadow = !lit && shape !== 'shard';
            mesh.receiveShadow = !lit;
            mesh.computeBoundingSphere();
            group.add(mesh);
        }
        sets.clear();
    }
    return { group, put, build };
}

// A trail joins nearby clearings only if it fits between the actual colliders.
// Both the ground tint and the loose paving use this distance field.
function trails(spawns, seed) {
    const segments = [];
    for (const a of [...GATES, ...spawns]) {
        const candidates = spawns
            .filter((b) => b !== a)
            .map((b) => ({ b, dx: b.x - a.x, dy: b.y - a.y }))
            .sort((u, v) => u.dx ** 2 + u.dy ** 2 - v.dx ** 2 - v.dy ** 2);
        let remaining = GATES.includes(a) ? 1 : 2;
        for (const { b, dx, dy } of candidates) {
            const lengthSquared = dx * dx + dy * dy;
            if (lengthSquared > 1200 ** 2) {
                break;
            }
            if (!hasLine(a, b, seed, 55)) {
                continue;
            }
            if (!segments.some((s) => s.a === b && s.b === a)) {
                segments.push({ a, b, dx, dy, lengthSquared });
            }
            if (--remaining === 0) {
                break;
            }
        }
    }
    return (x, y) => {
        let best = 130 ** 2;
        for (const { a, dx, dy, lengthSquared } of segments) {
            const u = x - a.x,
                v = y - a.y;
            const t = Math.max(0, Math.min(1, (u * dx + v * dy) / lengthSquared));
            best = Math.min(best, (u - dx * t) ** 2 + (v - dy * t) ** 2);
        }
        return Math.sqrt(best);
    };
}

function soil(roads, random) {
    const surface = new T.PlaneGeometry(width / 40 + 14, depth / 40 + 15, 164, 124).rotateX(-Math.PI / 2);
    const pos = surface.attributes.position;
    const colors = new T.BufferAttribute(new Float32Array(pos.count * 3), 3);
    const green = new T.Color(0x516042),
        ash = new T.Color(0x584643),
        ochre = new T.Color(0x967b55),
        rust = new T.Color(0x966c50);
    const origin = place(width / 2, depth / 2);
    const tint = new T.Color();
    for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i) + random(-0.19, 0.19),
            z = pos.getZ(i) + random(-0.19, 0.19);
        const u = x * 40 + width / 2,
            v = z * 40 + depth / 2;
        const mix = T.MathUtils.smoothstep(x + 2.3 * sin(z * 0.38) + sin(z * 0.85), -5, 5);
        const mottling =
            0.95 +
            0.12 * sin(x * 0.37 + z * 0.18) +
            sin(0.81 * x + sin(z)) * 0.065 +
            sin(z * 1.26 + x * 0.27) * 0.055 +
            random(-0.14, 0.11);
        const road = T.MathUtils.smoothstep(roads(u, v) + random(-7, 8), 30, 110);
        tint.copy(ochre)
            .lerp(rust, mix)
            .lerp(green, road * (1 - mix))
            .lerp(ash, road * mix)
            .multiplyScalar(mottling);
        colors.setXYZ(i, tint.r, tint.g, tint.b);
        pos.setXYZ(i, x, -0.018, z);
    }
    surface.setAttribute('color', colors);
    const ground = new T.Mesh(surface, new T.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
    ground.position.copy(origin);
    ground.receiveShadow = true;
    return ground;
}

export function createHuntTerrain(seed) {
    const { walls, spawns } = fieldLayout(seed);
    const { range: r } = createRandom(seed);
    const pick = (colors) => colors[Math.floor(r(0, colors.length))];
    const { put, group, build } = batches();
    const cx = width / 2;
    const roads = trails(spawns, seed);
    group.add(soil(roads, r));
    group.name = 'Hunting grounds';
    function rock(x, y, size, forest, base = 0) {
        const height = size * r(0.6, 1.18);
        put(
            'rock',
            pick(forest ? palette.grey : palette.slate),
            x,
            y,
            base + height * 0.23,
            size,
            height,
            size * r(0.8, 1.3),
            r(0, tau),
            r(-0.27, 0.27),
        );
        if (forest && size > 0.75) {
            put(
                'rock',
                pick(palette.moss),
                x - 3,
                y + 3,
                base + 0.53 * height,
                size * 0.77,
                height * 0.35,
                size * 0.9,
                r(0, tau),
            );
        }
    }
    function fir(x, y, h, amber = r(0, 1) < 0.14) {
        put('column', 0x503b2d, x, y, h * 0.34, h * 0.105, h * 0.71, h * 0.115, r(0, tau));
        const pine = [0x153930, 0x215041, 0x306348, 0x467357];
        const autumn = [0x5f3b27, 0x93512a, 0xba7638, 0xde9933];
        const leaves = amber ? autumn : pine;
        for (let k = 0; k < 4; k++) {
            const span = h * (0.56 - 0.082 * k);
            put(
                'leaf',
                leaves[k],
                x,
                y,
                h * (0.46 + 0.142 * k),
                span,
                h * (0.44 - 0.031 * k),
                span,
                r(0, tau),
                r(-0.08, 0.08),
            );
        }
    }
    function pillar(x, y, h, w) {
        const layers = Math.ceil(h / 0.72);
        for (let j = 0; j < layers; j++) {
            const side = w * (j === 0 ? 1.23 : j === layers - 1 ? 1.16 : 1);
            put(
                'block',
                pick(palette.slate),
                x,
                y,
                (h * (j + 0.5)) / layers,
                side,
                (h / layers) * 0.98,
                side,
                r(-0.044, 0.044),
            );
        }
        put('block', stone, x, y, h + 0.06, w * 1.28, 0.15, w * 1.28);
    }
    function brazier(x, y, h) {
        put('column', iron, x, y, h + 0.15, 0.54, 0.32, 0.54);
        put('column', brass, x, y, h + 0.3, 0.6, 0.065, 0.6);
        put('shard', 0xff6c24, x, y, h + 0.59, 0.37, 0.83, 0.35, 0.2, 0.16, true);
        put('shard', 0xffdd75, x + 3, y - 2, h + 0.56, 0.32, 0.54, 0.35, 0.3, -0.12, true);
    }
    // Returns, milestones and gates share the same cut-stone silhouette.
    function arch(x, y, half, forest) {
        const high = 4.55;
        const base = forest ? 0x425449 : coal;
        const piece = (offset, h, w, t, d, color, angle = 0, lit = false) => {
            put('block', color, x + offset, y, h, w, t, d, 0, 0, lit, angle);
        };
        for (const sign of [-1, 1]) {
            const end = sign * half;
            const px = x + end,
                py = y;
            pillar(px, py, high, 0.86);
            for (const k of [0.3, 1.12, 3.45, 4.2]) {
                piece(end, k, 1.1, 0.16, 1.1, iron);
            }
            piece(end, 3.51, 1.12, 0.045, 1.12, brass);
            piece(end, 2.27, 0.31, 1.94, 0.91, forest ? 0x155a51 : 0x822922);
            piece(end, 2.49, 0.18, 0.18, 0.93, 0xffd476, Math.PI / 4, true);
            brazier(px, py, high + 0.14);
            for (let j = 0; j < 6; j++) {
                const f = (j + 0.5) / 6;
                const theta = (f * Math.PI) / 2;
                piece(
                    end * cos(theta),
                    3.5 + (sin(theta) * half) / 40,
                    0.57,
                    (half / 40) * 0.275,
                    0.84,
                    j % 2 ? base : stone,
                    sign * theta,
                );
            }
        }
        const peak = 3.5 + half / 40;
        piece(0, peak, 0.65, 0.65, 1, iron, Math.PI / 4);
        piece(0, peak, 0.37, 0.37, 1.025, brass, Math.PI / 4);
        piece(0, peak, 0.2, 0.2, 1.04, 0xffdf99, Math.PI / 4, true);
    }
    for (const g of GATES) {
        arch(g.x, g.y + 121, 108, g.x < cx);
        for (let i = 0; i < 3; i++) {
            put('block', i === 1 ? brass : stone, g.x, g.y - 20 * i, 0.012, 4.45, 0.045, 0.47);
        }
    }
    // Perimeter and distant skyline live beyond the walkable rectangle.
    for (let n = 0; n < 4; n++) {
        const wide = n % 2 === 0,
            max = wide ? width : depth;
        for (let i = -55; i <= max + 50; i += 65) {
            const x = wide ? i : n === 1 ? width + 45 : -45,
                y = wide ? (n === 0 ? -46 : depth + 46) : i;
            const forest = x < cx;
            if (n === 2 && GATES.some((g) => Math.abs(g.x - x) < 128)) {
                continue;
            }
            rock(x, y, r(1.95, 3.5), forest);
            if (forest) {
                fir(x + r(-31, 31), y + r(-25, 25), r(4, 9));
                fir(x + r(-90, 90) + (wide ? 0 : -140), y + r(-90, 90) + (wide ? (n === 0 ? -140 : 140) : 0), r(7, 14));
            } else {
                const h = r(2.8, 5.1);
                put('block', pick(palette.slate), x, y, h * 0.39, 2.02, h, 2.02);
                if (r(0, 1) < 0.38) {
                    pillar(x, y, h + 0.8, 1.1);
                }
            }
            if (r(0, 1) < 0.48) {
                put(
                    'rock',
                    forest ? 0x283c3b : 0x413442,
                    x + (wide ? 0 : n === 1 ? 390 : -390),
                    y + (wide ? (n === 0 ? -410 : 410) : 0),
                    1.4,
                    r(7, 14),
                    r(11, 25),
                    r(8, 16),
                    r(0, tau),
                    r(-0.2, 0.2),
                );
            }
        }
    }
    // Exterior landmarks rise above the tree line, marking the two northward routes.
    for (const g of GATES) {
        const forest = g.x < cx;
        for (const sign of [-1, 1]) {
            const x = g.x + sign * 134;
            pillar(x, -95, forest ? 7 : 9, 2.65);
            put('leaf', forest ? 0x224f46 : 0x302432, x, -95, forest ? 9.4 : 11.6, 4.65, 5.5, 4.65);
            put('block', forest ? 0x12766c : 0x912525, x, -36, 4.45, 1.42, 5.52, 0.19);
            put('block', brass, x, -31, 5.1, 0.76, 0.76, 0.11, 0, 0, false, Math.PI / 4);
        }
        arch(g.x, -18, 105, forest);
        // Trace each district's return path with pairs of weathered roadside lamps.
        for (const y of [g.y - 210, g.y - 330]) {
            for (const sign of [-1, 1]) {
                const x = g.x + sign * 116;
                put('column', iron, x, y, 0.32, 0.23, 0.65, 0.23);
                put('column', brass, x, y, 0.65, 0.31, 0.08, 0.31);
                put('shard', forest ? 0x85e8d0 : 0xff9642, x, y, 0.82, 0.19, 0.32, 0.19, 0, 0, true);
            }
        }
    }
    for (const wall of walls) {
        const { x, y, w, h, kind } = wall;
        const midX = x + w / 2,
            midY = y + h / 2;
        if (kind === 'ridge') {
            const count = Math.ceil(h / 62);
            for (let j = 0; j < count; j++) {
                const yy = y + (h * (j + 0.5)) / count;
                const high = r(2.3, 5.1);
                put('block', pick(palette.slate), midX, yy, high / 2, w / 40, high, h / count / 40 + 0.05);
                put('rock', pick(palette.grey), midX, yy, high, w / 34, 1.55, h / count / 25, r(0, 0.5));
                for (let n = 0; n < 4; n++) {
                    rock(r(x, x + w), yy + r(-23, 23), r(0.7, 1.68), false);
                }
            }
        } else {
            // Every solid rectangle has a continuous visible base, even for a long,
            // narrow grove. Avoid apparent gaps between trees that can't be crossed.
            const forest = kind === 'grove',
                across = w > h;
            const count = Math.ceil(Math.max(w, h) / 78);
            const amber = r(0, 1) < 0.27;
            for (let j = 0; j < count; j++) {
                const u = (j + 0.5) / count;
                const px = across ? x + w * u : midX;
                const py = across ? midY : y + h * u;
                const sx = w / (across ? count : 1) / 40;
                const sy = h / (across ? 1 : count) / 40;
                const height = forest ? r(0.5, 0.97) : r(0.55, 1.4);
                put(
                    forest ? 'rock' : 'block',
                    pick(forest ? palette.moss : palette.slate),
                    px,
                    py,
                    height * 0.33,
                    sx * (forest ? 1.55 : 1),
                    height,
                    sy * (forest ? 1.55 : 1),
                );
                if (forest) {
                    fir(px + r(-13, 13), py + r(-13, 13), r(2.6, 5.6), amber);
                } else {
                    put('block', stone, px, py, height * 0.84, sx, 0.14, sy, r(-0.04, 0.04));
                }
                for (let k = 0; k < 3; k++) {
                    rock(px + r(-18, 18) * sx, py + r(-18, 18) * sy, r(0.52, 1.37), forest);
                }
            }
            if (forest) {
                fir(midX + (across ? 0 : 28), midY + (across ? 28 : 0), r(5.5, 8.3), amber);
            } else {
                const height = r(2.7, 5.1);
                pillar(midX, midY, height, 1.05);
                for (const sign of [-1, 1]) {
                    pillar(
                        midX + (across ? sign * w * 0.38 : 0),
                        midY + (across ? 0 : sign * h * 0.38),
                        height * r(0.35, 0.9),
                        0.92,
                    );
                }
                brazier(midX, midY, height + 0.16);
                put('block', 0x8f2b1d, midX, midY + 0.56 * 40, height * 0.64, 0.68, height * 0.46, 0.04);
                put('block', brass, midX, midY + 0.59 * 40, height * 0.65, 0.3, 0.3, 0.045, 0, 0, false, Math.PI / 4);
            }
        }
    }
    // Broken paving and long grasses collect at the margins of the traffic lanes.
    for (let i = 0; i < 4100; i++) {
        const x = r(0, width),
            y = r(0, depth),
            forest = x < cx;
        if (GATES.some((g) => Math.abs(g.x - x) < 115 && y > g.y - 66)) {
            continue;
        }
        const distance = roads(x, y);
        if (distance < 53) {
            const size = r(0.29, 0.78);
            put(
                'block',
                pick(forest ? [0x978561, 0xab946d, 0x837254] : [0x7a6559, 0x85664d, 0x77594e]),
                x,
                y,
                r(-0.022, -0.013),
                size,
                0.032,
                size * r(0.45, 0.89),
                r(-0.22, 0.22),
            );
        } else if (forest) {
            const hue = pick(palette.moss);
            for (let j = 0; j < 3; j++) {
                const h = r(0.12, 0.37);
                put('shard', hue, x + r(-6, 6), y + r(-7, 7), h * 0.39, 0.115, h, 0.069, r(0, tau), r(0.12, 0.68));
            }
            if (i % 9 === 0) {
                put('shard', 0xffd579, x, y, 0.22, 0.083, 0.1, 0.083, 0, 0, true);
            }
        } else {
            rock(x, y, r(0.08, 0.39), false);
            if (i % 8 === 0) {
                const yaw = r(0, tau);
                put('block', coal, x, y, -0.001, 0.54, 0.021, 0.1, yaw);
                put('block', 0xde622d, x, y, 0.012, 0.48, 0.009, 0.03, yaw, 0, true);
            }
        }
    }
    build();
    const spirits = new T.BufferGeometry();
    const particles = new Float32Array(460 * 3);
    const coord = new T.BufferAttribute(particles, 3).setUsage(T.DynamicDrawUsage);
    spirits.setAttribute('position', coord);
    const motes = Array.from({ length: coord.count }, () => ({
        p: place(r(0, width), r(0, depth)),
        offset: r(0, 4),
        speed: r(0.26, 0.63),
    }));
    const embers = new T.Points(
        spirits,
        new T.PointsMaterial({
            size: 0.065,
            color: 0xffc968,
            transparent: true,
            opacity: 0.82,
            depthWrite: false,
            blending: T.AdditiveBlending,
        }),
    );
    embers.frustumCulled = false;
    group.add(embers);
    function update(timeSeconds) {
        for (let i = 0; i < motes.length; i++) {
            const { p, offset, speed } = motes[i],
                u = (offset + timeSeconds * speed) % 4;
            coord.setXYZ(i, p.x + sin(i + u) * 0.46, u, p.z + cos(i * 6 + u * 1.4) * 0.29);
        }
        coord.needsUpdate = true;
    }
    function dispose() {
        const resources = new Set();
        group.traverse((obj) => {
            if (obj.geometry) {
                resources.add(obj.geometry);
            }
            if (obj.material) {
                resources.add(obj.material);
            }
            if (obj.isInstancedMesh) {
                resources.add(obj);
            }
        });
        for (const resource of resources) {
            resource.dispose();
        }
        group.removeFromParent();
    }
    update(0);
    return { group, seed, update, dispose };
}
