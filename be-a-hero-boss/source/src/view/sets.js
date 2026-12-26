// 움직이지 않는 배경 묶음입니다. 단색 부품은 색이 달라도 한 덩어리로 합쳐 그립니다.
import * as THREE from 'three';
import { RigidBatch } from '../../vendor/gamekit/three-kit.js';
import { GLOW_LIMIT, groupBy } from './assets.js';
import { dark } from './cast.js';
import { FULLY_SHOWN, createGlowMaterial, createRevealDepthMaterial, createWorldMaterial } from './materials.js';
import { matrixOf, noise } from './space.js';

const STATUE_STONE = 'StatueStone';

const read = (list) => list.map(([mesh, material, matrix]) => ({ mesh, material, matrix: matrixOf(matrix) }));

export class SetBuilder {
    #none = dark();

    constructor(assets, materials) {
        this.assets = assets;
        this.materials = materials;
        this.world = createWorldMaterial();
        this.glow = createGlowMaterial(GLOW_LIMIT);
    }

    /** @param {{ value: number }} [reveal] 주면 석상의 돌이 이 높이까지만 보입니다. */
    build(list, reveal) {
        const GROUP = new THREE.Group();
        const KINDS = groupBy(read(list), ({ material }) => this.assets.models.materials[material].kind);
        if (KINDS.has('plain')) {
            const MESH = new THREE.Mesh(this.assets.merge(KINDS.get('plain')), this.world);
            MESH.castShadow = MESH.receiveShadow = true;
            GROUP.add(MESH);
        }
        if (KINDS.has('glow')) {
            GROUP.add(new THREE.Mesh(this.assets.merge(KINDS.get('glow')), this.glow));
        }
        if (KINDS.has('surface')) {
            GROUP.add(this.#buildWorn(KINDS.get('surface'), reveal));
        }
        return GROUP;
    }

    /** 닳은 재질의 무늬는 부품 저마다의 좌표를 따르므로, 부품을 뼈 하나씩에 붙여 재질별로 그립니다. */
    #buildWorn(parts, reveal) {
        const BATCH = new RigidBatch(THREE);
        const PARTS = parts.map(({ mesh, material, matrix }) => {
            const JOINT = BATCH.add();
            const BONE = BATCH.bone(JOINT);
            BONE.matrixAutoUpdate = false;
            BONE.matrix.copy(matrix);
            BONE.matrixWorldNeedsUpdate = true;
            return { mesh, material, joint: JOINT };
        });
        for (const [NAME, GROUP] of groupBy(PARTS, ({ material }) => material)) {
            const GEOMETRY = this.assets.merge(GROUP, { skinned: true });
            const RISING = NAME === STATUE_STONE ? reveal : undefined;
            const MESH = BATCH.mesh(GEOMETRY, this.materials.create(NAME, this.#none, RISING));
            MESH.castShadow = MESH.receiveShadow = true;
            if (RISING) {
                MESH.customDepthMaterial = createRevealDepthMaterial(RISING);
            }
        }
        return BATCH.root;
    }
}

/** 불타는 집의 불길. 저마다 다르게 일렁입니다. */
export class Fires {
    constructor(builder, { flames }) {
        this.group = new THREE.Group();
        this.flames = flames.map(({ place, parts }) => {
            const FLAME = new THREE.Group();
            matrixOf(place).decompose(FLAME.position, FLAME.quaternion, FLAME.scale);
            FLAME.add(builder.build(parts));
            this.group.add(FLAME);
            return { node: FLAME, scale: FLAME.scale.clone() };
        });
    }

    tick(time) {
        this.flames.forEach(({ node, scale }, i) => {
            const WIDE = 1 + 0.12 * Math.sin(time * 9 + i * 2);
            const TALL = 0.85 + 0.4 * wave(time * 3.2, i);
            node.scale.set(scale.x * WIDE, scale.y * TALL, scale.z);
        });
    }
}

/** 시간에 따라 부드럽게 이어지는 난수(0~1) */
function wave(t, seed) {
    const FROM = Math.floor(t);
    const BLEND = t - FROM;
    const at = (n) => noise(n + seed * 57);
    return at(FROM) + (at(FROM + 1) - at(FROM)) * BLEND * BLEND * (3 - 2 * BLEND);
}

export class Statue {
    reveal = { value: FULLY_SHOWN };

    constructor(builder, list) {
        this.group = builder.build(list, this.reveal);
    }
}
