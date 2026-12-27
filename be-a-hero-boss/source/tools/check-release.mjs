import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { verifyBrowserRelease } from '../vendor/gamekit/browser-build.mjs';
import { product } from './product.mjs';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const { version, build } = await product();
const marker = `data-version="${version}" data-build="${build}"`;

// 공통 빌더의 검사 이후에도 배포 폴더에서 Worker와 자산이 정리 과정에 빠지지 않았는지 확인한다.
const release = await verifyBrowserRelease({ outDir: dist });
assert(release.boots.includes(release.entries['src/main.js']), '시작 묶음 누락');
const dependencies = [
    'style.css',
    'vendor/rapier.js',
    'src/sim/runtime.js',
    'vendor/gamekit/simulation-host-worker.js',
    ...(await readdir(path.join(root, 'assets'))).map((name) => 'assets/' + name),
];
const visited = new Set();
for (const file of dependencies) {
    if (visited.has(file)) {
        continue;
    }
    visited.add(file);
    const bytes = await readFile(path.join(dist, file));
    assert(bytes.length && bytes.equals(await readFile(path.join(root, file))), file + ' 배포 파일 불일치');
    if (file.startsWith('src/') && file.endsWith('.js')) {
        for (const [, spec] of bytes.toString().matchAll(/(?:from\s*|import\s*)['"](\.\.?\/[^'"]+)['"]/gu)) {
            dependencies.push(path.posix.join(path.posix.dirname(file), spec));
        }
    }
}
for (const file of ['dist/index.html', '../be-a-hero-boss.html']) {
    const html = await readFile(path.resolve(root, file), 'utf8');
    assert(html.includes(marker), file + ' 버전 불일치. 웹 빌드와 단일 HTML을 다시 생성하세요.');
}
console.log(`BE A HERO v${version} · ${build} · 배포 파일 검증 완료`);
