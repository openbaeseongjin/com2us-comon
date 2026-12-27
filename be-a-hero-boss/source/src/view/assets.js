// 모델과 무늬를 읽어 geometry로 만듭니다. 파일은 tools/export-unity.mjs가 만듭니다.
import * as THREE from 'three';
import { fileUrl } from '../files.js';
import { unfoldNormalInto, unpackShorts } from './codec.js';
import { toLinear } from './space.js';

const SURFACES = ['Metal', 'Leather', 'Cloth'];
const GZIP_MARK = [0x1f, 0x8b];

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

async function loadCompressed(url) {
    const RESPONSE = await fetch(url);
    if (!RESPONSE.ok) {
        throw new Error(`${url}: HTTP ${RESPONSE.status}`);
    }
    const BYTES = new Uint8Array(await RESPONSE.arrayBuffer());
    // 서버가 .gz를 미리 풀어서 보내는 경우도 있습니다.
    if (!GZIP_MARK.every((byte, i) => BYTES[i] === byte)) {
        return BYTES;
    }
    const PLAIN = new Blob([BYTES]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(PLAIN).arrayBuffer());
}

export async function loadAssets() {
    const [BINARY, JSON_BYTES, KNIGHT, WARDEN, ...TEXTURES] = await Promise.all([
        loadCompressed(fileUrl('assets/models.bin.gz')),
        loadCompressed(fileUrl('assets/models.json.gz')),
        loadCompressed(fileUrl('assets/knight.json.gz')),
        loadCompressed(fileUrl('assets/warden.json.gz')),
        ...SURFACES.flatMap((name) => [
            loadTexture(fileUrl(`assets/${name}Detail.png`)),
            loadTexture(fileUrl(`assets/${name}Slope.png`)),
        ]),
    ]);
    const MAPS = Object.fromEntries(
        SURFACES.map((name, i) => [name, { detail: TEXTURES[i * 2], slope: TEXTURES[i * 2 + 1] }]),
    );
    const parse = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
    const assets = new Assets(parse(JSON_BYTES), BINARY, MAPS);
    assets.motion = { hero: parse(KNIGHT).models, boss: parse(WARDEN).models };
    return assets;
}

/**
 * 모델 부품 하나. joint는 이 부품이 붙은 관절이나 물체의 번호, matrix는 놓이는 자리입니다.
 * @typedef {{ mesh: number, material: string, joint?: number, matrix?: THREE.Matrix4 }} Part
 */

export class Assets {
    #opened = new Map();

    constructor(models, binary, maps) {
        this.models = models;
        this.binary = binary;
        this.maps = maps;
    }

    #open(id) {
        if (!this.#opened.has(id)) {
            this.#opened.set(id, this.#decode(this.models.meshes[id]));
        }
        return this.#opened.get(id);
    }

    #decode({ vertices, indices, low, size, position, normal, color, index }) {
        const read = (from, count, stride) =>
            unpackShorts(this.binary.subarray(from, from + count * stride * 2), stride);
        const PLACES = read(position, vertices, 3);
        const FOLDED = read(normal, vertices, 2);
        const POSITIONS = new Float32Array(vertices * 3);
        const NORMALS = new Float32Array(vertices * 3);
        for (let i = 0; i < POSITIONS.length; i++) {
            POSITIONS[i] = (PLACES[i] / 65535) * size + low[i % 3];
        }
        for (let i = 0; i < vertices; i++) {
            const [U, V] = [FOLDED[i * 2], FOLDED[i * 2 + 1]].map((value) => (value / 65535) * 2 - 1);
            unfoldNormalInto(NORMALS, i * 3, U, V);
        }
        return {
            positions: POSITIONS,
            normals: NORMALS,
            colors: color === null ? null : read(color, vertices, 4),
            indices: read(index, indices, 1),
        };
    }

    /** 읽는 동안만 필요한 중간 자료를 버립니다. */
    release() {
        this.#opened.clear();
        this.binary = null;
    }

    /**
     * 부품들을 geometry 하나로 합칩니다. 정점마다 재질 값을 담으므로 단색 부품은 색이 달라도 한 번에 그립니다.
     * @param {Part[]} parts
     * @param {{ skinned?: boolean }} options skinned면 matrix를 적용하지 않고 joint 번호를 적습니다.
     */
    merge(parts, { skinned = false } = {}) {
        const OPENED = parts.map(({ mesh }) => this.#open(mesh));
        const VERTICES = OPENED.reduce((sum, { positions }) => sum + positions.length / 3, 0);
        const INDEX_COUNT = OPENED.reduce((sum, { indices }) => sum + indices.length, 0);
        const POSITIONS = new Float32Array(VERTICES * 3);
        // 네 번째 칸에는 매끈함을 담습니다.
        const NORMALS = new Int16Array(VERTICES * 4);
        const COLORS = new Uint8Array(VERTICES * 4);
        const INDICES = new (VERTICES > 65535 ? Uint32Array : Uint16Array)(INDEX_COUNT);
        const JOINTS = skinned ? new Uint8Array(VERTICES * 4) : null;
        const [POINT, NORMAL_MATRIX] = [new THREE.Vector3(), new THREE.Matrix3()];
        let [vertex, index] = [0, 0];
        parts.forEach(({ material, matrix, joint = 0 }, k) => {
            const { positions, normals, indices } = OPENED[k];
            const VALUES = this.models.materials[material];
            // 정점마다의 얼룩은 닳은 재질만 씁니다.
            const colors = VALUES.kind === 'surface' ? OPENED[k].colors : null;
            const COUNT = positions.length / 3;
            const PLACED = skinned ? null : matrix;
            if (PLACED) {
                NORMAL_MATRIX.getNormalMatrix(PLACED);
            }
            const FLAT = colors ? null : flatColor(VALUES);
            const GLOSS = Math.round((VALUES.smoothness ?? 0) * 32767);
            for (let i = 0; i < COUNT; i++) {
                const AT = vertex + i;
                POINT.fromArray(positions, i * 3);
                (PLACED ? POINT.applyMatrix4(PLACED) : POINT).toArray(POSITIONS, AT * 3);
                POINT.fromArray(normals, i * 3);
                if (PLACED) {
                    POINT.applyMatrix3(NORMAL_MATRIX).normalize();
                }
                NORMALS[AT * 4] = Math.round(POINT.x * 32767);
                NORMALS[AT * 4 + 1] = Math.round(POINT.y * 32767);
                NORMALS[AT * 4 + 2] = Math.round(POINT.z * 32767);
                NORMALS[AT * 4 + 3] = GLOSS;
                for (let c = 0; c < 4; c++) {
                    COLORS[AT * 4 + c] = colors ? colors[i * 4 + c] : FLAT[c];
                }
                if (JOINTS) {
                    JOINTS[AT * 4] = joint;
                }
            }
            for (const VALUE of indices) {
                INDICES[index++] = vertex + VALUE;
            }
            vertex += COUNT;
        });
        const GEOMETRY = new THREE.BufferGeometry();
        const PACKED = new THREE.InterleavedBuffer(NORMALS, 4);
        GEOMETRY.setAttribute('position', new THREE.BufferAttribute(POSITIONS, 3));
        GEOMETRY.setAttribute('normal', new THREE.InterleavedBufferAttribute(PACKED, 3, 0, true));
        GEOMETRY.setAttribute('gloss', new THREE.InterleavedBufferAttribute(PACKED, 1, 3, true));
        GEOMETRY.setAttribute('surface', new THREE.BufferAttribute(COLORS, 4, true));
        GEOMETRY.setIndex(new THREE.BufferAttribute(INDICES, 1));
        if (JOINTS) {
            addSkin(GEOMETRY, JOINTS);
        }
        return GEOMETRY;
    }
}

/** 단색 재질의 정점 색. rgb는 선형 색의 제곱근, a는 금속성입니다. */
function flatColor({ kind, base, color, metallic = 0 }) {
    if (kind === 'glow') {
        // 1보다 밝은 색은 가장 밝은 값으로 나눠 담고, 나눈 값은 재질이 곱합니다.
        return [...color.map((channel) => Math.sqrt(channel / GLOW_LIMIT)), 1].map((v) => Math.round(v * 255));
    }
    return [...base.map((channel) => Math.sqrt(toLinear(channel))), metallic].map((v) => Math.round(v * 255));
}
/** 빛나는 재질에서 가장 밝은 색(4.5)보다 큰 값 */
export const GLOW_LIMIT = 5;

function addSkin(geometry, joints) {
    const WEIGHTS = new Uint8Array(joints.length);
    for (let i = 0; i < WEIGHTS.length; i += 4) {
        WEIGHTS[i] = 255;
    }
    geometry.setAttribute('skinIndex', new THREE.BufferAttribute(joints, 4));
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(WEIGHTS, 4, true));
}

/** 같은 열쇠끼리 순서대로 모읍니다. */
export function groupBy(items, keyOf) {
    const GROUPS = new Map();
    for (const ITEM of items) {
        const KEY = keyOf(ITEM);
        if (!GROUPS.has(KEY)) {
            GROUPS.set(KEY, []);
        }
        GROUPS.get(KEY).push(ITEM);
    }
    return GROUPS;
}
