// Unity 장면(YAML), 메시, 재질을 읽습니다. 원본은 읽기만 합니다.
// Unity는 왼손, three.js는 오른손 좌표계라 여기서 z를 뒤집어 돌려줍니다.
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

const TYPES = { gameObject: 1, transform: 4, renderer: 23, filter: 33, light: 108 };
const MIRROR = new THREE.Matrix4().makeScale(1, 1, -1);

export const field = (text, key) => new RegExp(`  ${key}: (.*)`).exec(text)?.[1].trim();
const reference = (text, key) => new RegExp(`  ${key}: \\{fileID: (-?\\d+)`).exec(text)?.[1];
export const numbers = (text) => [...text.matchAll(/[xyzwrgba]: (-?[\d.e+-]+)/g)].map((m) => Number(m[1]));
const mirrored = (matrix) => MIRROR.clone().multiply(matrix).multiply(MIRROR);

/** Generated 폴더에서 .meta의 guid로 파일 이름을 찾는 표를 만듭니다. */
export function guids(folder, suffix) {
    const FOUND = new Map();
    for (const FILE of fs.readdirSync(folder).filter((name) => name.endsWith(`${suffix}.meta`))) {
        const GUID = /guid: (\w+)/.exec(fs.readFileSync(path.join(folder, FILE), 'utf8'))[1];
        FOUND.set(GUID, FILE.slice(0, -suffix.length - 5));
    }
    return FOUND;
}

export function openMeshes(file) {
    // 164 MB라 latin1 문자열로 한 번만 읽고 필요한 메시만 잘라 씁니다.
    const TEXT = fs.readFileSync(file, 'latin1');
    const STARTS = [...TEXT.matchAll(/--- !u!43 &(-?\d+)/g)];
    const AT = new Map(STARTS.map((m, i) => [m[1], [m.index, STARTS[i + 1]?.index ?? TEXT.length]]));
    return (id) => {
        const PART = TEXT.slice(...AT.get(id));
        const COUNT = Number(field(PART, 'm_VertexCount'));
        const WIDE = field(PART, 'm_IndexFormat') === '1';
        const INDEX_BYTES = Buffer.from(field(PART, 'm_IndexBuffer'), 'hex');
        const DATA = Buffer.from(field(PART, '_typelessdata'), 'hex');
        const CHANNELS = [...PART.matchAll(/- stream: (\d+)\s+offset: (\d+)\s+format: (\d+)\s+dimension: (\d+)/g)].map(
            (m) => m.slice(1).map(Number),
        );
        const STRIDE = DATA.length / COUNT;
        const pick = (channel, size) => {
            const [STREAM, OFFSET, FORMAT, DIMENSION] = CHANNELS[channel] ?? [];
            if (!DIMENSION) {
                return null;
            }
            if (STREAM !== 0 || DIMENSION < size || (FORMAT !== 0 && FORMAT !== 2) || !Number.isInteger(STRIDE)) {
                throw new Error(`${id}: 지원하지 않는 정점 형식`);
            }
            const OUTPUT = new Float32Array(COUNT * size);
            for (let i = 0; i < COUNT; i++) {
                const BASE = i * STRIDE + OFFSET;
                for (let k = 0; k < size; k++) {
                    OUTPUT[i * size + k] = FORMAT === 0 ? DATA.readFloatLE(BASE + k * 4) : DATA[BASE + k] / 255;
                }
            }
            return OUTPUT;
        };
        const [POSITION, NORMAL, COLOR] = [pick(0, 3), pick(1, 3), pick(3, 4)];
        const BYTES = WIDE ? 4 : 2;
        const SUBMESHES = [
            ...PART.matchAll(/firstByte: (\d+)\s+indexCount: (\d+)\s+topology: (\d+)\s+baseVertex: (\d+)/g),
        ].map((m) => m.slice(1).map(Number));
        return SUBMESHES.map(([first, count, topology, base]) => {
            if (topology !== 0) {
                throw new Error(`${id}: 삼각형이 아닌 메시`);
            }
            const INDEX = [];
            for (let i = 0; i < count; i++) {
                const BYTE = first + i * BYTES;
                INDEX.push(base + (WIDE ? INDEX_BYTES.readUInt32LE(BYTE) : INDEX_BYTES.readUInt16LE(BYTE)));
            }
            return compact(INDEX, POSITION, NORMAL, COLOR);
        });
    };
}

/** 쓰는 정점만 남기고 z를 뒤집습니다. 뒤집으면 면의 방향도 반대가 되어 순서를 바꿉니다. */
function compact(index, position, normal, color) {
    const USED = new Map();
    const OUT = { position: [], normal: [], color: color ? [] : null, index: [] };
    const add = (from) => {
        if (!USED.has(from)) {
            USED.set(from, USED.size);
            OUT.position.push(position[from * 3], position[from * 3 + 1], -position[from * 3 + 2]);
            OUT.normal.push(normal[from * 3], normal[from * 3 + 1], -normal[from * 3 + 2]);
            OUT.color?.push(...color.subarray(from * 4, from * 4 + 4));
        }
        return USED.get(from);
    };
    for (let i = 0; i < index.length; i += 3) {
        OUT.index.push(add(index[i]), add(index[i + 2]), add(index[i + 1]));
    }
    return OUT;
}

export function readMaterial(file) {
    const TEXT = fs.readFileSync(file, 'utf8').replaceAll('\r', '');
    const FLOATS = Object.fromEntries(
        [...TEXT.matchAll(/ {4}- _(\w+): (-?[\d.e+-]+)$/gm)].map((m) => [m[1], Number(m[2])]),
    );
    const COLORS = Object.fromEntries(
        [...TEXT.matchAll(/ {4}- _(\w+): (\{r.*\})/g)].map((m) => [m[1], numbers(m[2]).slice(0, 3)]),
    );
    const DETAIL = /- _Detail:\s+m_Texture: \{fileID: \d+, guid: (\w+)/.exec(TEXT)?.[1];
    return { floats: FLOATS, colors: COLORS, detail: DETAIL };
}

/**
 * 장면의 물체를 읽습니다. 노드마다 name, parent, children, local, world, mesh, materials, castShadow, light가 있습니다.
 * @param {(guid: string) => string} materialName
 */
export function readScene(file, materialName) {
    const OBJECTS = new Map();
    const TEXT = fs.readFileSync(file, 'utf8').replaceAll('\r', '');
    for (const PART of TEXT.split('--- !u!').slice(1)) {
        const [, TYPE, ID] = /^(\d+) &(-?\d+)/.exec(PART);
        OBJECTS.set(ID, { type: Number(TYPE), text: PART });
    }
    const NODES = new Map();
    const BY_OWNER = new Map();
    for (const [ID, { type: TYPE, text: PART }] of OBJECTS) {
        if (TYPE !== TYPES.transform) {
            continue;
        }
        const OWNER = reference(PART, 'm_GameObject');
        const LOCAL = new THREE.Matrix4().compose(
            new THREE.Vector3(...numbers(field(PART, 'm_LocalPosition'))),
            new THREE.Quaternion(...numbers(field(PART, 'm_LocalRotation'))),
            new THREE.Vector3(...numbers(field(PART, 'm_LocalScale'))),
        );
        const NAME = field(OBJECTS.get(OWNER).text, 'm_Name');
        const NODE = {
            name: NAME.startsWith('"') ? JSON.parse(NAME) : NAME,
            father: reference(PART, 'm_Father'),
            order: [...PART.matchAll(/^ {2}- \{fileID: (-?\d+)\}/gm)].map((m) => m[1]),
            local: mirrored(LOCAL),
        };
        NODES.set(ID, NODE);
        BY_OWNER.set(OWNER, NODE);
    }
    for (const { type: TYPE, text: PART } of OBJECTS.values()) {
        const NODE = BY_OWNER.get(reference(PART, 'm_GameObject'));
        if (TYPE === TYPES.filter) {
            NODE.mesh = reference(PART, 'm_Mesh');
        } else if (TYPE === TYPES.renderer) {
            NODE.materials = [...PART.matchAll(/ {2}- \{fileID: \d+, guid: (\w+)/g)].map((m) => materialName(m[1]));
            NODE.castShadow = field(PART, 'm_CastShadows') !== '0';
        } else if (TYPE === TYPES.light) {
            NODE.light = PART;
        }
    }
    for (const NODE of NODES.values()) {
        NODE.parent = NODES.get(NODE.father) ?? null;
        // 만든 순서가 뜻을 갖는 물체(무덤, 불꽃, 행렬)가 있어 Unity의 자식 순서를 지킵니다.
        NODE.children = NODE.order.map((id) => NODES.get(id));
    }
    const place = (node, above) => {
        node.world = above ? above.clone().multiply(node.local) : node.local.clone();
        node.children.forEach((child) => place(child, node.world));
    };
    const ROOTS = [...NODES.values()].filter((node) => !node.parent);
    ROOTS.forEach((node) => place(node, null));
    return {
        root(name) {
            const FOUND = ROOTS.find((node) => node.name === name);
            if (!FOUND) {
                throw new Error(`${file}: '${name}'이 없습니다`);
            }
            return FOUND;
        },
    };
}

/** 노드와 그 아래 모든 노드를 앞에서부터 돌려줍니다. */
export const descend = (node) => [node, ...node.children.flatMap(descend)];

export function describeLight(node) {
    const { light: TEXT, world: WORLD } = node;
    const round = (vector) => vector.toArray().map((v) => Number(v.toFixed(4)));
    const number = (key) => Number(field(TEXT, key));
    return {
        name: node.name,
        type: ['spot', 'directional', 'point'][number('m_Type')],
        color: numbers(field(TEXT, 'm_Color')).slice(0, 3),
        intensity: number('m_Intensity'),
        range: number('m_Range'),
        ...(number('m_Type') === 0 ? { angle: number('m_SpotAngle'), innerAngle: number('m_InnerSpotAngle') } : {}),
        position: round(new THREE.Vector3().setFromMatrixPosition(WORLD)),
        local: round(new THREE.Vector3().setFromMatrixPosition(node.local)),
        forward: round(new THREE.Vector3(0, 0, -1).transformDirection(WORLD)),
    };
}
