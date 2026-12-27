// GameKit 배포 파일과 three.js를 vendor/에 받습니다. GameKit은 배포 manifest와 gamekit.lock.json의 sha256을 모두 비교합니다.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const VERSION = '0.82.0';
const BASE = `https://cdn.jsdelivr.net/gh/byh-playground/bloom-gamekit@${VERSION}/`;
const MODULES = [
    'three-kit',
    'simulation-host',
    'simulation-host-worker',
    'simloop',
    'input',
    'audio',
    'save',
    'debug-tools',
    'motion-matching',
    'motion-training',
];
const TOOLS = ['browser-loader.js', 'browser-build.mjs'];

async function download(file) {
    const RESPONSE = await fetch(BASE + file);
    if (!RESPONSE.ok) {
        throw new Error(`${file}: HTTP ${RESPONSE.status}`);
    }
    return Buffer.from(await RESPONSE.arrayBuffer());
}

async function vendorGameKit() {
    const MANIFEST = JSON.parse(await download('manifest.json'));
    const HASHES = new Map(
        [...MANIFEST.modules, ...(MANIFEST.assets ?? [])].map((entry) => [entry.file, entry.sha256]),
    );
    const PINNED = JSON.parse(await readFile(path.join(ROOT, 'gamekit.lock.json'), 'utf8').catch(() => '{}'));
    const DIRECTORY = path.join(ROOT, 'vendor/gamekit');
    await mkdir(DIRECTORY, { recursive: true });
    const LOCK = {
        repository: 'byh-playground/bloom-gamekit',
        version: VERSION,
        tag: VERSION,
        modules: {},
        sha256: {},
    };
    for (const FILE of [...MODULES.map((name) => `${name}.js`), ...TOOLS]) {
        const BYTES = await download(FILE);
        const HASH = createHash('sha256').update(BYTES).digest('hex');
        if (HASHES.get(FILE) !== HASH) {
            throw new Error(`${FILE}: sha256이 배포 manifest와 다릅니다`);
        }
        if (PINNED.version === VERSION && PINNED.sha256[FILE] !== HASH) {
            throw new Error(`${FILE}: sha256이 gamekit.lock.json과 다릅니다`);
        }
        await writeFile(path.join(DIRECTORY, FILE), BYTES);
        LOCK.modules[FILE.replace(/\.m?js$/, '')] = BASE + FILE;
        LOCK.sha256[FILE] = HASH;
    }
    await writeFile(path.join(ROOT, 'gamekit.lock.json'), `${JSON.stringify(LOCK, null, 4)}\n`);
    console.log(`GameKit ${VERSION}: ${Object.keys(LOCK.sha256).length}개 파일, sha256 일치`);
}

async function vendorThree() {
    // 쓰는 부분이 정해져 있지 않으므로 전체를 한 파일로 줄여 담습니다.
    await build({
        entryPoints: [path.join(ROOT, 'node_modules/three/build/three.module.js')],
        outfile: path.join(ROOT, 'vendor/three/three.js'),
        bundle: true,
        minify: true,
        format: 'esm',
        target: 'es2022',
        legalComments: 'inline',
    });
    const { version: THREE_VERSION } = JSON.parse(
        await readFile(path.join(ROOT, 'node_modules/three/package.json'), 'utf8'),
    );
    console.log(`three ${THREE_VERSION}`);
}

await vendorGameKit();
await vendorThree();
// Worker와 메인 스레드가 같은 ESM을 읽는다. compat에는 WASM이 포함된다.
await build({
    entryPoints: [path.join(ROOT, 'node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs')],
    outfile: path.join(ROOT, 'vendor/rapier.js'),
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    legalComments: 'inline',
});
