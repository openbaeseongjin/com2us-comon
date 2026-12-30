import { alignEnemyBlade } from './enemy-blade.js';
import * as T from 'three';
import { CHEST } from '../sim/world-map.js';
import { placeInto, metres } from './space.js';

const PI = Math.PI,
    TAU = 2 * PI,
    { sin, cos } = Math;
const clamp = (x) => Math.max(0, Math.min(1, x));
const smooth = (x) => {
    const t = clamp(x);
    return t * t * (3 - 2 * t);
};
const sides = [-1, 1];
const ink = 0x18202b,
    dark = 0x303741,
    iron = 0x546473,
    steel = 0x94adbb,
    ivory = 0xeee4c0;
const gold = 0xe4ab51,
    bronze = 0x936038,
    rust = 0xaa3b26,
    fire = 0xff8832,
    cyan = 0x6feae8;
const compose = new T.Object3D(),
    matrix = new T.Matrix4(),
    tint = new T.Color();
const Y = new T.Vector3(0, 1, 0);

function joint(parent, x = 0, y = 0, z = 0) {
    const j = new T.Object3D();
    j.position.set(x, y, z);
    parent?.add(j);
    return j;
}

// One instance stream per primitive. The rig is kept off-scene, with only the moving joints as nodes.
function batch(parent, geometry, style = 'solid') {
    const solid = style === 'solid';
    const material = solid
        ? new T.MeshStandardMaterial({ roughness: 0.69, metalness: 0.16, flatShading: true })
        : new T.MeshBasicMaterial({
              depthWrite: style !== 'shadow',
              transparent: style === 'shadow',
              opacity: style === 'shadow' ? 0.39 : 1,
          });
    let mesh,
        capacity = 0,
        n = 0;
    function resize() {
        capacity = Math.max(32, capacity * 2);
        const next = new T.InstancedMesh(geometry, material, capacity);
        next.frustumCulled = false;
        next.castShadow = next.receiveShadow = solid;
        if (mesh) {
            next.instanceMatrix.array.set(mesh.instanceMatrix.array);
            next.setColorAt(0, tint);
            next.instanceColor.array.set(mesh.instanceColor.array);
            mesh.removeFromParent();
            mesh.dispose();
        }
        mesh = next;
        parent.add(mesh);
    }
    return {
        push(transform, color) {
            if (n === capacity) {
                resize();
            }
            mesh.setMatrixAt(n, transform);
            mesh.setColorAt(n++, color);
        },
        flush() {
            if (!mesh) {
                return;
            }
            mesh.count = n;
            mesh.visible = n !== 0;
            mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true;
            n = 0;
        },
        dispose() {
            mesh?.dispose();
            material.dispose();
            geometry.dispose();
        },
    };
}
function part(bone, shape, color, x, y, z, w, h, d, rx = 0, ry = 0, rz = 0) {
    compose.position.set(x, y, z);
    compose.rotation.set(rx, ry, rz);
    compose.scale.set(w, h, d);
    compose.updateMatrix();
    (bone.userData.parts ??= []).push({ shape, color: new T.Color(color), local: compose.matrix.clone() });
}
const stone = (j, ...args) => part(j, 'stone', ...args);
const plate = (j, ...args) => part(j, 'plate', ...args);
const spike = (j, ...args) => part(j, 'spike', ...args);
const spark = (j, ...args) => part(j, 'spark', ...args);
function tapered(j, color, from, to, start, end) {
    const a = new T.Vector3(...from),
        b = new T.Vector3(...to);
    const mid = a.clone().lerp(b, 0.5),
        delta = b.sub(a);
    const angles = new T.Euler().setFromQuaternion(new T.Quaternion().setFromUnitVectors(Y, delta.clone().normalize()));
    part(
        j,
        start > end ? 'taper' : 'flare',
        color,
        mid.x,
        mid.y,
        mid.z,
        Math.max(start, end),
        delta.length(),
        Math.max(start, end),
        angles.x,
        angles.y,
        angles.z,
    );
}
function wolf(root) {
    const body = joint(root, 0, 0.87);
    const head = joint(body, 0, 0.24, 0.66);
    const jaw = joint(head, 0, -0.11, 0.14);
    const tail = joint(body, 0, 0.06, -0.63);
    const legs = [];
    const coat = 0x667989,
        ruff = 0xbec9c7;
    stone(body, coat, 0, 0.01, -0.08, 0.42, 0.45, 0.94, 0.08);
    stone(body, 0x455567, 0, 0.11, -0.36, 0.405, 0.39, 0.61);
    stone(body, iron, 0, 0.08, 0.35, 0.49, 0.55, 0.57);
    stone(body, ruff, 0, 0.07, 0.52, 0.44, 0.52, 0.42);
    stone(body, dark, 0, 0.33, 0.25, 0.41, 0.28, 0.56, -0.25);
    stone(head, iron, 0, 0.09, 0.08, 0.35, 0.34, 0.38);
    stone(head, ink, 0, 0, 0.21, 0.345, 0.17, 0.21);
    stone(head, ruff, 0, -0.014, 0.331, 0.22, 0.15, 0.31, -0.11);
    stone(head, ink, 0, 0, 0.57, 0.145, 0.088, 0.103);
    stone(jaw, dark, 0, -0.06, 0.23, 0.19, 0.077, 0.216);
    for (const side of sides) {
        spike(head, dark, side * 0.208, 0.41, -0.022, 0.166, 0.45, 0.15, -0.37, 0.18, side * -0.31);
        spike(head, 0xb96d53, side * 0.21, 0.406, 0.039, 0.108, 0.316, 0.09, -0.27, 0, side * -0.31);
        spike(head, ruff, side * 0.287, -0.068, 0.05, 0.178, 0.433, 0.17, -2.35, 0, side * 0.42);
        plate(head, coat, side * 0.176, 0.159, 0.282, 0.29, 0.115, 0.17, 0.16, side * 0.2, side * 0.32);
        spark(head, 0xffb436, side * 0.19, 0.057, 0.328, 0.112, 0.049, 0.045, 0, side * 0.45, side * 0.3);
        spike(head, ivory, side * 0.125, -0.141, 0.432, 0.04, 0.167, 0.038, PI);
        for (let k = 0; k < 3; k++) {
            spike(
                body,
                k === 1 ? steel : coat,
                side * 0.302,
                0.26 - k * 0.154,
                0.375,
                0.189,
                0.52,
                0.204,
                -1.25 - k * 0.36,
                0.05,
                side * -0.2,
            );
        }
        for (const front of [true, false]) {
            const upper = joint(body, side * 0.234, -0.017, front ? 0.447 : -0.506);
            const lower = joint(upper, 0, -0.369, front ? -0.051 : 0.072);
            legs.push({ upper, lower, front, side });
            stone(upper, front ? iron : coat, 0, -0.113, 0, 0.196, 0.37, 0.245, front ? 0.14 : -0.18);
            tapered(lower, dark, [0, 0.05, 0], [0, -0.392, front ? 0.067 : -0.066], 0.107, 0.066);
            stone(lower, ink, 0, -0.409, front ? 0.112 : -0.02, 0.123, 0.098, 0.182);
            for (const dx of [-0.046, 0.046]) {
                spike(lower, steel, dx, -0.431, front ? 0.26 : 0.124, 0.032, 0.086, 0.03, 1.88);
            }
        }
    }
    tapered(tail, iron, [0, 0, 0], [0, -0.28, -0.697], 0.116, 0.183);
    spike(tail, ruff, 0, -0.317, -0.735, 0.202, 0.648, 0.207, -1.98);
    return ({ t, phase, run, draw, hit, follow }) => {
        body.position.y = 0.87 + 0.019 * sin(t * 3) + run * 0.048 * Math.abs(sin(phase)) - 0.247 * draw + 0.096 * hit;
        body.rotation.x = draw * 0.25 - hit * 0.17 + 0.08 * run * cos(phase * 2);
        head.rotation.set(0.078 * sin(t * 2.1) + 0.11 * draw - 0.14 * hit, 0.082 * sin(t * 1.9), 0);
        jaw.rotation.x = 0.08 + 0.42 * draw + 0.56 * follow;
        tail.rotation.set(0.1 * sin(t * 2.3) - 0.27 * draw, 0.34 * sin(t * 2.7) + 0.21 * run, 0);
        for (const { upper, lower, side, front } of legs) {
            const stride = run * sin(phase + (front ? 0 : PI) + (side < 0 ? PI : 0));
            upper.rotation.x = stride * 0.65 + (front ? -0.65 : 0.55) * draw + (front ? -1 : 1) * hit;
            lower.rotation.x =
                0.45 * run * Math.max(0, cos(phase) * side * (front ? 1 : -1)) + (front ? 0.59 : -0.74) * draw;
        }
    };
}

function challenger(root) {
    const torso = joint(root, 0, 0.88);
    const helm = joint(torso, 0, 0.705, 0.032);
    const cape = joint(torso, 0, 0.624, -0.16);
    const limbs = [];
    stone(torso, ink, 0, 0.302, 0, 0.382, 0.49, 0.269);
    stone(torso, iron, 0, 0.355, 0.066, 0.391, 0.357, 0.25);
    stone(torso, 0x822c25, 0, 0.567, 0, 0.42, 0.158, 0.355, -0.13);
    plate(torso, bronze, 0, 0.148, 0.001, 0.619, 0.104, 0.415);
    plate(torso, gold, 0, 0.15, 0.217, 0.139, 0.14, 0.038, 0, 0, PI / 4);
    stone(helm, ink, 0, 0.103, 0.012, 0.256, 0.278, 0.241);
    part(helm, 'flare', iron, 0, 0.206, 0, 0.235, 0.281, 0.221);
    plate(helm, dark, 0, 0.106, 0.19, 0.365, 0.184, 0.117);
    plate(helm, gold, 0, 0.21, 0.235, 0.45, 0.036, 0.083);
    plate(helm, steel, 0, 0.079, 0.267, 0.069, 0.273, 0.058);
    spark(helm, cyan, 0, 0.147, 0.258, 0.201, 0.027, 0.031);
    spike(helm, rust, 0, 0.404, -0.026, 0.109, 0.514, 0.12, -0.91);
    for (const s of sides) {
        plate(helm, steel, s * 0.201, 0.045, 0.126, 0.08, 0.244, 0.131, -0.101, s * 0.1, s * 0.23);
        plate(torso, steel, s * 0.144, 0.378, 0.268, 0.31, 0.072, 0.054, 0, 0, s * 0.35);
        plate(cape, s < 0 ? rust : 0x832720, s * 0.164, -0.449, 0, 0.36, 0.946, 0.056, 0.13, 0.08, s * 0.18);
        const thigh = joint(torso, s * 0.17, 0.018, 0),
            shin = joint(thigh, 0, -0.431, 0);
        const arm = joint(torso, s * 0.354, 0.5, 0),
            fore = joint(arm, 0, -0.343, 0);
        limbs.push({ arm, fore, thigh, shin, s });
        stone(thigh, dark, 0, -0.205, 0, 0.156, 0.317, 0.157);
        plate(thigh, iron, s * 0.03, -0.142, 0.098, 0.278, 0.308, 0.192, -0.12, 0, s * 0.1);
        tapered(shin, iron, [0, 0, 0], [0, -0.337, 0], 0.145, 0.097);
        stone(shin, steel, 0, -0.013, 0.082, 0.139, 0.132, 0.104);
        plate(shin, ink, 0, -0.366, 0.05, 0.226, 0.174, 0.364);
        stone(arm, bronze, 0, -0.017, 0, 0.264, 0.245, 0.262);
        stone(arm, s > 0 ? steel : iron, 0, 0.043, 0, 0.256, 0.201, 0.264);
        spike(arm, ivory, s * 0.122, 0.191, 0, 0.078, 0.307, 0.075, 0, 0, -s * 0.41);
        tapered(arm, dark, [0, 0, 0], [0, -0.363, 0], 0.141, 0.119);
        tapered(fore, iron, [0, 0, 0], [0, -0.285, 0], 0.14, 0.085);
        stone(fore, ink, 0, -0.306, 0, 0.122, 0.125, 0.12);
        if (s > 0) {
            const sword = joint(fore, 0, -0.282, 0);
            root.userData.armament = { arm, fore, sword };
            plate(sword, bronze, 0, 0, 0.012, 0.068, 0.071, 0.456);
            plate(sword, gold, 0, 0, 0.191, 0.115, 0.499, 0.082, 0, 0, 0.156);
            plate(sword, steel, 0, 0, 0.802, 0.069, 0.156, 1.21);
            plate(sword, iron, 0, 0.04, 0.792, 0.079, 0.069, 1.177);
            spike(sword, ivory, 0, 0, 1.507, 0.058, 0.332, 0.106, PI / 2);
            spark(sword, cyan, 0.04, 0, 0.391, 0.021, 0.047, 0.154);
        }
    }
    return ({ phase, t, run, draw, hit, follow }) => {
        const swing = draw - 1.25 * follow;
        torso.position.y = 0.88 + 0.014 * sin(t * 3) + 0.035 * run * Math.abs(sin(phase)) - 0.11 * draw;
        torso.rotation.set(0.096 + 0.15 * run - 0.242 * draw + 0.25 * hit, 0.7 * swing, 0);
        helm.rotation.y = -0.49 * swing + 0.07 * sin(t * 2);
        cape.rotation.x = 0.21 + 0.79 * run + 0.05 * sin(4 * t) + draw * 0.23;
        for (const { arm, fore, thigh, shin, s } of limbs) {
            const stride = run * s * sin(phase);
            thigh.rotation.x = -0.53 * stride - 0.18 * draw * s;
            shin.rotation.x = 0.6 * Math.max(0, -stride);
            arm.rotation.set(
                s > 0 ? -0.44 - draw * 1.01 - hit * 0.66 : -0.46 - 0.35 * stride + 0.4 * swing,
                s > 0 ? 0.89 + 0.21 * draw - 1.73 * follow : 0,
                s * (0.31 + 0.31 * draw),
                'YXZ',
            );
            fore.rotation.x = s > 0 ? 0.42 + 0.57 * draw + 0.33 * hit : -0.56;
        }
    };
}
function ember(root) {
    const core = joint(root, 0, 1.28);
    const head = joint(core, 0, 0.592, 0.094);
    const arms = [];
    const basalt = 0x48404c,
        slate = 0x695661,
        lava = 0xff5124;
    stone(core, ink, 0, 0.05, 0, 0.76, 0.79, 0.49, 0.13, 0.32);
    stone(core, basalt, 0, -0.346, 0, 0.45, 0.393, 0.4);
    stone(head, dark, 0, 0.068, 0.088, 0.449, 0.362, 0.382, 0.11, 0.205);
    stone(head, slate, 0, 0.179, 0.11, 0.5, 0.26, 0.438, 0.205);
    spark(head, fire, 0, 0, 0.442, 0.291, 0.051, 0.093);
    spark(core, fire, 0, 0.05, 0.469, 0.22, 0.291, 0.105);
    for (const s of sides) {
        const arm = joint(core, s * 0.708, 0.329, 0);
        const fist = joint(arm, 0, -0.671, 0.071);
        const leg = joint(root, s * 0.336, 0.784, 0);
        arms.push({ arm, fist, leg, s });
        stone(core, slate, s * 0.335, 0.045, 0.32, 0.308, 0.508, 0.189, 0.22, 0.31, -s * 0.38);
        spark(core, lava, s * 0.305, -0.286, 0.369, 0.167, 0.032, 0.078, 0.21, 0, -s * 0.43);
        stone(arm, basalt, s * 0.096, 0.006, 0, 0.488, 0.452, 0.449, 0.16, 0.39, 0.48 * s);
        stone(arm, slate, s * 0.14, 0.219, 0, 0.44, 0.327, 0.405, 0.27, 0.62, 0.22);
        spike(arm, dark, s * 0.326, 0.43, 0, 0.157, 0.706, 0.157, 0, 0.3, -s * 0.711);
        spike(arm, bronze, s * 0.103, 0.514, 0, 0.106, 0.495, 0.117, 0, 0, -s * 0.26);
        stone(arm, ink, 0, -0.352, 0.071, 0.3, 0.358, 0.27);
        stone(fist, basalt, 0, -0.211, 0.08, 0.413, 0.525, 0.418, 0.26, 0.81);
        stone(fist, ink, s * 0.03, -0.523, 0.097, 0.382, 0.278, 0.392, -0.28, 0.22);
        for (let i = 0; i < 3; i++) {
            spark(
                fist,
                i === 1 ? fire : lava,
                0.147 * (i - 1),
                -0.309,
                0.436,
                0.033,
                0.205,
                0.046,
                0.13,
                0,
                (i - 1) * 0.21,
            );
            spark(arm, fire, 0.105 * (i - 1), 0.034, 0.381, 0.066, 0.062, 0.055);
        }
        stone(leg, basalt, 0, -0.166, 0, 0.311, 0.42, 0.32, 0, 0.44);
        stone(leg, dark, 0, -0.558, 0.106, 0.366, 0.286, 0.419, -0.1, 0.05);
        spark(leg, lava, 0, -0.392, 0.223, 0.21, 0.047, 0.065);
    }
    return ({ t, run, phase, hit, draw, follow }) => {
        core.position.y = 1.28 + 0.036 * sin(2 * t) + run * 0.049 * Math.abs(cos(phase)) + 0.17 * draw - 0.379 * follow;
        core.rotation.set(0.08 - 0.21 * draw + 0.49 * follow, 0.091 * run * sin(phase), 0.036 * sin(t * 3));
        head.rotation.x = 0.093 * sin(2 * t) + 0.28 * draw;
        for (const { arm, fist, leg, s } of arms) {
            arm.rotation.set(
                -0.137 + run * 0.238 * s * sin(phase) - draw * 2.2 - hit * 0.59,
                s * (0.13 - 0.49 * draw),
                s * (0.175 + 0.35 * draw),
            );
            fist.rotation.x = -0.179 - 0.19 * draw + 0.22 * follow;
            leg.rotation.x = s * 0.405 * run * sin(phase);
            leg.position.y = 0.784 + 0.183 * run * Math.max(0, cos(phase) * s);
        }
    };
}

function treasure() {
    const parent = joint();
    placeInto(parent.position, CHEST.x, CHEST.y, 0.025);
    plate(parent, 0x622f1b, 0, 0.343, 0, 1.28, 0.662, 0.8);
    plate(parent, bronze, 0, 0.685, 0, 1.3, 0.137, 0.824);
    plate(parent, iron, 0, 0.082, 0, 1.302, 0.138, 0.821);
    plate(parent, gold, 0, 0.508, 0.455, 0.25, 0.306, 0.121);
    spark(parent, cyan, 0, 0.524, 0.529, 0.077, 0.121, 0.063);
    for (const s of sides) {
        plate(parent, gold, s * 0.498, 0.421, 0, 0.103, 0.726, 0.885);
        plate(parent, dark, 0, 0.766, s * 0.164, 1.293, 0.21, 0.449, s * 0.344);
    }
    const glow = joint(parent, 0, 1.32, 0);
    spark(glow, gold, 0, 0, 0, 0.174, 0.302, 0.174);
    for (const s of sides) {
        plate(glow, gold, s * 0.241, 0, 0, 0.032, 0.695, 0.037, 0, 0, s * 0.752);
    }
    return { parent, glow };
}

// Three attack footprints: swept disc, forward sector and target disc.
// The annulus is built from the same contour as the interior to avoid a mismatched rim.
function outline(kind, radius, extent) {
    const points = [];
    const arc = (z, a, b, n) => {
        for (let i = 0; i <= n; i++) {
            const theta = a + ((b - a) * i) / n;
            points.push([radius * sin(theta), z + radius * cos(theta)]);
        }
    };
    if (kind === 'wolf') {
        arc(extent, -PI / 2, PI / 2, 15);
        arc(0, PI / 2, PI * 1.5, 15);
    } else if (kind === 'challenger') {
        points.push([0, 0]);
        arc(0, -extent, extent, 32);
    } else {
        arc(0, 0, TAU, 48);
    }
    const pos = [],
        inner = [],
        outer = [];
    const centre = kind === 'wolf' ? extent / 2 : 0;
    pos.push(0, 0, centre);
    for (const [x, z] of points) {
        const k = 1 - 0.06 / Math.max(0.18, Math.hypot(x, z - centre));
        pos.push(x, 0, z, x * k, 0, centre + (z - centre) * k);
    }
    for (let i = 0; i < points.length; i++) {
        const a = 1 + i * 2,
            b = 1 + 2 * ((i + 1) % points.length);
        inner.push(0, a + 1, b + 1);
        outer.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setIndex([...inner, ...outer]);
    g.addGroup(0, inner.length, 0);
    g.addGroup(inner.length, outer.length, 1);
    return g;
}
function warning(group) {
    const styles = [0.16, 0.93].map(
        (opacity) => new T.MeshBasicMaterial({ side: T.DoubleSide, transparent: true, depthWrite: false, opacity }),
    );
    const mesh = new T.Mesh(new T.BufferGeometry(), styles);
    mesh.visible = false;
    mesh.renderOrder = 4;
    group.add(mesh);
    let last = '';
    return {
        update(m, p) {
            mesh.visible = m.state === 'windup' || (m.state === 'active' && !m.parried);
            if (!mesh.visible) {
                return;
            }
            const wolf = m.kind === 'wolf',
                mark = m.kind === 'ember';
            const x = mark ? m.targetX : wolf ? m.originX : m.x,
                y = mark ? m.targetY : wolf ? m.originY : m.y;
            const dx = m.targetX - x,
                dy = m.targetY - y;
            const extent = wolf ? metres(Math.hypot(dx, dy)) : mark ? 0 : m.halfAngle;
            const token = m.kind + ':' + m.range + ':' + extent;
            if (last !== token) {
                mesh.geometry.dispose();
                mesh.geometry = outline(m.kind, metres(m.range), extent);
                last = token;
                for (const mat of styles) {
                    mat.color.setHex(mark ? 0xff3413 : 0xffc23e);
                }
                styles[1].color.multiplyScalar(1.65);
            }
            styles[0].opacity = m.state === 'active' ? 0.47 : 0.105 + p * 0.207;
            mesh.rotation.y = wolf ? Math.atan2(dx, dy) : PI / 2 - m.angle;
            placeInto(mesh.position, x, y, 0.062);
        },
        dispose() {
            mesh.removeFromParent();
            mesh.geometry.dispose();
            styles.forEach((s) => s.dispose());
        },
    };
}

const creators = { wolf, challenger, ember };
function rigFor(m, group) {
    const root = joint(),
        model = joint(root),
        animate = creators[m.kind](model);
    const shapes = [];
    model.traverse((node) => {
        for (const p of node.userData.parts ?? []) {
            shapes.push({ ...p, node });
        }
    });
    const cue = warning(group);
    const position = placeInto(root.position, m.x, m.y, m.z);
    const dest = new T.Vector3();
    const lean = new T.Vector3(),
        axis = new T.Vector3();
    const tilt = new T.Quaternion();
    const beat = (m.x + m.y) * 0.091;
    let phase = beat,
        run = 0,
        angle = PI / 2 - m.angle,
        dead = false;
    return {
        update(m, t, dt, piles) {
            const death = m.state === 'dead';
            const p = m.durationMs > 0 ? clamp(1 - m.timerMs / m.durationMs) : 0;
            cue.update(m, p);
            const fallen = death ? smooth((m.durationMs - m.timerMs) / 686) : 0;
            if (fallen >= 1) {
                dead = true;
                return;
            }
            placeInto(dest, m.x, m.y, m.z);
            const delta = position.distanceTo(dest);
            const snap = (dead && !death) || delta > 2.6;
            dead = death;

            position.copy(dest);
            const distance = snap ? 0 : delta;
            phase += distance * (m.kind === 'wolf' ? 4.42 : 3.56);
            run += (clamp(distance / (Math.max(dt, 0.001) * 2)) - run) * (1 - Math.exp(-16 * dt));
            angle = PI / 2 - m.angle;
            root.rotation.set(0, angle, 0);
            const draw = m.state === 'windup' ? smooth(p * 1.31) : 0;
            const hit = m.state === 'active' ? 1 : 0;
            const commit = m.state === 'windup' ? 0.25 * smooth(1 - m.timerMs / 130) : 0;
            const follow = hit
                ? 0.25 + 0.75 * smooth(p * 3)
                : m.state === 'recovery' && !m.parried
                  ? 1 - smooth(p * 1.7)
                  : commit;
            const hurt = clamp(m.hurtMs / 180);
            animate({
                t: t + beat,
                phase,
                run,
                draw: (draw + hit) * (1 - follow),
                hit: hit * sin(PI * p),
                follow,
            });
            // Contact lean is a world-space angle supplied by the combat solver.
            // Pre-multiply the facing so a turned animal still reacts to the hit direction.
            axis.set(m.rigLeanZ ?? 0, 0, -(m.rigLeanX ?? 0));
            lean.lerp(axis, snap ? 1 : 1 - Math.exp(-30 * dt));
            const magnitude = lean.length();
            if (magnitude > 1e-6) {
                root.quaternion.premultiply(tilt.setFromAxisAngle(axis.copy(lean).normalize(), magnitude));
            }
            model.rotation.x = fallen * 1.44;
            model.scale.setScalar(1 - smooth((fallen - 0.57) / 0.43));
            if (model.userData.armament) {
                const { arm, fore, sword } = model.userData.armament;
                sword.quaternion.identity();
                alignEnemyBlade(m, root, arm, fore, sword, 0.95, true);
            }
            root.updateMatrixWorld(true);
            const flash = 0.78 * hurt ** 2;
            for (const { node, local, shape, color } of shapes) {
                tint.copy(color);
                if (shape === 'spark') {
                    tint.multiplyScalar(2.15 + draw * 2);
                }
                tint.r += flash * 1.7;
                tint.g += flash * 0.66;
                tint.b += flash * 0.36;
                tint.multiplyScalar(1 - fallen * 0.84);
                piles[shape].push(matrix.multiplyMatrices(node.matrixWorld, local), tint);
            }
            const size = (m.kind === 'ember' ? 0.92 : m.kind === 'wolf' ? 0.68 : 0.55) * model.scale.x;
            compose.position.set(position.x, 0.024, position.z);
            compose.rotation.set(-PI / 2, 0, angle);
            compose.scale.set(size, m.kind === 'wolf' ? model.scale.x : size, 1);
            compose.updateMatrix();
            piles.shadow.push(compose.matrix, tint.setHex(0x0e0809));
        },
        dispose: cue.dispose,
    };
}

const glowColors = { fang: 0xd8efff, shard: 0x6ff8ea, heart: 0xff8835, soul: 0xac54ff };
function showDrop(drop, t, piles) {
    const c = tint.setHex(glowColors[drop.item]).multiplyScalar(1.65);
    const y = 0.3 + 0.052 * sin(t * 2.6 + drop.id);
    placeInto(compose.position, drop.x, drop.y, Math.max(y, drop.z));
    compose.rotation.set(0.32, drop.id + 1.74 * t, drop.item === 'fang' ? 0.48 : -0.18);
    compose.scale.set(0.132, 0.27, 0.12);
    compose.updateMatrix();
    piles[drop.item === 'fang' ? 'fang' : 'spark'].push(compose.matrix, c);
    compose.position.y = 0.051;
    compose.rotation.set(-PI / 2, 0, 0);
    compose.scale.setScalar(0.17);
    compose.updateMatrix();
    piles.ring.push(compose.matrix, c);
}
export function createHuntCreatures() {
    const group = new T.Group();
    const piles = {
        stone: batch(group, new T.IcosahedronGeometry(1, 0)),
        plate: batch(group, new T.BoxGeometry()),
        spike: batch(group, new T.ConeGeometry(1, 1, 5)),
        flare: batch(group, new T.CylinderGeometry(1, 0.58, 1, 7)),
        taper: batch(group, new T.CylinderGeometry(0.58, 1, 1, 7)),
        spark: batch(group, new T.OctahedronGeometry(1), 'glow'),
        fang: batch(group, new T.ConeGeometry(1, 2, 5), 'glow'),
        ring: batch(group, new T.RingGeometry(0.83, 1, 22), 'glow'),
        shadow: batch(group, new T.CircleGeometry(1, 18), 'shadow'),
    };
    const rigs = new Map(),
        chest = treasure();
    const all = Object.values(piles);
    let revision = 0;
    return {
        group,
        update(hunt, timeSeconds, dtSeconds, open) {
            revision++;
            for (const m of hunt.monsters) {
                if (!rigs.has(m.id)) {
                    rigs.set(m.id, rigFor(m, group));
                }
                const rig = rigs.get(m.id);
                rig.seen = revision;
                rig.update(m, timeSeconds, dtSeconds, piles);
            }
            for (const [id, rig] of rigs) {
                if (rig.seen !== revision) {
                    rig.dispose();
                    rigs.delete(id);
                }
            }
            for (const drop of hunt.drops) {
                showDrop(drop, timeSeconds, piles);
            }
            if (open?.treasure && !open.claimed) {
                chest.glow.position.y = 1.31 + 0.097 * sin(timeSeconds * 2.85);
                chest.glow.rotation.y = timeSeconds;
                chest.parent.updateMatrixWorld(true);
                chest.parent.traverse((node) => {
                    for (const { shape, local, color } of node.userData.parts ?? []) {
                        piles[shape].push(matrix.multiplyMatrices(node.matrixWorld, local), color);
                    }
                });
            }
            for (const pile of all) {
                pile.flush();
            }
        },
        dispose() {
            for (const rig of rigs.values()) {
                rig.dispose();
            }
            rigs.clear();
            for (const pile of all) {
                pile.dispose();
            }
            group.clear();
        },
    };
}
