// Unity 장면을 읽어 assets/에 웹용 모델·재질·텍스처를 만듭니다. 원본은 읽기만 합니다.
// 사용법: node tools/export-unity.mjs <Unity 프로젝트의 Assets/Bearo 폴더>
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as THREE from 'three';
import { foldNormal, packShorts } from '../src/view/codec.js';
import { descend, describeLight, field, guids, openMeshes, readMaterial, readScene } from './unity-scene.mjs';

const SOURCE = process.argv[2];
const OUT = path.resolve(import.meta.dirname, '../assets');
if (!SOURCE || !fs.existsSync(path.join(SOURCE, 'Scenes/Village.unity'))) {
    console.error('사용법: node tools/export-unity.mjs <Assets/Bearo 폴더>');
    process.exit(1);
}
const GENERATED = path.join(SOURCE, 'Generated');
const TEXTURES = ['MetalDetail', 'LeatherDetail', 'ClothDetail', 'MetalSlope', 'LeatherSlope', 'ClothSlope'];

const MATERIAL_NAMES = guids(GENERATED, '.mat');
const TEXTURE_NAMES = guids(GENERATED, '.asset');
const readMesh = openMeshes(path.join(GENERATED, 'Meshes.asset'));
const RESULT = { meshes: [], materials: {}, rigs: {}, sets: {}, lights: {} };

// ------------------------------------------------------------ 이진 파일

const CHUNKS = [];
let binaryLength = 0;
function append(bytes) {
    const AT = binaryLength;
    CHUNKS.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    binaryLength += bytes.byteLength;
    return AT;
}

const round = (v, digits = 5) => Number(v.toFixed(digits));

function storeMesh({ position: POSITION, normal: NORMAL, color: COLOR, index: INDEX }) {
    const COUNT = POSITION.length / 3;
    const LOW = [Infinity, Infinity, Infinity];
    const HIGH = [-Infinity, -Infinity, -Infinity];
    POSITION.forEach((v, i) => {
        LOW[i % 3] = Math.min(LOW[i % 3], v);
        HIGH[i % 3] = Math.max(HIGH[i % 3], v);
    });
    // 세 축이 같은 눈금을 쓰면 작은 물체도 0.1mm보다 곱게 남습니다.
    const SIZE = Math.max(...HIGH.map((v, k) => v - LOW[k]), 1e-6);
    const PLACES = Uint16Array.from(POSITION, (v, i) => Math.round(((v - LOW[i % 3]) / SIZE) * 65535));
    const FOLDED = new Uint16Array(COUNT * 2);
    for (let i = 0; i < COUNT; i++) {
        const [U, V] = foldNormal(NORMAL[i * 3], NORMAL[i * 3 + 1], NORMAL[i * 3 + 2]);
        FOLDED[i * 2] = Math.round((U * 0.5 + 0.5) * 65535);
        FOLDED[i * 2 + 1] = Math.round((V * 0.5 + 0.5) * 65535);
    }
    return {
        vertices: COUNT,
        indices: INDEX.length,
        low: LOW.map((v) => round(v, 6)),
        size: round(SIZE, 6),
        position: append(packShorts(PLACES, 3)),
        normal: append(packShorts(FOLDED, 2)),
        color: COLOR
            ? append(
                  packShorts(
                      Uint16Array.from(COLOR, (v) => Math.round(v * 255)),
                      4,
                  ),
              )
            : null,
        index: append(packShorts(Uint16Array.from(INDEX), 1)),
    };
}

/** 정점 번호가 16비트를 넘는 메시는 삼각형을 나눠 여러 조각으로 만듭니다. */
function split(mesh) {
    if (mesh.position.length / 3 <= 65535) {
        return [mesh];
    }
    const PARTS = [];
    const LIMIT = 21000 * 3;
    for (let from = 0; from < mesh.index.length; from += LIMIT) {
        const PART = { position: [], normal: [], color: mesh.color ? [] : null, index: [] };
        const USED = new Map();
        for (const OLD of mesh.index.slice(from, from + LIMIT)) {
            if (!USED.has(OLD)) {
                USED.set(OLD, USED.size);
                PART.position.push(...mesh.position.slice(OLD * 3, OLD * 3 + 3));
                PART.normal.push(...mesh.normal.slice(OLD * 3, OLD * 3 + 3));
                PART.color?.push(...mesh.color.slice(OLD * 4, OLD * 4 + 4));
            }
            PART.index.push(USED.get(OLD));
        }
        PARTS.push(PART);
    }
    return PARTS;
}

// 장면마다 따로 저장된 같은 메시(나무, 문, 캐릭터)는 내용이 같으면 한 번만 담습니다.
const STORED = new Map();
const READ = new Map();
const RAW = new Map();
function rawMesh(unityId) {
    if (!RAW.has(unityId)) {
        RAW.set(unityId, readMesh(unityId));
    }
    return RAW.get(unityId);
}
function meshIds(unityId, submesh, colored) {
    const KEY = `${unityId}/${submesh}/${colored}`;
    if (!READ.has(KEY)) {
        const MESH = { ...rawMesh(unityId)[submesh] };
        if (!colored) {
            MESH.color = null;
        }
        const IDS = split(MESH).map((part) => {
            const HASH = crypto.createHash('sha1').update(JSON.stringify(part)).digest('hex');
            if (!STORED.has(HASH)) {
                STORED.set(HASH, RESULT.meshes.push(storeMesh(part)) - 1);
            }
            return STORED.get(HASH);
        });
        READ.set(KEY, IDS);
    }
    return READ.get(KEY);
}

// ------------------------------------------------------------ 재질

function describeMaterial(name) {
    if (Object.hasOwn(RESULT.materials, name)) {
        return RESULT.materials[name];
    }
    const { floats: F, colors: C, detail: DETAIL } = readMaterial(path.join(GENERATED, `${name}.mat`));
    let material;
    if (!('Rim' in F)) {
        material = { kind: 'plain', base: C.BaseColor, metallic: F.Metallic, smoothness: F.Smoothness };
    } else if (Math.max(...C.EmissionColor) > 0) {
        material = { kind: 'glow', base: C.BaseColor, color: C.EmissionColor };
    } else {
        material = {
            kind: 'surface',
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
            surface: TEXTURE_NAMES.get(DETAIL)?.replace('Detail', '') ?? null,
        };
    }
    RESULT.materials[name] = material;
    return material;
}

/** 노드가 그리는 것을 [메시 번호, 재질] 목록으로 돌려줍니다. */
function drawsOf(node) {
    // 용사는 비침용 재질이 하나 더 붙어 있습니다. 메시의 조각 수만큼만 봅니다.
    return node.materials.slice(0, rawMesh(node.mesh).length).flatMap((material, i) => {
        const { kind: KIND } = describeMaterial(material);
        // 재질이 정점 색을 쓰지 않으면 담지 않습니다.
        return meshIds(node.mesh, i, KIND !== 'plain').map((mesh) => ({ mesh, material }));
    });
}

/** 행렬의 위쪽 세 줄을 열 순서로 12개 적습니다. */
const matrixOf = (matrix) => {
    const E = matrix.elements;
    return [E[0], E[1], E[2], E[4], E[5], E[6], E[8], E[9], E[10], E[12], E[13], E[14]].map((v) => round(v));
};
const placeOf = (matrix) =>
    new THREE.Vector3()
        .setFromMatrixPosition(matrix)
        .toArray()
        .map((v) => round(v));

// ------------------------------------------------------------ 물체

/** 움직이지 않는 물체 묶음: [메시, 재질, 행렬 12개]의 목록. origin을 주면 그 노드 기준 좌표입니다. */
function exportGroup(nodes, origin = null) {
    const BACK = origin ? origin.world.clone().invert() : new THREE.Matrix4();
    return nodes
        .filter((node) => node.mesh)
        .flatMap((node) => {
            const PLACE = matrixOf(BACK.clone().multiply(node.world));
            return drawsOf(node).map(({ mesh, material }) => [mesh, material, PLACE]);
        });
}

function exportRig(root) {
    const JOINTS = descend(root)
        .slice(1)
        .filter((node) => !node.mesh && !node.light);
    const depth = (node) => (node === root ? 0 : 1 + depth(node.parent));
    JOINTS.sort((a, b) => depth(a) - depth(b));
    const PARTS = descend(root)
        .filter((node) => node.mesh)
        .flatMap((node) => {
            const E = node.local.elements;
            // 재질 무늬가 메시 좌표를 쓰므로 관절과 메시의 좌표가 같아야 합니다.
            const SAME = Math.hypot(E[12], E[13], E[14]) < 1e-5 && E[0] + E[5] + E[10] > 2.99999;
            const JOINT = JOINTS.indexOf(node.parent);
            if (JOINT < 0 || !SAME) {
                throw new Error(`${root.name}/${node.name}: 관절 원점에 붙은 메시만 지원합니다`);
            }
            return drawsOf(node).map(({ mesh, material }) => [mesh, material, JOINT]);
        });
    return {
        joints: JOINTS.map((node) => ({
            name: node.name,
            parent: JOINTS.indexOf(node.parent),
            position: placeOf(node.local),
        })),
        parts: PARTS,
    };
}

const child = (node, name) => {
    const FOUND = node.children.find((other) => other.name === name);
    if (!FOUND) {
        throw new Error(`${node.name} 아래에 '${name}'이 없습니다: ${node.children.map((c) => c.name).join(', ')}`);
    }
    return FOUND;
};
const without = (nodes, removed) => {
    const GONE = new Set(removed.flatMap(descend));
    return nodes.filter((node) => !GONE.has(node));
};
const lightsIn = (nodes) => nodes.filter((node) => node.light).map(describeLight);

/** 마을 사람: 숨 쉴 때 움직이는 윗몸과 나머지. */
function exportVillager(root) {
    const UPPER = descend(root).find((node) => node.name === 'Upper body');
    if (!UPPER) {
        throw new Error(`${root.name}: 윗몸이 없습니다: ${root.children.map((c) => c.name).join(', ')}`);
    }
    return {
        lower: exportGroup(without(descend(root), [UPPER]), root),
        upper: exportGroup(descend(UPPER), UPPER),
        joint: matrixOf(UPPER.local),
    };
}

function exportArena(scene) {
    const WORLD = descend(scene.root('World'));
    RESULT.sets.arena = { groups: { base: exportGroup(WORLD) }, lights: lightsIn(WORLD) };
    RESULT.lights.arena = ['Moonlight', 'Warm rim'].map((name) => describeLight(scene.root(name)));
    RESULT.lights.flash = describeLight(child(scene.root('Effects'), 'Flash light'));
    const BOSS = scene.root('Ashen Warden');
    RESULT.lights.ember = describeLight(descend(BOSS).find((node) => node.light));
    RESULT.rigs.hero = exportRig(scene.root('Hero'));
    RESULT.rigs.boss = exportRig(BOSS);
}

function exportVillage(scene) {
    const ROOT = scene.root('Village');
    const CEMETERY = child(ROOT, 'Cemetery');
    const GRAVES = CEMETERY.children.filter((node) => /^Grave \d+$/.test(node.name));
    const MONUMENT = child(ROOT, 'Monument');
    const STATUE = child(MONUMENT, 'Champion');
    const EMPTY = child(MONUMENT, 'Empty pedestal');
    const BARS = child(child(ROOT, 'Garden gate'), 'Bars');
    const PEOPLE = ['마을지기', '대장장이'].map((name) => child(ROOT, name));
    const BASE = without(descend(ROOT), [...GRAVES, STATUE, EMPTY, BARS, ...PEOPLE]);
    RESULT.sets.village = {
        groups: {
            base: exportGroup(BASE),
            statue: exportGroup(descend(STATUE)),
            empty: exportGroup(descend(EMPTY)),
            bars: exportGroup(descend(BARS)),
        },
        graves: GRAVES.map((node) => exportGroup(descend(node))),
        lights: lightsIn(BASE),
    };
    RESULT.lights.village = ['Low sun', 'Warm rim'].map((name) => describeLight(scene.root(name)));
    RESULT.villagers = { elder: exportVillager(PEOPLE[0]), smith: exportVillager(PEOPLE[1]) };
}

/** 도전자 무리: 생김새 네 가지와, 한 사람씩의 자리·방향·크기. */
function exportCrowd(root) {
    const KINDS = new Map();
    const PEOPLE = root.children.map((node) => {
        const DRAWS = descend(node).filter((other) => other.mesh);
        const RIG = exportRig(node);
        const LOOK = JSON.stringify(RIG);
        if (!KINDS.has(LOOK)) {
            KINDS.set(LOOK, `crowd${KINDS.size}`);
            RESULT.rigs[KINDS.get(LOOK)] = RIG;
        }
        const [POSITION, TURN, SCALE] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
        node.local.decompose(POSITION, TURN, SCALE);
        return {
            rig: KINDS.get(LOOK),
            position: placeOf(node.local),
            // Unity의 y축 회전(도)으로 되돌려 적습니다.
            heading: round((-2 * Math.atan2(TURN.y, TURN.w) * 180) / Math.PI, 3),
            scale: round(SCALE.x),
            castShadow: DRAWS[0].castShadow,
        };
    });
    return PEOPLE;
}

/** 오프닝과 엔딩의 마을은 놀이 마을의 모델을 함께 씁니다. 배치가 정말 같은지 여기서 확인하고, 사람들의 자리만 담습니다. */
function exportFilmVillage(intro, ending) {
    const TOWN = [intro, ending].map((scene) => {
        const VILLAGE = scene.root('Village set');
        const PEOPLE = VILLAGE.children.filter((node) => node.name === 'Townsfolk');
        const REMOVED = [...PEOPLE, ...VILLAGE.children.filter((node) => node.name === 'Fires')];
        const { groups: G, graves: GRAVES } = RESULT.sets.village;
        const HERE = exportGroup(without(descend(VILLAGE), REMOVED)).map((part) => JSON.stringify(part));
        const THERE = new Set(
            [...G.base, ...G.statue, ...G.empty, ...G.bars, ...GRAVES.flat()].map((part) => JSON.stringify(part)),
        );
        const STRANGERS = HERE.filter((part) => !THERE.has(part));
        if (STRANGERS.length > 0 || HERE.length !== THERE.size) {
            throw new Error(`연출용 마을이 놀이 마을과 다릅니다: ${STRANGERS.length}개, ${HERE.length}/${THERE.size}`);
        }
        return PEOPLE.map((node) => {
            const LOOK = JSON.stringify(exportVillager(node));
            const KIND = Object.keys(RESULT.villagers).find((key) => JSON.stringify(RESULT.villagers[key]) === LOOK);
            if (!KIND) {
                throw new Error('모르는 마을 사람입니다');
            }
            return { kind: KIND, place: matrixOf(node.world) };
        });
    });
    if (JSON.stringify(TOWN[0]) !== JSON.stringify(TOWN[1])) {
        throw new Error('오프닝과 엔딩의 마을 사람 자리가 다릅니다');
    }
    [RESULT.townsfolk] = TOWN;
}
function exportField(intro, ending) {
    const FIELD = intro.root('Field set');
    const [GRAVES, CROWD] = [child(FIELD, 'Graves'), child(FIELD, 'Challengers')];
    // 멀리 있는 정원 문은 늘 열려 있어 창살을 뺍니다.
    const REMOVED = [
        GRAVES,
        CROWD,
        child(FIELD, 'Gate glow'),
        child(child(child(FIELD, 'Far gate'), 'Garden gate'), 'Bars'),
    ];
    const BASE = without(descend(FIELD), REMOVED);
    const LAST = ending.root('Field set');
    const SWORD = child(LAST, 'Planted sword');
    const SHARED = ['Field', 'Far gate', 'Gate glow', 'Graves', 'Planted sword'];
    const ROWS = LAST.children.filter((node) => !SHARED.includes(node.name));
    const THRONE = ROWS.flatMap(descend);
    RESULT.sets.field = {
        groups: { base: exportGroup(BASE), graves: exportGroup(descend(GRAVES)) },
        crowd: exportCrowd(CROWD),
        lights: lightsIn(BASE),
        gateGlow: describeLight(child(FIELD, 'Gate glow')),
    };
    RESULT.sets.ending = {
        groups: {
            graves: exportGroup(descend(child(LAST, 'Graves'))),
            throne: exportGroup(THRONE),
            sword: exportGroup(descend(SWORD)),
        },
        nameStones: ROWS.filter((node) => node.name === 'Name stone').map((node) => matrixOf(node.world)),
        lights: lightsIn(THRONE),
        gateGlow: describeLight(child(LAST, 'Gate glow')),
    };
    exportFilmVillage(intro, ending);
    const FIRES = child(intro.root('Village set'), 'Fires');
    RESULT.sets.fires = {
        flames: FIRES.children
            .filter((node) => !node.light)
            .map((node) => ({ name: node.name, place: matrixOf(node.world), parts: exportGroup(descend(node), node) })),
        lights: lightsIn(FIRES.children),
    };
}

// ------------------------------------------------------------ 텍스처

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
    const ROWS = Buffer.alloc((STRIDE + 1) * height);
    for (let y = 0; y < height; y++) {
        const ROW = y * (STRIDE + 1);
        ROWS[ROW] = 1;
        for (let x = 0; x < STRIDE; x++) {
            const LEFT = x < channels ? 0 : pixels[y * STRIDE + x - channels];
            ROWS[ROW + 1 + x] = pixels[y * STRIDE + x] - LEFT;
        }
    }
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', HEADER),
        chunk('IDAT', zlib.deflateSync(ROWS, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

function exportTextures() {
    for (const NAME of TEXTURES) {
        const TEXT = fs.readFileSync(path.join(GENERATED, `${NAME}.asset`), 'latin1');
        const WIDTH = Number(field(TEXT, 'm_Width'));
        const HEIGHT = Number(field(TEXT, 'm_Height'));
        if (field(TEXT, 'm_TextureFormat') !== '4') {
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

function main() {
    const open = (name) => readScene(path.join(SOURCE, 'Scenes', `${name}.unity`), (guid) => MATERIAL_NAMES.get(guid));
    exportArena(open('BossArena'));
    exportVillage(open('Village'));
    exportField(open('Intro'), open('Ending'));

    fs.mkdirSync(OUT, { recursive: true });
    // 웹 서버가 이진 파일을 압축해 주지 않는 곳이 많아 미리 압축해 둡니다.
    const gzip = (data) => zlib.gzipSync(data, { level: 9 });
    const [MODELS, TABLE] = [gzip(Buffer.concat(CHUNKS)), gzip(JSON.stringify(RESULT))];
    fs.writeFileSync(path.join(OUT, 'models.bin.gz'), MODELS);
    fs.writeFileSync(path.join(OUT, 'models.json.gz'), TABLE);
    const mega = (bytes) => `${(bytes / 1048576).toFixed(2)} MB`;
    console.log(
        `메시 ${RESULT.meshes.length}개, ${mega(binaryLength)}, 압축 ${mega(MODELS.length)} + ${mega(TABLE.length)}`,
    );
    const vertices = (parts) => parts.reduce((sum, [mesh]) => sum + RESULT.meshes[mesh].vertices, 0);
    for (const [NAME, { parts: PARTS }] of Object.entries(RESULT.rigs)) {
        console.log(`${NAME}: 부품 ${PARTS.length}, 정점 ${vertices(PARTS)}`);
    }
    for (const [NAME, { groups: GROUPS }] of Object.entries(RESULT.sets)) {
        for (const [KEY, PARTS] of Object.entries(GROUPS ?? {})) {
            console.log(`${NAME}.${KEY}: 물체 ${PARTS.length}, 정점 ${vertices(PARTS)}`);
        }
    }
    exportTextures();
}

main();
