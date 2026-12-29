// 배포용 묶음을 dist/에 만듭니다. 묶기와 검증은 게임킷 browser-build가 맡습니다.
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { buildBrowserRelease } from '../vendor/gamekit/browser-build.mjs';
import { productHtml } from './product.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'dist');
const SOURCES = ['style.css', 'src', 'vendor', 'assets'];
/** Worker는 import map과 묶음을 함께 쓰지 못하므로 전투 실행부는 원래 파일로 둡니다. */
const KEPT = new Set([
    'src/sim/core.js',
    'src/sim/weapons.js',
    'src/sim/frame.js',
    'src/sim/runtime.js',
    'src/sim/participant.js',
    'src/sim/match.js',
    'src/session/roster.js',
    'src/session/inputs.js',
    'vendor/gamekit/game-server.js',
    'src/sim/input-probe.js',
    'src/sim/physics.js',
    'src/sim/navigation.js',
    'src/sim/village.js',
    'vendor/gamekit/deterministic.js',
    'vendor/rapier.js',
    'vendor/gamekit/simloop.js',
    'vendor/gamekit/simulation-host-worker.js',
]);

async function listFiles(directory) {
    const ENTRIES = await readdir(directory, { withFileTypes: true, recursive: true });
    return ENTRIES.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT);
await writeFile(path.join(OUT, 'index.html'), await productHtml());
for (const NAME of SOURCES) {
    await cp(path.join(ROOT, NAME), path.join(OUT, NAME), { recursive: true });
}
const RELEASE = await buildBrowserRelease({
    outDir: OUT,
    build,
    external: ['vendor/rapier.js'],
    loader: await readFile(path.join(ROOT, 'vendor/gamekit/browser-loader.js'), 'utf8'),
});
// 묶음에 들어간 원본 파일은 배포에서 뺍니다.
for (const NAME of ['src', 'vendor']) {
    for (const FILE of await listFiles(path.join(OUT, NAME))) {
        if (!KEPT.has(path.relative(OUT, FILE).replaceAll('\\', '/'))) {
            await rm(FILE);
        }
    }
}

let total = 0;
for (const FILE of await listFiles(OUT)) {
    const { size: SIZE } = await stat(FILE);
    total += SIZE;
    console.log(`${(SIZE / 1024).toFixed(0).padStart(6)} KB  ${path.relative(OUT, FILE)}`);
}
console.log(`합계 ${(total / 1024 / 1024).toFixed(1)} MB, 시작 묶음 ${RELEASE.boots.join(', ')}`);
