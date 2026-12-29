// GameKit 배포 파일과 three.js를 vendor/에 받습니다. GameKit은 배포 manifest와 gamekit.lock.json의 sha256을 모두 비교합니다.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const LOCK_PATH = path.join(ROOT, 'gamekit.lock.json');
const MODULES = [
    'three-kit',
    'simulation-host',
    'simulation-host-worker',
    'simloop',
    'game-server',
    'rollback',
    'transport',
    'deterministic',
    'input',
    'audio',
    'save',
    'debug-tools',
    'motion-matching',
    'motion-training',
    'browser-loader',
];

async function download(url) {
    const RESPONSE = await fetch(url);
    if (!RESPONSE.ok) {
        throw new Error(`${url}: HTTP ${RESPONSE.status}`);
    }
    return Buffer.from(await RESPONSE.arrayBuffer());
}

// 버전을 바꿀 때만 GameKit 저장소의 공식 생성기 경로를 받는다.
async function generatePin([flag, version, tool, ...extra]) {
    if (flag !== '--pin' || !version || !tool || extra.length) {
        throw new Error('사용법: npm run vendor -- --pin <버전> <GameKit의 project/gamekit-pin.mjs>');
    }
    const { lockFile } = await import(pathToFileURL(path.resolve(tool)).href);
    const lock = lockFile(version, MODULES);
    // 공식 생성기는 .js만 출력한다. 빌드 도구는 같은 태그의 .mjs로 배포된다.
    lock.modules['browser-build'] = new URL('browser-build.mjs', lock.modules['browser-loader']).href;
    lock.sha256 = {};
    return lock;
}

async function vendorGameKit() {
    const pinned = JSON.parse(await readFile(LOCK_PATH, 'utf8'));
    const args = process.argv.slice(2);
    const lock = args.length ? await generatePin(args) : pinned;
    const { repository, version, tag, modules, sha256 } = lock;
    if (repository !== 'byh-playground/bloom-gamekit' || !/^\d+\.\d+\.\d+$/u.test(version) || tag !== version) {
        throw new Error('gamekit.lock.json의 저장소 또는 버전 태그가 잘못됐습니다');
    }
    const base = `https://cdn.jsdelivr.net/gh/${repository}@${tag}/`;
    const files = [...MODULES.map((name) => `${name}.js`), 'browser-build.mjs'];
    if (Object.keys(modules).length !== files.length || (!args.length && Object.keys(sha256).length !== files.length)) {
        throw new Error('gamekit.lock.json의 모듈 또는 해시 수가 일치하지 않습니다');
    }
    for (const file of files) {
        if (modules[file.replace(/\.m?js$/u, '')] !== base + file) {
            throw new Error(`${file}: gamekit.lock.json의 URL이 버전 태그와 다릅니다`);
        }
    }
    const manifest = JSON.parse(await download(base + 'manifest.json'));
    const hashes = new Map(
        [...manifest.modules, ...(manifest.assets ?? [])].map((entry) => [entry.file, entry.sha256]),
    );
    const verified = new Map();
    for (const url of Object.values(modules)) {
        const file = url.slice(base.length);
        const bytes = await download(url);
        const hash = createHash('sha256').update(bytes).digest('hex');
        if (hashes.get(file) !== hash) {
            throw new Error(`${file}: sha256이 배포 manifest와 다릅니다`);
        }
        const added = args.length && !Object.values(pinned.modules).includes(url);
        if (!added && pinned.sha256[file] !== hash) {
            throw new Error(`${file}: sha256이 gamekit.lock.json과 다릅니다`);
        }
        verified.set(file, bytes);
        sha256[file] = hash;
    }
    const directory = path.join(ROOT, 'vendor/gamekit');
    await mkdir(directory, { recursive: true });
    for (const [file, bytes] of verified) {
        await writeFile(path.join(directory, file), bytes);
    }
    if (args.length) {
        await writeFile(LOCK_PATH, `${JSON.stringify(lock, null, 4)}\n`);
    }
    console.log(`GameKit ${version}: ${verified.size}개 파일, sha256 일치`);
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
