import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (name) => readFile(path.join(root, name));

// 같은 소스로 만든 웹과 단일 HTML의 식별자는 같다. 시각, 로컬 경로, 브랜치명은 제외한다.
export async function product() {
    const { version } = JSON.parse(await read('package.json'));
    const lock = JSON.parse(await read('package-lock.json'));
    if (
        !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
        lock.version !== version ||
        lock.packages[''].version !== version
    ) {
        throw new Error('제품 버전과 npm 잠금 파일을 확인하세요.');
    }
    const hash = createHash('sha256');
    const files = [
        'index.html',
        'style.css',
        'gamekit.lock.json',
        'package-lock.json',
        'tools/build.mjs',
        'tools/build-single.mjs',
        'tools/product.mjs',
        'tools/vendor.mjs',
    ];
    for (const dir of ['src', 'assets']) {
        for (const entry of await readdir(path.join(root, dir), { recursive: true, withFileTypes: true })) {
            if (entry.isFile()) {
                files.push(path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
            }
        }
    }
    for (const file of files.sort()) {
        const bytes = await read(file);
        hash.update(file + '\0' + bytes.length + '\0').update(bytes);
    }
    return { version, build: hash.digest('hex').slice(0, 12) };
}

export async function productHtml() {
    const html = (await read('index.html')).toString('utf8');
    const { version, build } = await product();
    const marker = '<small id="product"></small>';
    if (!html.includes(marker)) {
        throw new Error('시작 화면에 제품 버전 표시가 없습니다.');
    }
    return html.replace(
        marker,
        `<small id="product" data-version="${version}" data-build="${build}">v${version} · ${build}</small>`,
    );
}
