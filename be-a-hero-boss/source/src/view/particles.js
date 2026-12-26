// 불티, 먼지, 떠다니는 재입니다. 게임킷 InstanceLayer로 종류마다 한 번에 그립니다.
// (게임킷 particles 모듈은 자체 WebGL 장치용이라 three.js 장면에는 쓰지 못합니다.)
import * as THREE from 'three';
import { InstanceLayer } from '../../vendor/gamekit/three-kit.js';
import { clamp01, lerp, toLinear } from './space.js';

const KINDS = {
    sparks: { capacity: 512, gravity: 1.1, additive: true, boost: toLinear(3.2), stretch: true },
    dust: { capacity: 256, gravity: -0.03, additive: false, boost: 1, grow: true },
    embers: { capacity: 128, gravity: -0.02, additive: true, boost: toLinear(3.2) },
    // 아래 둘은 오프닝과 엔딩의 공기입니다. 빛 부스러기와 재, 그리고 연기입니다.
    glints: { capacity: 700, gravity: 0, additive: true, boost: toLinear(3.2), fade: driftFade },
    smoke: { capacity: 500, gravity: 0, additive: false, boost: 1, fade: driftFade },
};
const GRAVITY = 9.81;
const STRETCH = { perSpeed: 0.045, length: 1.2 };
const DOT_SIZE = 64;

function createDot() {
    const DATA = new Uint8Array(DOT_SIZE * DOT_SIZE * 4).fill(255);
    const CENTER = (DOT_SIZE - 1) / 2;
    for (let i = 0; i < DOT_SIZE * DOT_SIZE; i++) {
        const AWAY = Math.hypot((i % DOT_SIZE) - CENTER, Math.floor(i / DOT_SIZE) - CENTER) / CENTER;
        DATA[i * 4 + 3] = Math.round(255 * clamp01(1 - AWAY) ** 1.7);
    }
    const TEXTURE = new THREE.DataTexture(DATA, DOT_SIZE, DOT_SIZE);
    TEXTURE.magFilter = THREE.LinearFilter;
    TEXTURE.minFilter = THREE.LinearMipmapLinearFilter;
    TEXTURE.generateMipmaps = true;
    TEXTURE.needsUpdate = true;
    return TEXTURE;
}

/** 나타나고 사라지는 밝기: 8%까지 밝아지고 절반에서 70%, 끝에서 0. */
function fadeAt(t) {
    if (t < 0.08) {
        return t / 0.08;
    }
    return t < 0.5 ? lerp(1, 0.7, (t - 0.08) / 0.42) : lerp(0.7, 0, (t - 0.5) / 0.5);
}

/** 천천히 나타나 오래 머물다 사라집니다. */
function driftFade(t) {
    if (t < 0.2) {
        return t / 0.2;
    }
    return t < 0.6 ? 1 : (1 - t) / 0.4;
}

const RIGHT = new THREE.Vector3();
const UP = new THREE.Vector3();
const TOWARD = new THREE.Vector3();
const MATRIX = new THREE.Matrix4();
const COLOR = new THREE.Color();

export class Particles {
    constructor(scene) {
        const PLANE = new THREE.PlaneGeometry(1, 1);
        const DOT = createDot();
        this.layers = Object.entries(KINDS).map(([name, kind]) => {
            const MATERIAL = new THREE.MeshBasicMaterial({
                map: DOT,
                transparent: true,
                depthWrite: false,
                fog: false,
                side: THREE.DoubleSide,
                forceSinglePass: true,
                blending: kind.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
            });
            const LAYER = new InstanceLayer(THREE, {
                geometry: PLANE,
                capacity: kind.capacity,
                material: MATERIAL,
                order: 21,
            });
            scene.add(LAYER.mesh);
            this[name] = [];
            return { kind, layer: LAYER, items: this[name] };
        });
    }

    /** @param {(keyof typeof KINDS)[]} kinds */
    clear(kinds = Object.keys(KINDS)) {
        for (const KIND of kinds) {
            this[KIND].length = 0;
        }
    }

    /** @param {keyof typeof KINDS} kind */
    emit(kind, { position, velocity, color, opacity = 1, size, life, spin = 0 }) {
        const ITEMS = this[kind];
        if (ITEMS.length >= KINDS[kind].capacity) {
            ITEMS.shift();
        }
        const BOOST = KINDS[kind].boost;
        ITEMS.push({
            position,
            velocity,
            color: color.map((channel) => toLinear(channel) * BOOST),
            opacity,
            size,
            life,
            spin,
            age: 0,
        });
    }

    /** @param {number} airDt 떠다니는 빛과 연기의 시간(초) */
    update(dt, camera, airDt = dt) {
        camera.matrixWorld.extractBasis(RIGHT, UP, TOWARD);
        for (const { kind, layer, items } of this.layers) {
            const STEP = kind.fade ? airDt : dt;
            layer.begin();
            let kept = 0;
            for (const ITEM of items) {
                ITEM.age += STEP;
                if (ITEM.age >= ITEM.life) {
                    continue;
                }
                ITEM.velocity.y -= GRAVITY * kind.gravity * STEP;
                ITEM.position.addScaledVector(ITEM.velocity, STEP);
                items[kept++] = ITEM;
                this.#place(ITEM, kind, camera);
                layer.add(
                    MATRIX,
                    COLOR.setRGB(...ITEM.color),
                    ITEM.opacity * (kind.fade ?? fadeAt)(ITEM.age / ITEM.life),
                );
            }
            items.length = kept;
            layer.end();
        }
    }

    #place(item, kind, camera) {
        const SIZE = item.size * (kind.grow ? lerp(0.4, 1.5, item.age / item.life) : 1);
        const SPEED = item.velocity.length();
        if (kind.stretch && SPEED > 0.001) {
            const LONG = item.velocity.clone().divideScalar(SPEED);
            const FACING = new THREE.Vector3().subVectors(camera.position, item.position).normalize();
            const WIDE = new THREE.Vector3().crossVectors(LONG, FACING).normalize();
            const LENGTH = SIZE * STRETCH.length + SPEED * STRETCH.perSpeed;
            MATRIX.makeBasis(WIDE.multiplyScalar(SIZE), LONG.multiplyScalar(LENGTH), FACING);
        } else {
            const [C, S] = [Math.cos(item.spin) * SIZE, Math.sin(item.spin) * SIZE];
            const ACROSS = RIGHT.clone().multiplyScalar(C).addScaledVector(UP, S);
            const ALONG = UP.clone().multiplyScalar(C).addScaledVector(RIGHT, -S);
            MATRIX.makeBasis(ACROSS, ALONG, TOWARD);
        }
        MATRIX.setPosition(item.position);
    }
}
