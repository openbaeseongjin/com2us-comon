import * as T from 'three';
import { markAsHero } from './materials.js';

// The knight's weapon bone runs up +Y. Both hands and all grip changes share this frame.
// Bake bevels, rivets and leather bindings into one vertex-coloured draw per item.
const iron = 0x394859,
    deep = 0x172732,
    steel = 0x8298aa,
    edge = 0xe1f4ff;
const brass = 0xe4ac58,
    gilt = 0xffdf8f,
    wrap = 0x643426,
    hide = 0x321f1d,
    teal = 0x0d5552;
const rune = [0x52ffe1, 0xffbd47, 0x61e5ff, 0xff542d, 0xb497ff];

function forge(name, build) {
    const v = [],
        n = [],
        c = [];
    function add(geometry, color) {
        const { position, normal } = geometry.attributes;
        const rgb = new T.Color(color);
        const index = geometry.index;
        for (let i = 0; i < (index?.count ?? position.count); i++) {
            const j = index ? index.getX(i) : i;
            v.push(position.getX(j), position.getY(j), position.getZ(j));
            n.push(normal.getX(j), normal.getY(j), normal.getZ(j));
            c.push(rgb.r, rgb.g, rgb.b);
        }
        geometry.dispose();
    }
    const rod = (bottom, top, r, col, r2 = r, x = 0, z = 0) =>
        add(new T.CylinderGeometry(r2, r, top - bottom, 10).translate(x, (bottom + top) / 2, z), col);
    const gem = (x, y, z, w, h, d, col) => add(new T.OctahedronGeometry(1).scale(w, h, d).translate(x, y, z), col);
    const plate = (points, depth, col, b = 0.006, z = 0) => {
        const shape = new T.Shape(points.map(([x, y]) => new T.Vector2(x, y)));
        add(
            new T.ExtrudeGeometry(shape, {
                depth,
                bevelEnabled: b > 0,
                bevelThickness: b,
                bevelSize: b,
                bevelSegments: 1,
            }).translate(0, 0, z - depth / 2),
            col,
        );
    };
    const box = (x, y, z, w, h, d, col, b = 0.008) =>
        plate(
            [
                [x - w / 2, y - h / 2],
                [x + w / 2, y - h / 2],
                [x + w / 2, y + h / 2],
                [x - w / 2, y + h / 2],
            ],
            d,
            col,
            b,
            z,
        );
    function handle(bottom, top, r = 0.036) {
        rod(bottom, top, r, hide);
        const turns = Math.ceil((top - bottom) / 0.065);
        for (let i = 0; i < turns; i++) {
            const y = bottom + ((top - bottom) * i) / turns;
            rod(y, y + ((top - bottom) * 0.83) / turns, r + 0.002, wrap);
        }
        rod(bottom - 0.04, bottom + 0.025, r * 1.35, brass, r * 1.12);
        rod(top - 0.025, top + 0.035, r * 1.12, brass, r * 1.35);
        gem(0, bottom - 0.055, 0, r * 1.45, r * 1.9, r * 1.45, gilt);
    }
    build({ rod, gem, plate, box, handle });
    const geo = new T.BufferGeometry();
    for (const [key, array] of [
        ['position', v],
        ['normal', n],
        ['color', c],
    ]) {
        geo.setAttribute(key, new T.Float32BufferAttribute(array, 3));
    }
    const material = markAsHero(
        new T.MeshStandardMaterial({ vertexColors: true, metalness: 0.32, roughness: 0.36, flatShading: true }),
    );
    const item = new T.Mesh(geo, material);
    item.name = name;
    item.castShadow = item.receiveShadow = true;
    item.renderOrder = 10;
    item.visible = false;
    return item;
}

function sword(big) {
    return forge(big ? 'Knight · Greatsword' : 'Knight · Broadsword', ({ handle, gem, plate, box }) => {
        const w = big ? 0.132 : 0.066,
            h = big ? 1.7 : 1.06,
            t = big ? 0.24 : 0.148;
        handle(big ? -0.33 : -0.13, t, big ? 0.038 : 0.031);
        const blade = (w, y) => [
            [-w, t],
            [-w * 1.05, t + 0.19],
            [-w * 0.77, y - 0.23],
            [0, y],
            [w * 0.77, y - 0.23],
            [w * 1.05, t + 0.19],
            [w, t],
        ];
        plate(blade(w, h), 0.019, edge, 0.009);
        plate(blade(w * 0.72, h - 0.067), 0.04, steel);
        plate(blade(w * 0.31, h - 0.18), 0.054, iron, 0.003);
        const guard = big ? 0.32 : 0.205;
        for (const sign of [-1, 1]) {
            plate(
                [
                    [0, t - 0.04],
                    [sign * guard * 0.69, t - 0.027],
                    [sign * guard, t + 0.053],
                    [sign * guard * 0.77, t + 0.058],
                    [sign * guard * 0.47, t + 0.021],
                    [0, t + 0.061],
                ],
                0.079,
                brass,
                0.009,
            );
            gem(0, t + 0.032, sign * 0.056, 0.076, 0.111, 0.035, deep);
            gem(0, t + 0.032, sign * 0.085, 0.04, 0.066, 0.022, rune[+big]);
            gem(0, t + 0.29, sign * 0.033, w * 0.17, 0.124, 0.013, gilt);
            if (big) {
                box(0, t + 0.72, sign * 0.033, 0.012, 0.59, 0.004, rune[1], 0);
            }
        }
    });
}

function shield() {
    const item = forge('Knight · Kite shield', ({ plate, gem, box }) => {
        function layer(s, z, d, col) {
            const pts = [
                [-0.33, 0.256],
                [0, 0.4],
                [0.33, 0.256],
                [0.31, -0.067],
                [0.2, -0.296],
                [0, -0.498],
                [-0.2, -0.296],
                [-0.31, -0.067],
            ];
            plate(
                pts.map(([x, y]) => [x * s, y * s]),
                d,
                col,
                0.009,
                z,
            );
        }
        layer(1, 0, 0.066, brass);
        layer(0.9, -0.04, 0.013, iron);
        layer(0.77, -0.052, 0.011, teal);
        box(0, 0.062, -0.063, 0.474, 0.036, 0.011, brass);
        gem(0, -0.244, -0.067, 0.046, 0.079, 0.02, gilt);
        layer(0.897, 0.039, 0.048, iron);
        layer(0.81, 0.067, 0.029, teal);
        box(0, -0.03, 0.087, 0.04, 0.59, 0.017, brass);
        box(0, 0.068, 0.087, 0.486, 0.031, 0.017, brass);
        gem(0, 0.05, 0.114, 0.16, 0.221, 0.072, gilt);
        gem(0, 0.05, 0.139, 0.119, 0.174, 0.068, deep);
        gem(0, 0.05, 0.176, 0.076, 0.112, 0.056, rune[0]);
        for (const sign of [-1, 1]) {
            for (const [x, y] of [
                [0.246, 0.198],
                [0.24, -0.047],
                [0.14, -0.235],
            ]) {
                gem(sign * x, y, 0.087, 0.023, 0.023, 0.019, gilt);
            }
            box(sign * 0.074, 0, -0.054, 0.044, 0.56, 0.042, hide);
        }
    });
    item.position.set(-0.142, -0.251, 0);
    item.rotation.y = -Math.PI / 2;
    return item;
}

function spear() {
    return forge('Knight · Winged spear', ({ rod, plate, handle, gem }) => {
        rod(-0.5, 1.55, 0.031, iron, 0.023);
        handle(-0.4, 0.94, 0.034);
        rod(-0.576, -0.455, 0.006, steel, 0.046);
        for (const y of [1, 1.22, 1.43]) {
            rod(y, y + 0.04, 0.039, brass);
        }
        rod(1.43, 1.57, 0.045, steel, 0.061);
        plate(
            [
                [0, 1.47],
                [-0.097, 1.64],
                [0, 2.145],
                [0.097, 1.64],
            ],
            0.028,
            edge,
        );
        plate(
            [
                [0, 1.5],
                [-0.066, 1.65],
                [0, 2.046],
                [0.066, 1.65],
            ],
            0.048,
            iron,
        );
        for (const s of [-1, 1]) {
            plate(
                [
                    [0, 1.48],
                    [s * 0.116, 1.525],
                    [s * 0.176, 1.663],
                    [s * 0.104, 1.586],
                    [0, 1.557],
                ],
                0.047,
                brass,
            );
            gem(0, 1.699, s * 0.033, 0.031, 0.169, 0.021, rune[2]);
        }
    });
}

function axe() {
    return forge('Knight · Crescent axe', ({ rod, plate, handle, gem }) => {
        rod(-0.24, 1.245, 0.043, hide);
        handle(-0.22, 0.65, 0.041);
        rod(0.64, 1.26, 0.051, iron);
        for (const y of [0.68, 0.78, 1.204]) {
            rod(y, y + 0.045, 0.062, brass);
        }
        const rim = [
            [0.38, 0.68],
            [0.472, 0.834],
            [0.5, 1.013],
            [0.475, 1.178],
            [0.39, 1.34],
        ];
        const inset = [
            [0.33, 0.75],
            [0.401, 0.866],
            [0.421, 1.013],
            [0.407, 1.14],
            [0.34, 1.27],
        ];
        plate([[0, 0.918], [0.23, 0.867], ...rim, [0.18, 1.166], [0, 1.13]], 0.042, edge, 0.008);
        plate([[0, 0.918], [0.22, 0.892], ...inset, [0.18, 1.165], [0, 1.13]], 0.094, iron, 0.015);
        plate(
            [
                [-0.01, 0.91],
                [-0.218, 0.802],
                [-0.177, 0.98],
                [-0.265, 1.16],
                [-0.014, 1.122],
            ],
            0.079,
            steel,
        );
        plate(
            [
                [0, 0.86],
                [0.094, 0.939],
                [0.094, 1.104],
                [0, 1.208],
                [-0.121, 1.067],
                [-0.119, 0.96],
            ],
            0.148,
            brass,
        );
        for (const s of [-1, 1]) {
            gem(0, 1.03, s * 0.085, 0.07, 0.109, 0.032, deep);
            gem(0, 1.03, s * 0.106, 0.044, 0.075, 0.026, rune[3]);
            plate(
                [
                    [0.148, 1.018],
                    [0.316, 1.102],
                    [0.277, 1.016],
                    [0.312, 0.936],
                ],
                0.008,
                brass,
                0.002,
                s * 0.067,
            );
        }
    });
}

function hammer() {
    return forge('Knight · Siege hammer', ({ rod, box, gem, handle }) => {
        rod(-0.24, 1.339, 0.056, iron);
        handle(-0.24, 0.64, 0.044);
        rod(0.65, 0.86, 0.063, steel, 0.09);
        for (const y of [0.695, 0.813, 1.274]) {
            rod(y, y + 0.045, 0.095, brass);
        }
        box(0, 1.07, 0, 0.565, 0.32, 0.302, iron, 0.041);
        for (const s of [-1, 1]) {
            box(s * 0.321, 1.07, 0, 0.048, 0.363, 0.329, brass, 0.015);
            box(s * 0.388, 1.07, 0, 0.072, 0.392, 0.349, steel, 0.023);
            box(s * 0.446, 1.07, 0, 0.02, 0.325, 0.296, edge, 0.009);
            box(0, 1.07, s * 0.192, 0.154, 0.354, 0.029, brass);
            gem(0, 1.07, s * 0.213, 0.182, 0.176, 0.045, deep);
            gem(0, 1.07, s * 0.253, 0.087, 0.104, 0.027, rune[4]);
            for (const side of [-1, 1]) {
                box(side * 0.222, 1.07, s * 0.196, 0.021, 0.263, 0.014, gilt);
            }
        }
    });
}

export class WeaponModels {
    constructor(rig) {
        this.items = [sword(false), sword(true), spear(), axe(), hammer()];
        // The rig holds the right grip, which is the leading hand on greatsword and hammer.
        this.items[0].scale.setScalar(1.36 / 1.06);
        this.items[1].scale.setScalar(2.01 / 1.7);
        this.items[2].scale.setScalar(2.36 / 2.145);
        this.items[3].scale.set(1.69, 2.02 / 1.025, 1.69);
        this.items[4].scale.set(1.52, 1.11 / 1.07, 1.52);
        this.shield = shield();
        rig.joints.weapon.add(...this.items);
        rig.joints.foreL.add(this.shield);
    }
    update(h, dt) {
        const kind = h?.weapon ?? -1;
        for (let i = 0; i < this.items.length; i++) {
            this.items[i].visible = i === kind;
        }
        this.shield.visible = kind === 0;
        if (kind < 0 || kind >= this.items.length) {
            return;
        }
        const mesh = this.items[kind];
        const short = h.attack ? (h.activeGrip ?? h.shortGrip) : h.shortGrip;
        if (kind === 2) {
            mesh.position.y += ((short ? -0.52 : 0) - mesh.position.y) * (1 - Math.exp(-30 * dt));
        }
        const energy = [
            h.parryFlashMs > 0 ? 0.5 : 0,
            Math.min(1, (h.chargeMs || 0) / 600),
            short ? 0.14 : 0,
            h.berserkMs > 0 ? 0.62 : 0,
            h.bounceMs > 0 ? 0.75 : 0,
        ][kind];
        mesh.material.emissive.setHex(rune[kind]);
        mesh.material.emissiveIntensity = energy;
        if (kind === 0) {
            this.shield.material.emissive.copy(mesh.material.emissive).multiplyScalar(energy);
        }
    }
}
