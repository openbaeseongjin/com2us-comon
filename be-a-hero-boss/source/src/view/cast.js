// 움직이는 인물들: 용사, 파수꾼, 마을 사람, 오프닝의 도전자 무리입니다.
import * as THREE from 'three';
import { RigidBatch } from '../../vendor/gamekit/three-kit.js';
import { groupBy } from './assets.js';
import { BossView } from './boss-view.js';
import { HeroView } from './hero-view.js';
import {
    createPlainMaterial,
    createSilhouetteMaterial,
    createSurfaceMaterial,
    createWorldMaterial,
    drawAsCrowd,
    markAsHero,
} from './materials.js';
import { NpcView } from './npc-view.js';
import { CharacterRig, PoseWriter } from './rig.js';
import { matrixOf, turn } from './space.js';

const SOLES = { hero: 0.06, boss: 0.12 };
/** 오프닝의 도전자들이 두르는 망토. 진짜 용사만 초록 망토를 씁니다. */
const CLOAKS = ['HeroCloak', 'Cloak0', 'Cloak1', 'Cloak2'];
const EMBER_SMOOTHNESS = 0.3;
const CROWD_PACE = 0.85;

const partsOf = ({ parts }) => parts.map(([mesh, material, joint]) => ({ mesh, material, joint }));

function createGrey() {
    const GREY = new THREE.DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1);
    GREY.needsUpdate = true;
    return { detail: GREY, slope: GREY };
}

/** 재질 이름으로 재질을 만듭니다. 같은 이름과 같은 번쩍임이면 하나를 함께 씁니다. */
export class Materials {
    #grey = createGrey();

    constructor({ models, maps }, time) {
        this.values = models.materials;
        this.maps = maps;
        this.time = time;
    }

    // onBeforeCompile에서 넣은 공용 텍스처는 장면의 재질만 순회해서는 찾을 수 없습니다.
    dispose() {
        this.#grey.detail.dispose();
        for (const pair of Object.values(this.maps)) {
            for (const texture of Object.values(pair)) {
                texture.dispose();
                texture.image.close?.();
            }
        }
    }

    /** @param {{ value: THREE.Color }} glow @param {{ value: number }} [reveal] */
    create(name, glow, reveal) {
        const VALUES = this.values[name];
        if (VALUES.kind === 'surface') {
            return createSurfaceMaterial(VALUES, this.maps[VALUES.surface] ?? this.#grey, {
                time: this.time,
                glow,
                reveal,
            });
        }
        return createPlainMaterial({ metallic: 0, smoothness: EMBER_SMOOTHNESS, ...VALUES }, glow);
    }
}

export const dark = () => ({ value: new THREE.Color(0, 0, 0) });

function createBatch(count) {
    const BATCH = new RigidBatch(THREE);
    for (let i = 0; i < count; i++) {
        BATCH.add();
    }
    return BATCH;
}

function addMesh(batch, geometry, material, order = 0) {
    const MESH = batch.mesh(geometry, material);
    MESH.castShadow = MESH.receiveShadow = true;
    MESH.renderOrder = order;
    return MESH;
}

/** 인물의 관절 뼈대와 화면에 그릴 묶음을 한 그룹에 담습니다. */
function assemble(source, batch, sole) {
    const RIG = new CharacterRig(source, batch.bones, sole);
    const GROUP = new THREE.Group();
    GROUP.add(RIG.root, batch.root);
    return { rig: RIG, group: GROUP };
}

export function createHero(assets, materials) {
    const SOURCE = assets.models.rigs.hero;
    const GLOW = dark();
    const PARTS = partsOf(SOURCE);
    const BATCH = createBatch(SOURCE.joints.length);
    let cloak = null;
    for (const [NAME, GROUP] of groupBy(PARTS, ({ material }) => material)) {
        const MESH = addMesh(
            BATCH,
            assets.merge(GROUP, { skinned: true }),
            markAsHero(materials.create(NAME, GLOW)),
            10,
        );
        MESH.userData.watchColor = new THREE.Color().setRGB(...materials.values[NAME].base, THREE.SRGBColorSpace);
        cloak = NAME === CLOAKS[0] ? MESH : cloak;
    }
    const CLOAK_MATERIALS = CLOAKS.map((name, i) =>
        i === 0 ? cloak.material : markAsHero(materials.create(name, GLOW)),
    );
    // 무기를 뺀 몸은 단단한 물체에 가려도 비쳐 보입니다.
    const WEAPON = SOURCE.joints.findIndex(({ name }) => name === 'Weapon');
    const BODY = assets.merge(
        PARTS.filter(({ joint }) => joint !== WEAPON),
        { skinned: true },
    );
    const SILHOUETTE = BATCH.mesh(BODY, createSilhouetteMaterial());
    SILHOUETTE.renderOrder = 11;

    const { rig: RIG, group: GROUP } = assemble(SOURCE, BATCH, SOLES.hero);
    return {
        group: GROUP,
        rig: RIG,
        view: new HeroView(RIG, GLOW),
        wearCloak: (variant) => (cloak.material = CLOAK_MATERIALS[variant]),
        cloakMaterials: CLOAK_MATERIALS,
        glow: GLOW,
        /** 가려진 몸의 윤곽. 영상 장면에서는 끕니다. */
        silhouette: SILHOUETTE,
    };
}

export function createBoss(assets, materials, emberLight) {
    const SOURCE = assets.models.rigs.boss;
    const surfaces = [];
    const [FLASH, EMBER] = [dark(), dark()];
    const BATCH = createBatch(SOURCE.joints.length);
    for (const [NAME, GROUP] of groupBy(partsOf(SOURCE), ({ material }) => material)) {
        const GLOW = NAME === 'BossEmber' ? EMBER : FLASH;
        const mesh = addMesh(BATCH, assets.merge(GROUP, { skinned: true }), materials.create(NAME, GLOW));
        mesh.name = NAME;
        surfaces.push(mesh.material);
        // 같은 화면 좌표의 모든 갑옷 겹을 함께 걷어 내야 뒤의 분신이 보인다.
        const material = mesh.material;
        const base = material.onBeforeCompile;
        const key = material.customProgramCacheKey();
        material.customProgramCacheKey = () => key + ':occlusion';
        material.onBeforeCompile = (shader, renderer) => {
            base(shader, renderer);
            shader.fragmentShader = shader.fragmentShader.replace(
                '#include <clipping_planes_fragment>',
                `
                #include <clipping_planes_fragment>
                if (opacity < 1.0 && fract(52.982 * fract(dot(floor(gl_FragCoord.xy), vec2(.06711, .005837)))) >= opacity) discard;
            `,
            );
        };
        mesh.userData.watchColor = new THREE.Color().setRGB(...materials.values[NAME].base, THREE.SRGBColorSpace);
    }
    const { rig: RIG, group: GROUP } = assemble(SOURCE, BATCH, SOLES.boss);
    return {
        source: SOURCE,
        group: GROUP,
        rig: RIG,
        view: new BossView(RIG, { flash: FLASH, ember: EMBER }, emberLight),
        setOpacity(opacity) {
            for (const material of surfaces) {
                material.opacity = opacity;
            }
        },
    };
}

/** 마을지기와 대장장이. 같은 모습이 여럿이면 모양을 함께 씁니다. */
export function createVillagers(assets) {
    const MATERIAL = createWorldMaterial();
    const SHAPES = {};
    for (const [KIND, { lower, upper, joint }] of Object.entries(assets.models.villagers)) {
        const merge = (parts) =>
            assets.merge(parts.map(([mesh, material, matrix]) => ({ mesh, material, matrix: matrixOf(matrix) })));
        SHAPES[KIND] = { lower: merge(lower), upper: merge(upper), joint: matrixOf(joint) };
    }
    const solid = (geometry) => {
        const MESH = new THREE.Mesh(geometry, MATERIAL);
        MESH.castShadow = MESH.receiveShadow = true;
        return MESH;
    };
    return (kind) => {
        const { lower, upper, joint } = SHAPES[kind];
        const [ROOT, WAIST] = [new THREE.Group(), new THREE.Group()];
        joint.decompose(WAIST.position, WAIST.quaternion, WAIST.scale);
        WAIST.add(solid(upper));
        ROOT.add(solid(lower), WAIST);
        return new NpcView(ROOT, WAIST);
    };
}

/** 검을 든 도전자 백여 명. 생김새 네 가지를 각각 한 번에 그립니다. */
export class Crowd {
    #writer = new PoseWriter();

    constructor(assets, materials) {
        const { rigs: RIGS, sets: SETS } = assets.models;
        const NONE = dark();
        this.group = new THREE.Group();
        this.members = SETS.field.crowd.map((member, i) => ({ ...member, number: i }));
        for (const [KIND, MEMBERS] of groupBy(this.members, ({ rig }) => rig)) {
            const SOURCE = RIGS[KIND];
            const JOINTS = SOURCE.joints.length;
            // 그림자를 만드는 앞줄을 앞에 모아, 그림자를 그릴 때는 그만큼만 그립니다.
            MEMBERS.sort((a, b) => Number(b.castShadow) - Number(a.castShadow));
            const CASTERS = MEMBERS.filter(({ castShadow }) => castShadow).length;
            const BATCH = createBatch(JOINTS * MEMBERS.length);
            for (const [NAME, PARTS] of groupBy(partsOf(SOURCE), ({ material }) => material)) {
                const GEOMETRY = new THREE.InstancedBufferGeometry().copy(assets.merge(PARTS, { skinned: true }));
                GEOMETRY.instanceCount = MEMBERS.length;
                const MESH = addMesh(BATCH, GEOMETRY, drawAsCrowd(materials.create(NAME, NONE), JOINTS));
                MESH.castShadow = CASTERS > 0;
                MESH.customDepthMaterial = this.#depthMaterial(JOINTS);
                MESH.onBeforeShadow = () => (GEOMETRY.instanceCount = CASTERS);
                MESH.onAfterShadow = () => (GEOMETRY.instanceCount = MEMBERS.length);
            }
            this.group.add(BATCH.root);
            MEMBERS.forEach((member, i) => {
                const BONES = BATCH.bones.slice(i * JOINTS, (i + 1) * JOINTS);
                member.actor = new CharacterRig(SOURCE, BONES, SOLES.hero);
                member.actor.root.scale.setScalar(member.scale);
                turn(0, member.heading, 0, member.actor.root.quaternion);
            });
        }
    }

    #depthMaterial(joints) {
        this.depth ??= drawAsCrowd(new THREE.MeshDepthMaterial(), joints);
        return this.depth;
    }

    reset() {
        this.members.forEach(({ actor }) => actor.reset());
    }

    /** @param {number} t 행진을 시작한 뒤의 시간(초) */
    tick(t, dt) {
        for (const { actor, position, number } of this.members) {
            const WALK = t * 4.4 + number * 1.7;
            const STRIDE = Math.sin(WALK) * 20;
            // 세 명 중 한 명은 검을 치켜듭니다.
            const RAISED = number % 3 === 0;
            actor.root.position.fromArray(position);
            actor.root.position.z -= t * CROWD_PACE;
            this.#writer
                .offset(0, Math.abs(Math.cos(WALK)) * 0.045)
                .set('body', 4)
                .set('torso', 3, STRIDE * 0.25)
                .set('head', -3, Math.sin(number * 3.1 + t * 0.5) * 9)
                .set('armR', ...(RAISED ? [-158 + Math.sin(WALK) * 6, 0, 10] : [-24 - STRIDE * 0.4, 10, 12]))
                .set('armL', -10 + STRIDE * 0.9, -6, -12)
                .set('weapon', RAISED ? 176 : 118)
                .set('legR', STRIDE, 0, 3)
                .set('legL', -STRIDE, 0, -3)
                .set('cape', 14 + Math.sin(WALK * 0.7) * 5);
            this.#writer.speed = 30;
            actor.apply(this.#writer, dt);
        }
    }
}
