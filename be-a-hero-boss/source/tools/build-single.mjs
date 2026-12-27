// 모델과 코드를 모두 담아 두 번 누르면 바로 열리는 HTML 파일 하나를 만듭니다.
// 사용법: node tools/build-single.mjs
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { productHtml } from './product.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'release', 'BE-A-HERO.html');
const RUNTIME = 'src/sim/runtime.js';
const WORKER = 'vendor/gamekit/simulation-host-worker.js';
const TYPES = { '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.aac': 'audio/aac' };

async function bundle(entry, options = {}) {
    const RESULT = await build({
        entryPoints: [path.join(ROOT, entry)],
        bundle: true,
        minify: true,
        write: false,
        format: 'esm',
        target: 'es2022',
        legalComments: 'inline',
        ...options,
    });
    return Buffer.from(RESULT.outputFiles[0].contents);
}

async function pack() {
    const FILES = { [RUNTIME]: await bundle(RUNTIME), [WORKER]: await bundle(WORKER) };
    for (const NAME of (await readdir(path.join(ROOT, 'assets'))).sort()) {
        FILES[`assets/${NAME}`] = await readFile(path.join(ROOT, 'assets', NAME));
    }
    return Object.entries(FILES).map(([name, bytes]) => ({
        name,
        type: TYPES[path.extname(name)] ?? 'application/octet-stream',
        data: gzipSync(bytes, { level: 9 }).toString('base64'),
    }));
}

/** src/files.js 대신 들어가는 코드. 페이지에 담긴 파일을 풀어 주소를 만듭니다. */
const EMBEDDED_FILES = `
const URLS = new Map();
await Promise.all([...document.querySelectorAll('script[data-file]')].map(async (element) => {
    const BYTES = Uint8Array.from(atob(element.textContent), (c) => c.charCodeAt(0));
    const PLAIN = new Blob([BYTES]).stream().pipeThrough(new DecompressionStream('gzip'));
    const BUFFER = await new Response(PLAIN).arrayBuffer();
    URLS.set(element.dataset.file, URL.createObjectURL(new Blob([BUFFER], { type: element.dataset.type })));
    element.remove();
}));
export const fileUrl = (name) => URLS.get(name);
`;

const MAIN = await bundle('src/main.js', {
    alias: { three: path.join(ROOT, 'vendor/three/three.js') },
    plugins: [
        {
            name: 'embedded-files',
            setup(context) {
                context.onLoad({ filter: /[\\/]src[\\/]files\.js$/ }, () => ({ contents: EMBEDDED_FILES }));
            },
        },
    ],
});
const EMBEDDED = (await pack())
    .map(({ name, type, data }) => `<script type="text/plain" data-file="${name}" data-type="${type}">${data}</script>`)
    .join('\n');
const STYLE = await readFile(path.join(ROOT, 'style.css'), 'utf8');

function replaceOnce(text, pattern, replacement) {
    if (!pattern.test(text)) {
        throw new Error(`index.html에서 찾지 못했습니다: ${pattern}`);
    }
    return text.replace(pattern, () => replacement);
}

let html = await productHtml();
html = replaceOnce(html, /<link rel="stylesheet"[^>]*>/, `<style>\n${STYLE}</style>`);
html = replaceOnce(html, /\s*<script type="importmap">[\s\S]*?<\/script>/, '');
html = replaceOnce(
    html,
    /<script type="module" src="[^"]*"><\/script>/,
    `${EMBEDDED}\n<script type="module">${MAIN.toString('utf8').replaceAll(/<\/script/gi, '<\\/script')}</script>`,
);
await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, html);
console.log(`${OUT}: ${(Buffer.byteLength(html) / 1024 / 1024).toFixed(1)} MB`);
