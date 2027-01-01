// 모든 장면이 함께 쓰는 무대입니다. 배경, 인물, 조명, 카메라를 한 번만 만들고 장면마다 필요한 것만 켭니다.
import * as THREE from 'three';
import { RenderStats, warmUp, waitForGpu } from '../../vendor/gamekit/three-kit.js';
import { Crowd, Materials, createBoss, createHero, createVillagers } from './cast.js';
import { Effects } from './effects.js';
import { LIGHT_SCALE, Lights, srgb } from './lights.js';
import { Nameplate } from './nameplate.js';
import { PostProcess } from './post.js';
import { Fires, SetBuilder, Statue } from './sets.js';
import { createRandom, matrixPose, metres } from './space.js';
import { BATTLE, OVERWORLD } from './looks.js';
import { ARENA, WARDEN_SCALE } from '../sim/arena.js';

// 원본 석판 바닥의 바깥 테두리까지 7.65m. 영상 장면은 원본을 그대로 쓴다.
const RADIUS = metres(ARENA.radius);
const FLOOR_SCALE = RADIUS / 7.65;

/** 화면 화소 수의 한도. 고해상도 화면에서 그래픽카드가 밀리지 않게 합니다. */
const MAX_PIXELS = 2560 * 1440;
/** 세로로 긴 화면에서도 좌우로 이만큼(도)은 보이게 시야를 넓힙니다. */
const MIN_HORIZONTAL_FOV = 46;

/** 켤 수 있는 것들의 이름과, 함께 켜지는 등불 */
const LAMPS_OF = {
    arena: ({ arena }) => arena.lights,
    raidArena: ({ arena }) =>
        arena.lights.map(({ position: [x, y, z], ...lamp }) => ({
            ...lamp,
            position: [x * FLOOR_SCALE, y, z * FLOOR_SCALE],
        })),
    village: ({ village }) => village.lights,
    fires: ({ fires }) => fires.lights,
    field: ({ field }) => field.lights,
    siegeGlow: ({ field }) => [field.gateGlow],
    throne: ({ ending }) => ending.lights.filter(({ type }) => type === 'point'),
    dawnGlow: ({ ending }) => [ending.gateGlow],
};

export class Stage {
    /** @type {Map<string, THREE.Object3D>} */
    #parts = new Map();
    #lens = 40;
    #outdoor = false;
    #stageFog = new THREE.Fog(0);
    #atmosphere = new THREE.FogExp2(0xb8c5d4, 0.00067);
    #sceneryLights = new THREE.Group();
    #studioLights;
    #rimPlane = new THREE.Plane();
    #materials;
    #lifetime = new AbortController();

    get signal() {
        return this.#lifetime.signal;
    }

    /**
     * @param {HTMLCanvasElement} canvas
     * @param {import('./assets.js').Assets} assets
     * @param {{ seed: number }} options 연출 난수의 씨앗
     */
    constructor(canvas, assets, { seed }) {
        this.motion = assets.motion;
        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
        this.renderer.shadowMap.enabled = true;
        this.renderer.localClippingEnabled = true;
        this.renderer.shadowMap.type = THREE.PCFShadowMap;
        this.stats = new RenderStats(this.renderer);
        this.post = new PostProcess(this.renderer, { samples: 4 });
        this.random = createRandom(seed);
        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color();
        this.scene.fog = this.#stageFog;
        this.camera = new THREE.PerspectiveCamera();
        this.time = { value: 0 };

        const { sets: SETS, lights: LIGHTS } = assets.models;
        this.lamps = Object.fromEntries(Object.entries(LAMPS_OF).map(([name, pick]) => [name, pick(SETS)]));
        const CROWN = SETS.ending.lights.find(({ type }) => type === 'spot');
        this.lights = new Lights(this.scene, { flash: LIGHTS.flash, ember: LIGHTS.ember, crown: CROWN });
        // Keep the terrain prototype's lighting and colour pipeline isolated
        // from the cinematic and arena post-processing presets.
        this.#studioLights = this.scene.children.filter((n) => n.isLight);
        const sky = new THREE.HemisphereLight(0xf4faff, 0xd1b59e, 1.72);
        const sun = new THREE.DirectionalLight(0xffecc9, 2.35);
        sun.position.set(-7, 6, -5);
        const fill = new THREE.DirectionalLight(0xd5edff, 0.9);
        fill.position.set(1, 4, 5);
        this.#sceneryLights.add(sky, sun, fill);
        this.#sceneryLights.visible = false;
        this.scene.add(this.#sceneryLights);
        this.#materials = new Materials(assets, this.time);
        this.#buildSets(SETS, new SetBuilder(assets, this.#materials));
        this.#buildCast(assets, this.#materials);
        this.effects = new Effects(this.scene, this.lights.flash, this.random);
        assets.release();
    }

    #add(name, object) {
        this.#parts.set(name, object);
        this.scene.add(object);
    }

    #buildSets(sets, builder) {
        this.#add('arena', builder.build(sets.arena.groups.base));
        // 원점에 합쳐 둔 석판과 지면만 넓히고 나무와 횃불은 크기를 유지한 채 옮긴다.
        const ground = [],
            props = [];
        for (const [mesh, material, matrix] of sets.arena.groups.base) {
            if (!matrix[9] && !matrix[11]) {
                ground.push([mesh, material, matrix]);
            } else {
                const moved = matrix.slice();
                moved[9] *= FLOOR_SCALE;
                moved[11] *= FLOOR_SCALE;
                props.push([mesh, material, moved]);
            }
        }
        const raid = new THREE.Group();
        const floor = builder.build(ground);
        floor.scale.set(FLOOR_SCALE, 1, FLOOR_SCALE);
        const rim = new SetBuilder(builder.assets, builder.materials).build(props);
        rim.traverse((part) => {
            if (part.isMesh) {
                part.material.clippingPlanes = [this.#rimPlane];
                part.material.clipShadows = true;
            }
        });
        raid.add(floor, rim);
        this.#add('raidArena', raid);
        const { base, statue, empty, bars } = sets.village.groups;
        this.#add('village', builder.build(base));
        this.villageProps = new THREE.Group();
        this.#add('villageProps', this.villageProps);
        this.villagePeers = new THREE.Group();
        this.villageProps.add(this.villagePeers);
        // Reuse the authored memorials while leaving the ending's props in place.
        this.memorialBase = builder.build(
            base.filter(
                ([, material, matrix]) =>
                    Math.abs(matrix[9]) < 0.01 &&
                    matrix[11] < -1.5 &&
                    matrix[11] > -2.4 &&
                    ['Ruin', 'RuinDark', 'HeroBrass'].includes(material),
            ),
        );
        this.memorialStatue = builder.build(statue);
        this.memorialFlame = builder.build(empty);
        this.memorialGraves = sets.village.graves.map((list) => builder.build(list));

        this.#add('empty', builder.build(empty));
        this.#add('bars', builder.build(bars));
        sets.village.graves.forEach((parts, i) => this.#add(`grave${i}`, builder.build(parts)));
        this.statue = new Statue(builder, statue);
        this.nameplate = new Nameplate();
        this.statue.group.add(this.nameplate.mesh);
        this.memorialName = new Nameplate();
        this.memorialStatue.add(this.memorialName.mesh);
        this.#add('statue', this.statue.group);
        this.#add('field', builder.build(sets.field.groups.base));
        this.#add('fieldGraves', builder.build(sets.field.groups.graves));
        this.#add('aisleGraves', builder.build(sets.ending.groups.graves));
        this.#add('throne', builder.build(sets.ending.groups.throne));
        this.#add('sword', builder.build(sets.ending.groups.sword));
        this.fires = new Fires(builder, sets.fires);
        this.#add('fires', this.fires.group);
        /** 왕좌로 가는 길에서 이름이 새겨지는 무덤 자리 */
        this.nameStones = sets.ending.nameStones.map((matrix) => matrixPose(matrix).position);
    }

    #buildCast(assets, materials) {
        this.hero = createHero(assets, materials);
        this.hero.source = assets.models.rigs.hero;
        this.#add('hero', this.hero.group);
        this.boss = createBoss(assets, materials, this.lights.ember);
        this.#add('boss', this.boss.group);
        this.crowd = new Crowd(assets, materials);
        this.#add('crowd', this.crowd.group);
        const createVillager = createVillagers(assets);
        const gather = (name, people) => {
            const GROUP = new THREE.Group();
            GROUP.add(...people.map(({ root }) => root));
            this.#add(name, GROUP);
            return people;
        };
        this.villagers = gather(
            'villagers',
            ['elder', 'smith'].map((kind) => createVillager(kind)),
        );
        this.townsfolk = gather(
            'townsfolk',
            assets.models.townsfolk.map(({ kind, place }) => {
                const PERSON = createVillager(kind);
                const { position, quaternion } = matrixPose(place);
                PERSON.root.position.copy(position);
                PERSON.root.quaternion.copy(quaternion);
                PERSON.start = { position, quaternion };
                return PERSON;
            }),
        );
    }

    /**
     * 장면을 갈아입힙니다. show에 적지 않은 것은 모두 꺼집니다.
     * @param {import('./looks.js').Look} look
     * @param {string[]} show
     */
    dress(look, show) {
        this.#outdoor = look === OVERWORLD;
        this.#sceneryLights.visible = this.#outdoor;
        for (const light of this.#studioLights) {
            light.visible = !this.#outdoor;
        }
        this.scene.fog = this.#stageFog;
        const raid = look === BATTLE && show.includes('arena');
        this.boss.rig.root.scale.setScalar(raid ? WARDEN_SCALE : 1);
        this.boss.setOpacity(1);
        if (raid) {
            show = show.map((name) => (name === 'arena' ? 'raidArena' : name));
        }
        for (const NAME of show) {
            if (!this.#parts.has(NAME) && !Object.hasOwn(LAMPS_OF, NAME)) {
                throw new Error(`무대에 없는 이름: ${NAME}`);
            }
        }
        this.#parts.forEach((part, name) => (part.visible = show.includes(name)));
        this.lights.hang(show.flatMap((name) => this.lamps[name] ?? []));
        this.lights.dress(look);
        const COLOR = srgb(look.fog.color);
        this.scene.background.copy(COLOR);
        this.scene.fog.color.copy(COLOR);
        this.scene.fog.near = look.fog.near;
        this.scene.fog.far = look.fog.far;
        if (this.#outdoor) {
            this.scene.fog = this.#atmosphere;
            this.scene.background.setHex(0x9cb7c7);
        }
        this.camera.near = look.lens.near;
        this.camera.far = this.#outdoor ? 7700 : look.lens.far;
        this.post.saturation = look.saturation;
        this.effects.reset();
        this.effects.particles.clear();
        this.effects.paint.begin();
        this.effects.paint.end();
        this.setLens(this.#lens);
    }

    setVisible(name, visible) {
        this.#parts.get(name).visible = visible;
        if (name === 'villageProps') {
            this.#parts.get('villagers').visible = visible;
        }
    }

    isVisible(name) {
        return this.#parts.get(name).visible;
    }

    /** 왕좌를 비추는 빛의 세기(Unity 단위) */
    set crownLight(value) {
        this.lights.crown.intensity = value * LIGHT_SCALE;
    }

    setSize(width, height, pixelRatio) {
        const RATIO = Math.min(pixelRatio, 2, Math.sqrt(MAX_PIXELS / (width * height)));
        this.renderer.setPixelRatio(RATIO);
        this.renderer.setSize(width, height, false);
        this.post.setSize(Math.round(width * RATIO), Math.round(height * RATIO));
        this.camera.aspect = width / height;
        this.setLens(this.#lens);
    }

    get lens() {
        return this.#lens;
    }

    /** @param {number} fov 세로 시야각(도) */
    setLens(fov) {
        this.#lens = fov;
        const HALF = Math.tan((MIN_HORIZONTAL_FOV * Math.PI) / 360) / this.camera.aspect;
        this.camera.fov = Math.max(fov, (Math.atan(HALF) * 360) / Math.PI);
        this.camera.updateProjectionMatrix();
    }

    render() {
        // 원 밖의 시점에서 원에 그은 두 접점 사이, 시야를 가리는 소품만 잘라 낸다.
        const { x, z } = this.camera.position;
        const distance = Math.hypot(x, z);
        if (distance > 0) {
            this.#rimPlane.normal.set(-x, 0, -z).normalize();
            this.#rimPlane.constant = (RADIUS * RADIUS) / distance;
        } else {
            this.#rimPlane.normal.set(0, 1, 0);
            this.#rimPlane.constant = RADIUS;
        }
        if (this.isVisible('raidArena')) {
            this.lamps.raidArena.forEach((lamp, i) => {
                const light = this.lights.lamps[i];
                const distance = this.#rimPlane.distanceToPoint(light.position);
                light.intensity = lamp.intensity * LIGHT_SCALE * THREE.MathUtils.smoothstep(distance, -0.5, 0.5);
            });
        }
        this.stats.begin();
        this.renderer.setRenderTarget(this.#outdoor ? null : this.post.scene);
        this.renderer.clear();
        this.renderer.render(this.scene, this.camera);
        if (!this.#outdoor) {
            this.post.render();
        }
        this.stats.end();
    }

    /** 플레이 중 처음 보이는 순간에 멈칫하지 않도록 셰이더와 버퍼를 모두 미리 올립니다. */
    async warmUp() {
        warmUp(this.renderer, this.scene, this.camera, { target: this.post.scene });
        this.render();
        await waitForGpu(this.renderer);
    }

    dispose() {
        if (this.signal.aborted) {
            return;
        }
        this.#lifetime.abort();
        // 같은 뼈대, 재질, 텍스처를 여러 메시가 공유합니다.
        const resources = new Set(this.hero.cloakMaterials);
        this.scene.traverse((object) => {
            if (object.isInstancedMesh || object.isLight) {
                object.dispose?.();
            }
            if (object.geometry) {
                resources.add(object.geometry);
            }
            if (object.skeleton) {
                resources.add(object.skeleton);
            }
            if (object.customDepthMaterial) {
                resources.add(object.customDepthMaterial);
            }
            if (object.material) {
                resources.add(object.material);
                if (object.material.map) {
                    resources.add(object.material.map);
                }
                if (object.material.alphaMap) {
                    resources.add(object.material.alphaMap);
                }
            }
        });
        for (const resource of resources) {
            resource.dispose();
        }
        this.#materials.dispose();
        this.#parts.clear();
        this.scene.clear();
        this.post.dispose();
        this.renderer.dispose();
    }
}
