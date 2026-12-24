// 장면, 조명, 카메라, 두 캐릭터를 만들고 매 프레임 그립니다. 전투 상태는 읽기만 합니다.
import * as THREE from 'three';
import { RenderStats, warmUp, waitForGpu } from '../../vendor/gamekit/three-kit.js';
import { fileUrl } from '../files.js';
import { BossView } from './boss-view.js';
import { Effects } from './effects.js';
import { HeroView } from './hero-view.js';
import {
    createPlainMaterial,
    createSilhouetteMaterial,
    createSurfaceMaterial,
    createWorldMaterial,
    markAsHero,
} from './materials.js';
import { PostProcess } from './post.js';
import { CharacterRig } from './rig.js';
import { approach, createRandom, placeInto, toBattle, turn } from './space.js';

const FOG = { color: [0.075, 0.1, 0.095], near: 19, far: 42 };
const AMBIENT = { sky: [0.36, 0.43, 0.46], equator: [0.25, 0.28, 0.25], ground: [0.12, 0.12, 0.1] };
const CAMERA = { fov: 40, minHorizontalFov: 46, near: 0.5, far: 80, pitch: 50, distance: 17.5, height: 0.7 };
const FOLLOW = { towardBoss: 0.42, amount: 0.5, rate: 4.5 };
const SHAKE_FADE = 0.75;
const HURT_SHAKE = 0.35;
const SOLES = { hero: 0.06, boss: 0.12 };
const SHADOW = { size: 2048, reach: 15, strength: 0.85 };
const SURFACES = ['Metal', 'Leather', 'Cloth'];
/** 화면 화소 수의 한도. 고해상도 화면에서 그래픽카드가 밀리지 않게 합니다. */
const MAX_PIXELS = 2560 * 1440;

const srgb = (rgb) => new THREE.Color().setRGB(...rgb, THREE.SRGBColorSpace);

async function loadTexture(url) {
    const IMAGE = await new THREE.ImageBitmapLoader()
        .setOptions({ premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
        .loadAsync(url);
    const TEXTURE = new THREE.Texture(IMAGE);
    TEXTURE.flipY = false;
    TEXTURE.wrapS = TEXTURE.wrapT = THREE.RepeatWrapping;
    TEXTURE.anisotropy = 4;
    TEXTURE.needsUpdate = true;
    return TEXTURE;
}

export async function loadAssets() {
    const [MODELS, BINARY, ...TEXTURES] = await Promise.all([
        new THREE.FileLoader().setResponseType('json').loadAsync(fileUrl('assets/models.json')),
        new THREE.FileLoader().setResponseType('arraybuffer').loadAsync(fileUrl('assets/models.bin')),
        ...SURFACES.flatMap((name) => [
            loadTexture(fileUrl(`assets/${name}Detail.png`)),
            loadTexture(fileUrl(`assets/${name}Slope.png`)),
        ]),
    ]);
    const MAPS = Object.fromEntries(
        SURFACES.map((name, i) => [name, { detail: TEXTURES[i * 2], slope: TEXTURES[i * 2 + 1] }]),
    );
    return { models: MODELS, binary: BINARY, maps: MAPS };
}

/** 이진 파일의 한 부분을 geometry로 만듭니다. keep을 주면 그 관절의 면만 남깁니다. */
function createGeometry(binary, part, { skinned = false } = {}) {
    const GEOMETRY = new THREE.BufferGeometry();
    const COUNT = part.vertices;
    GEOMETRY.setAttribute('position', new THREE.BufferAttribute(new Float32Array(binary, part.position, COUNT * 3), 3));
    const NORMALS = new THREE.InterleavedBuffer(new Int16Array(binary, part.normal, COUNT * 4), 4);
    GEOMETRY.setAttribute('normal', new THREE.InterleavedBufferAttribute(NORMALS, 3, 0, true));
    GEOMETRY.setAttribute('surface', new THREE.BufferAttribute(new Uint8Array(binary, part.color, COUNT * 4), 4, true));
    const INDICES = part.wide ? Uint32Array : Uint16Array;
    GEOMETRY.setIndex(new THREE.BufferAttribute(new INDICES(binary, part.index, part.indices), 1));
    if (skinned) {
        const JOINTS = new Uint8Array(binary, part.joint, COUNT);
        addSkin(GEOMETRY, JOINTS);
    }
    return GEOMETRY;
}

function addSkin(geometry, joints) {
    const INDICES = new Uint8Array(joints.length * 4);
    const WEIGHTS = new Uint8Array(joints.length * 4);
    joints.forEach((joint, i) => {
        INDICES[i * 4] = joint;
        WEIGHTS[i * 4] = 255;
    });
    geometry.setAttribute('skinIndex', new THREE.BufferAttribute(INDICES, 4));
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(WEIGHTS, 4, true));
}

/** 무기를 뺀 몸 전체를 위치만 가진 한 덩어리로 합칩니다(가려졌을 때의 비침용). */
function createBodyGeometry(binary, rig) {
    const WEAPON = rig.joints.findIndex((joint) => joint.name === 'Weapon');
    const [POSITIONS, JOINTS, INDICES] = [[], [], []];
    for (const PART of rig.meshes) {
        const BASE = JOINTS.length;
        const OWN = new Uint8Array(binary, PART.joint, PART.vertices);
        POSITIONS.push(new Float32Array(binary, PART.position, PART.vertices * 3));
        for (const JOINT of OWN) {
            JOINTS.push(JOINT);
        }
        const SOURCE = new (PART.wide ? Uint32Array : Uint16Array)(binary, PART.index, PART.indices);
        for (const INDEX of SOURCE) {
            if (OWN[INDEX] !== WEAPON) {
                INDICES.push(BASE + INDEX);
            }
        }
    }
    const MERGED = new Float32Array(JOINTS.length * 3);
    let offset = 0;
    for (const CHUNK of POSITIONS) {
        MERGED.set(CHUNK, offset);
        offset += CHUNK.length;
    }
    const GEOMETRY = new THREE.BufferGeometry();
    GEOMETRY.setAttribute('position', new THREE.BufferAttribute(MERGED, 3));
    GEOMETRY.setIndex(INDICES);
    addSkin(GEOMETRY, JOINTS);
    return GEOMETRY;
}

/** 위·옆·아래 세 색의 주변광을 구면 조화 함수로 옮깁니다. */
function createAmbient() {
    const [SKY, EQUATOR, GROUND] = [AMBIENT.sky, AMBIENT.equator, AMBIENT.ground].map(srgb);
    const PROBE = new THREE.LightProbe();
    const C = PROBE.sh.coefficients;
    for (const [CHANNEL, AXIS] of [
        ['r', 'x'],
        ['g', 'y'],
        ['b', 'z'],
    ]) {
        // 높이 y에 대한 2차식 a + b·y + c·y² 이 세 색을 모두 지나게 합니다.
        const A = EQUATOR[CHANNEL];
        const B = (SKY[CHANNEL] - GROUND[CHANNEL]) / 2;
        const D = (SKY[CHANNEL] + GROUND[CHANNEL]) / 2 - A;
        C[1][AXIS] = (B * Math.PI) / 1.023328;
        C[6][AXIS] = (-D / 2 / 0.743125) * Math.PI;
        C[8][AXIS] = (-D / 2 / 0.429043) * Math.PI;
        C[0][AXIS] = ((A + D / 2) * Math.PI + C[6][AXIS] * 0.247708) / 0.886227;
    }
    return PROBE;
}

export class Stage {
    /**
     * @param {HTMLCanvasElement} canvas
     * @param {Awaited<ReturnType<typeof loadAssets>>} assets
     * @param {{ seed: number }} options 연출 난수의 씨앗
     */
    constructor(canvas, assets, { seed }) {
        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFShadowMap;
        this.stats = new RenderStats(this.renderer);
        this.post = new PostProcess(this.renderer, { samples: 4 });
        this.scene = new THREE.Scene();
        this.scene.background = srgb(FOG.color);
        this.scene.fog = new THREE.Fog(srgb(FOG.color), FOG.near, FOG.far);
        this.camera = new THREE.PerspectiveCamera(CAMERA.fov, 1, CAMERA.near, CAMERA.far);
        this.time = { value: 0 };
        this.shake = 0;
        this.focus = new THREE.Vector3();
        this.tilt = turn(CAMERA.pitch);
        this.camera.quaternion.copy(this.tilt);
        this.#buildWorld(assets);
        const LIGHTS = this.#buildLights(assets.models.lights);
        this.#buildCharacters(assets, LIGHTS.ember);
        this.effects = new Effects(this.scene, LIGHTS.flash, createRandom(seed));
    }

    #buildWorld({ models, binary }) {
        const WORLD = new THREE.Mesh(createGeometry(binary, models.statics.world), createWorldMaterial());
        WORLD.castShadow = WORLD.receiveShadow = true;
        const FLAME = new THREE.Mesh(
            createGeometry(binary, models.statics.flame),
            new THREE.MeshBasicMaterial({ color: new THREE.Color(2.8, 0.95, 0.16) }),
        );
        this.scene.add(WORLD, FLAME, createAmbient());
    }

    #buildLights(lights) {
        const NAMED = {};
        for (const { name, point, color, intensity, range, position, local, forward } of lights) {
            // three.js 조명은 Unity보다 π배 큰 단위를 씁니다.
            const STRENGTH = intensity * Math.PI;
            if (point) {
                const LIGHT = new THREE.PointLight(srgb(color), STRENGTH, range, 2);
                NAMED[{ 'Ember light': 'ember', 'Flash light': 'flash' }[name]] = LIGHT;
                LIGHT.position.fromArray(name === 'Ember light' ? local : position);
                if (name !== 'Ember light') {
                    this.scene.add(LIGHT);
                }
            } else {
                const LIGHT = new THREE.DirectionalLight(srgb(color), STRENGTH);
                LIGHT.position.fromArray(forward).multiplyScalar(-30);
                this.scene.add(LIGHT, LIGHT.target);
                if (name === 'Moonlight') {
                    this.#castShadows(LIGHT);
                }
            }
        }
        return NAMED;
    }

    #castShadows(light) {
        const { shadow: SHADOWS } = light;
        light.castShadow = true;
        SHADOWS.mapSize.set(SHADOW.size, SHADOW.size);
        SHADOWS.intensity = SHADOW.strength;
        SHADOWS.bias = -0.0006;
        SHADOWS.normalBias = 0.03;
        SHADOWS.radius = 2;
        Object.assign(SHADOWS.camera, {
            left: -SHADOW.reach,
            right: SHADOW.reach,
            top: SHADOW.reach,
            bottom: -SHADOW.reach,
            near: 5,
            far: 60,
        });
    }

    #buildCharacters({ models, binary, maps }, emberLight) {
        const GREY = new THREE.DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1);
        GREY.needsUpdate = true;
        const PLAIN = { detail: GREY, slope: GREY };
        const GLOWS = {
            hero: { value: new THREE.Color(0, 0, 0) },
            boss: { value: new THREE.Color(0, 0, 0) },
            ember: { value: new THREE.Color(0, 0, 0) },
        };
        const createRig = (key) => {
            const SOURCE = models.rigs[key];
            const PARTS = SOURCE.meshes.map((part) => {
                const VALUES = models.materials[part.material];
                const GLOW = part.material === 'BossEmber' ? GLOWS.ember : GLOWS[key];
                const MATERIAL = VALUES.lit
                    ? createPlainMaterial(VALUES, GLOW)
                    : createSurfaceMaterial(VALUES, maps[VALUES.surface] ?? PLAIN, { time: this.time, glow: GLOW });
                const HERO = key === 'hero';
                return {
                    geometry: createGeometry(binary, part, { skinned: true }),
                    material: HERO ? markAsHero(MATERIAL) : MATERIAL,
                    order: HERO ? 10 : 0,
                };
            });
            if (key === 'hero') {
                PARTS.push({
                    geometry: createBodyGeometry(binary, SOURCE),
                    material: createSilhouetteMaterial(),
                    order: 11,
                    shadow: false,
                });
            }
            const RIG = new CharacterRig(SOURCE, PARTS, SOLES[key]);
            RIG.addTo(this.scene);
            return RIG;
        };
        const BOSS_RIG = createRig('boss');
        BOSS_RIG.joints.torso.add(emberLight);
        this.hero = new HeroView(createRig('hero'), GLOWS.hero);
        this.boss = new BossView(BOSS_RIG, { flash: GLOWS.boss, ember: GLOWS.ember }, emberLight);
    }

    setSize(width, height, pixelRatio) {
        const RATIO = Math.min(pixelRatio, 2, Math.sqrt(MAX_PIXELS / (width * height)));
        this.renderer.setPixelRatio(RATIO);
        this.renderer.setSize(width, height, false);
        this.post.setSize(Math.round(width * RATIO), Math.round(height * RATIO));
        this.camera.aspect = width / height;
        // 세로로 긴 화면에서는 시야를 넓혀 두 캐릭터가 함께 보이게 합니다.
        const HALF = Math.tan((CAMERA.minHorizontalFov * Math.PI) / 360) / this.camera.aspect;
        this.camera.fov = Math.max(CAMERA.fov, (Math.atan(HALF) * 360) / Math.PI);
        this.camera.updateProjectionMatrix();
    }

    #aimFocus(out, { hero, boss }) {
        const BOSS_AT = placeInto(new THREE.Vector3(), boss.x, boss.y);
        placeInto(out, hero.x, hero.y).lerp(BOSS_AT, FOLLOW.towardBoss).multiplyScalar(FOLLOW.amount);
        out.y += CAMERA.height;
        return out;
    }

    reset(view) {
        this.hero.reset(view);
        this.boss.reset(view);
        this.effects.reset();
        this.shake = 0;
        this.#aimFocus(this.focus, view);
    }

    handle(event, at) {
        this.effects.handle(event, at);
        const SHAKES = {
            hit: event.heavy ? 0.16 : 0.08,
            hurt: HURT_SHAKE,
            parrySuccess: 0.2,
            release: event.pattern === 'smash' || event.pattern === 'wave' ? 0.24 : 0.14,
            phase: 0.3,
        };
        this.shake = Math.max(this.shake, SHAKES[event.type] ?? 0);
    }

    /** 화면 좌표(-1~1)가 가리키는 땅의 전투 좌표. 땅에 닿지 않으면 null입니다. */
    pointAt(x, y) {
        const POINT = new THREE.Vector3(x, y, 0.5).unproject(this.camera).sub(this.camera.position);
        if (POINT.y > -1e-4) {
            return null;
        }
        POINT.multiplyScalar(-this.camera.position.y / POINT.y).add(this.camera.position);
        return { ground: POINT, battle: toBattle(POINT) };
    }

    /** @param {number} dt 화면 시간(초) @param {number} actionDt 타격 정지로 느려진 캐릭터 시간(초) */
    update(view, dt, actionDt, aim) {
        this.time.value += dt;
        this.hero.tick(view, actionDt);
        this.boss.tick(view, actionDt);
        this.shake = Math.max(0, this.shake - dt * SHAKE_FADE);
        this.focus.lerp(this.#aimFocus(new THREE.Vector3(), view), approach(FOLLOW.rate, dt));
        const T = this.time.value;
        const OFFSET = new THREE.Vector3(
            Math.sin(T * 70) * this.shake,
            Math.cos(T * 110) * this.shake,
            CAMERA.distance,
        );
        this.camera.position.copy(OFFSET.applyQuaternion(this.tilt)).add(this.focus);
        this.camera.updateMatrixWorld();
        this.effects.tick(view, actionDt, aim, this.camera);
    }

    render() {
        this.stats.begin();
        this.renderer.setRenderTarget(this.post.scene);
        this.renderer.clear();
        this.renderer.render(this.scene, this.camera);
        this.post.render();
        this.stats.end();
    }

    /** 플레이 중 처음 보이는 순간에 멈칫하지 않도록 셰이더와 버퍼를 모두 미리 올립니다. */
    async warmUp() {
        const TARGET = this.post.scene;
        warmUp(this.renderer, this.scene, this.camera, { target: TARGET });
        this.render();
        await waitForGpu(this.renderer);
    }
}
