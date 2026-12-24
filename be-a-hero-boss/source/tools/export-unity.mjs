// Unity 보스전 장면(YAML)을 읽어 assets/에 웹용 모델·재질·텍스처를 만듭니다. 원본은 읽기만 합니다.
// 사용법: node tools/export-unity.mjs <Unity 프로젝트의 Assets/Bearo 폴더>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as THREE from 'three';

const SOURCE = process.argv[2];
const OUT = path.resolve(import.meta.dirname, '../assets');
if (!SOURCE || !fs.existsSync(path.join(SOURCE, 'Scenes/BossArena.unity'))) {
    console.error('사용법: node tools/export-unity.mjs <Assets/Bearo 폴더>');
    process.exit(1);
}
const GENERATED = path.join(SOURCE, 'Generated');
const RIGS = { Hero: 'hero', 'Ashen Warden': 'boss' };
const TEXTURES = ['MetalDetail', 'LeatherDetail', 'ClothDetail', 'MetalSlope', 'LeatherSlope', 'ClothSlope'];

const read = (file) => fs.readFileSync(path.join(SOURCE, file), 'utf8').replaceAll('\r', '');
const field = (text, key) => new RegExp(`  ${key}: (.*)`).exec(text)?.[1];
const reference = (text, key) => new RegExp(`  ${key}: \\{fileID: (-?\\d+)`).exec(text)?.[1];
const numbers = (text) => [...text.matchAll(/[xyzwrgba]: (-?[\d.e+-]+)/g)].map((m) => Number(m[1]));

// Unity는 왼손, three.js는 오른손 좌표계라 z를 뒤집습니다.
const MIRROR = new THREE.Matrix4().makeScale(1, 1, -1);

function guids(suffix) {
    const FOUND = new Map();
    for (const FILE of fs.readdirSync(GENERATED).filter((name) => name.endsWith(`${suffix}.meta`))) {
        const GUID = /guid: (\w+)/.exec(fs.readFileSync(path.join(GENERATED, FILE), 'utf8'))[1];
        FOUND.set(GUID, FILE.slice(0, -suffix.length - 5));
    }
    return FOUND;
}

function readMeshes() {
    // 164 MB라 latin1 문자열로 한 번만 읽고 필요한 메시만 잘라 씁니다.
    const TEXT = fs.readFileSync(path.join(GENERATED, 'Meshes.asset'), 'latin1');
    const STARTS = [...TEXT.matchAll(/--- !u!43 &(-?\d+)/g)];
    const AT = new Map(STARTS.map((m, i) => [m[1], [m.index, STARTS[i + 1]?.index ?? TEXT.length]]));
    return (id) => {
        const PART = TEXT.slice(...AT.get(id));
        const COUNT = Number(field(PART, 'm_VertexCount'));
        const WIDE = field(PART, 'm_IndexFormat').trim() === '1';
        const INDEX_BYTES = Buffer.from(field(PART, 'm_IndexBuffer').trim(), 'hex');
        const DATA = Buffer.from(field(PART, '_typelessdata').trim(), 'hex');
        const CHANNELS = [...PART.matchAll(/- stream: (\d+)\s+offset: (\d+)\s+format: (\d+)\s+dimension: (\d+)/g)].map(
            (m) => m.slice(1).map(Number),
        );
        if ((PART.match(/indexCount/g) ?? []).length !== 1) {
            throw new Error(`${id}: submesh가 하나가 아닙니다`);
        }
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
        const INDEX = [];
        for (let i = 0; i < INDEX_BYTES.length; i += WIDE ? 4 : 2) {
            INDEX.push(WIDE ? INDEX_BYTES.readUInt32LE(i) : INDEX_BYTES.readUInt16LE(i));
        }
        return { count: COUNT, position: pick(0, 3), normal: pick(1, 3), color: pick(3, 4), index: INDEX };
    };
}

function readMaterial(name) {
    const TEXT = read(`Generated/${name}.mat`);
    const FLOATS = Object.fromEntries(
        [...TEXT.matchAll(/ {4}- _(\w+): (-?[\d.e+-]+)$/gm)].map((m) => [m[1], Number(m[2])]),
    );
    const COLORS = Object.fromEntries(
        [...TEXT.matchAll(/ {4}- _(\w+): (\{r.*\})/g)].map((m) => [m[1], numbers(m[2]).slice(0, 3)]),
    );
    const DETAIL = /- _Detail:\s+m_Texture: \{fileID: \d+, guid: (\w+)/.exec(TEXT)?.[1];
    return { floats: FLOATS, colors: COLORS, detail: DETAIL };
}

function readScene() {
    const OBJECTS = new Map();
    for (const TEXT of read('Scenes/BossArena.unity').split('--- !u!').slice(1)) {
        const [, TYPE, ID] = /^(\d+) &(-?\d+)/.exec(TEXT);
        OBJECTS.set(ID, { type: Number(TYPE), text: TEXT });
    }
    const NODES = new Map();
    for (const [ID, { type: TYPE, text: TEXT }] of OBJECTS) {
        if (TYPE !== 4) {
            continue;
        }
        const OWNER = reference(TEXT, 'm_GameObject');
        const LOCAL = new THREE.Matrix4().compose(
            new THREE.Vector3(...numbers(field(TEXT, 'm_LocalPosition'))),
            new THREE.Quaternion(...numbers(field(TEXT, 'm_LocalRotation'))),
            new THREE.Vector3(...numbers(field(TEXT, 'm_LocalScale'))),
        );
        NODES.set(ID, {
            name: field(OBJECTS.get(OWNER).text, 'm_Name'),
            owner: OWNER,
            father: reference(TEXT, 'm_Father'),
            local: LOCAL,
        });
    }
    const BY_OWNER = new Map([...NODES.values()].map((node) => [node.owner, node]));
    for (const { type: TYPE, text: TEXT } of OBJECTS.values()) {
        const NODE = BY_OWNER.get(reference(TEXT, 'm_GameObject'));
        if (TYPE === 33) {
            NODE.mesh = reference(TEXT, 'm_Mesh');
        } else if (TYPE === 23) {
            NODE.materials = [...TEXT.matchAll(/ {2}- \{fileID: \d+, guid: (\w+)/g)].map((m) => m[1]);
        } else if (TYPE === 108) {
            NODE.light = TEXT;
        }
    }
    const world = (node) =>
        node.father === '0' ? node.local.clone() : world(NODES.get(node.father)).multiply(node.local);
    const root = (node) => (node.father === '0' ? node : root(NODES.get(node.father)));
    return { nodes: [...NODES.values()], parent: (node) => NODES.get(node.father), world, root };
}

/** 재질 하나로 그릴 정점·인덱스를 모읍니다. */
class Batch {
    position = [];
    normal = [];
    color = [];
    joint = [];
    index = [];

    add(mesh, matrix, joint, tint) {
        const BASE = this.position.length / 3;
        const PLACE = new THREE.Matrix4().multiplyMatrices(MIRROR, matrix);
        const TURN = new THREE.Matrix3().getNormalMatrix(PLACE);
        const V = new THREE.Vector3();
        for (let i = 0; i < mesh.count; i++) {
            V.fromArray(mesh.position, i * 3).applyMatrix4(PLACE);
            this.position.push(V.x, V.y, V.z);
            V.fromArray(mesh.normal, i * 3)
                .applyMatrix3(TURN)
                .normalize();
            this.normal.push(V.x, V.y, V.z);
            this.color.push(...(tint ?? mesh.color.subarray(i * 4, i * 4 + 4)));
            this.joint.push(joint);
        }
        for (let i = 0; i < mesh.index.length; i += 3) {
            this.index.push(BASE + mesh.index[i], BASE + mesh.index[i + 2], BASE + mesh.index[i + 1]);
        }
    }
}

const CHUNKS = [];
let binaryLength = 0;
function append(array) {
    const BYTES = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    const AT = binaryLength;
    const PADDED = Buffer.alloc(Math.ceil(BYTES.length / 4) * 4);
    BYTES.copy(PADDED);
    CHUNKS.push(PADDED);
    binaryLength += PADDED.length;
    return AT;
}
function store(batch) {
    const COUNT = batch.position.length / 3;
    const NORMAL = new Int16Array(COUNT * 4);
    for (let i = 0; i < COUNT; i++) {
        for (let k = 0; k < 3; k++) {
            NORMAL[i * 4 + k] = Math.round(batch.normal[i * 3 + k] * 32767);
        }
    }
    const WIDE = COUNT > 65535;
    return {
        vertices: COUNT,
        indices: batch.index.length,
        wide: WIDE,
        position: append(new Float32Array(batch.position)),
        normal: append(NORMAL),
        color: append(Uint8Array.from(batch.color, (v) => Math.round(Math.min(1, Math.max(0, v)) * 255))),
        joint: append(Uint8Array.from(batch.joint)),
        index: append(WIDE ? new Uint32Array(batch.index) : new Uint16Array(batch.index)),
    };
}

function png(width, height, channels, pixels) {
    const chunk = (type, data) => {
        const OUTPUT = Buffer.alloc(data.length + 12);
        OUTPUT.writeUInt32BE(data.length, 0);
        OUTPUT.write(type, 4, 'latin1');
        data.copy(OUTPUT, 8);
        OUTPUT.writeUInt32BE(zlib.crc32(OUTPUT.subarray(4, data.length + 8)), data.length + 8);
        return OUTPUT;
    };
    const HEADER = Buffer.alloc(13);
    HEADER.writeUInt32BE(width, 0);
    HEADER.writeUInt32BE(height, 4);
    HEADER.set([8, channels === 4 ? 6 : 2, 0, 0, 0], 8);
    // 필터 1(왼쪽 화소와의 차이)로 압축률을 높입니다.
    const STRIDE = width * channels;
    const RAW = Buffer.alloc((STRIDE + 1) * height);
    for (let y = 0; y < height; y++) {
        const ROW = y * (STRIDE + 1);
        RAW[ROW] = 1;
        for (let x = 0; x < STRIDE; x++) {
            const LEFT = x < channels ? 0 : pixels[y * STRIDE + x - channels];
            RAW[ROW + 1 + x] = pixels[y * STRIDE + x] - LEFT;
        }
    }
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', HEADER),
        chunk('IDAT', zlib.deflateSync(RAW, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

function exportTextures() {
    for (const NAME of TEXTURES) {
        const TEXT = fs.readFileSync(path.join(GENERATED, `${NAME}.asset`), 'latin1');
        const WIDTH = Number(field(TEXT, 'm_Width'));
        const HEIGHT = Number(field(TEXT, 'm_Height'));
        if (field(TEXT, 'm_TextureFormat').trim() !== '4') {
            throw new Error(`${NAME}: RGBA32가 아닙니다`);
        }
        const DATA = Buffer.from(field(TEXT, '_typelessdata').slice(0, WIDTH * HEIGHT * 8), 'hex');
        const SLOPE = NAME.endsWith('Slope');
        let pixels = DATA;
        if (SLOPE) {
            pixels = Buffer.alloc(WIDTH * HEIGHT * 3);
            for (let i = 0; i < WIDTH * HEIGHT; i++) {
                pixels[i * 3] = DATA[i * 4];
                pixels[i * 3 + 1] = DATA[i * 4 + 1];
            }
        }
        const FILE = png(WIDTH, HEIGHT, SLOPE ? 3 : 4, pixels);
        fs.writeFileSync(path.join(OUT, `${NAME}.png`), FILE);
        console.log(`${NAME}.png ${WIDTH}x${HEIGHT} ${(FILE.length / 1024).toFixed(0)} KB`);
    }
}

function describeMaterial(name, textureNames) {
    const { floats: F, colors: C, detail: DETAIL } = readMaterial(name);
    if (!('Rim' in F)) {
        return { lit: true, base: C.BaseColor, metallic: F.Metallic, smoothness: F.Smoothness };
    }
    return {
        base: C.BaseColor,
        deep: C.DeepColor,
        stainColor: C.StainColor,
        edgeColor: C.EdgeColor,
        mossColor: C.MossColor,
        stain: F.Stain,
        edge: F.Edge,
        metallic: F.Metallic,
        smoothness: F.Smoothness,
        scale: F.Scale,
        bump: F.Bump,
        rim: F.Rim,
        sway: F.Sway,
        surface: textureNames.get(DETAIL)?.replace('Detail', '') ?? null,
    };
}

function exportRig(scene, readMesh, materialNames, rootName) {
    const ROOT = scene.nodes.find((node) => node.father === '0' && node.name === rootName);
    const OWN = scene.nodes.filter((node) => node !== ROOT && scene.root(node) === ROOT);
    const JOINTS = OWN.filter((node) => !node.mesh && !node.light);
    const depth = (node) => (node === ROOT ? 0 : 1 + depth(scene.parent(node)));
    JOINTS.sort((a, b) => depth(a) - depth(b));
    const BATCHES = new Map();
    for (const NODE of OWN.filter((node) => node.mesh)) {
        const NAME = materialNames.get(NODE.materials[0]);
        const JOINT = JOINTS.indexOf(scene.parent(NODE));
        const E = NODE.local.elements;
        // 재질 무늬가 메시 좌표를 쓰므로 관절과 메시의 좌표가 같아야 합니다.
        const SAME = Math.hypot(E[12], E[13], E[14]) < 1e-5 && E[0] + E[5] + E[10] > 2.99999;
        if (JOINT < 0 || !SAME) {
            throw new Error(`${rootName}/${NODE.name}: 관절 원점에 붙은 메시만 지원합니다`);
        }
        if (!BATCHES.has(NAME)) {
            BATCHES.set(NAME, new Batch());
        }
        BATCHES.get(NAME).add(readMesh(NODE.mesh), NODE.local, JOINT);
    }
    const describeJoint = (node) => {
        const POSITION = new THREE.Vector3();
        const TURN = new THREE.Quaternion();
        node.local.decompose(POSITION, TURN, new THREE.Vector3());
        return {
            name: node.name,
            parent: JOINTS.indexOf(scene.parent(node)),
            position: [POSITION.x, POSITION.y, -POSITION.z],
        };
    };
    return {
        joints: JOINTS.map(describeJoint),
        meshes: [...BATCHES].map(([name, batch]) => ({ material: name, ...store(batch) })),
    };
}

function exportStatics(scene, readMesh, materialNames) {
    // 배경은 모두 단색 재질이라 색을 정점에 구워 한 번에 그립니다. 불꽃만 따로 빛납니다.
    const GROUPS = { world: new Batch(), flame: new Batch() };
    const LINEAR = new THREE.Color();
    for (const NODE of scene.nodes.filter((node) => node.mesh && scene.root(node).name === 'World')) {
        const NAME = materialNames.get(NODE.materials[0]);
        const { floats: F, colors: C } = readMaterial(NAME);
        LINEAR.setRGB(...C.BaseColor, THREE.SRGBColorSpace);
        // rgb는 제곱근으로 눌러 8비트에서 어두운 색이 뭉개지지 않게 합니다. a는 금속성입니다.
        const TINT = [Math.sqrt(LINEAR.r), Math.sqrt(LINEAR.g), Math.sqrt(LINEAR.b), F.Metallic];
        GROUPS[NAME === 'Flame' ? 'flame' : 'world'].add(readMesh(NODE.mesh), scene.world(NODE), 0, TINT);
    }
    return Object.fromEntries(Object.entries(GROUPS).map(([name, batch]) => [name, store(batch)]));
}

function exportLight(scene, node) {
    const POSITION = new THREE.Vector3().setFromMatrixPosition(scene.world(node));
    const FORWARD = new THREE.Vector3(0, 0, 1).transformDirection(scene.world(node));
    const LOCAL = new THREE.Vector3().setFromMatrixPosition(node.local);
    return {
        name: node.name,
        point: field(node.light, 'm_Type') === '2',
        color: numbers(field(node.light, 'm_Color')).slice(0, 3),
        intensity: Number(field(node.light, 'm_Intensity')),
        range: Number(field(node.light, 'm_Range')),
        position: [POSITION.x, POSITION.y, -POSITION.z],
        local: [LOCAL.x, LOCAL.y, -LOCAL.z],
        forward: [FORWARD.x, FORWARD.y, -FORWARD.z],
    };
}

function main() {
    const MATERIAL_NAMES = guids('.mat');
    const TEXTURE_NAMES = guids('.asset');
    const readMesh = readMeshes();
    const SCENE = readScene();
    const RESULT = { rigs: {}, statics: {}, materials: {}, lights: [] };
    for (const [ROOT_NAME, KEY] of Object.entries(RIGS)) {
        const RIG = exportRig(SCENE, readMesh, MATERIAL_NAMES, ROOT_NAME);
        RESULT.rigs[KEY] = RIG;
        for (const { material: NAME } of RIG.meshes) {
            RESULT.materials[NAME] = describeMaterial(NAME, TEXTURE_NAMES);
        }
    }
    RESULT.statics = exportStatics(SCENE, readMesh, MATERIAL_NAMES);
    RESULT.lights = SCENE.nodes.filter((node) => node.light).map((node) => exportLight(SCENE, node));

    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'models.bin'), Buffer.concat(CHUNKS));
    fs.writeFileSync(path.join(OUT, 'models.json'), `${JSON.stringify(RESULT)}\n`);
    console.log(`models.bin ${(binaryLength / 1048576).toFixed(2)} MB`);
    exportTextures();
}

main();
