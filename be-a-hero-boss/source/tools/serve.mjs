// 이 컴퓨터에서만 열리는 작은 웹 서버입니다. 전투를 별도 스레드로 돌리는 데 필요한 헤더를 붙입니다.
// 사용법: node tools/serve.mjs [폴더] [--port 5180] [--open]
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { productHtml } from './product.mjs';

const { values: OPTIONS, positionals: POSITIONALS } = parseArgs({
    allowPositionals: true,
    options: { port: { type: 'string', default: '5180' }, open: { type: 'boolean', default: false } },
});
const ROOT = path.resolve(POSITIONALS[0] ?? path.resolve(import.meta.dirname, '..'));
const PORT = Number(OPTIONS.port);
const ADDRESS = `http://localhost:${PORT}/`;
const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.png': 'image/png',
    '.aac': 'audio/aac',
    '.gz': 'application/octet-stream',
};

function openBrowser() {
    if (OPTIONS.open) {
        spawn('cmd', ['/c', 'start', '', ADDRESS], { detached: true, stdio: 'ignore' }).unref();
    }
}

const SERVER = createServer(async (request, response) => {
    const NAME = decodeURIComponent(new URL(request.url, ADDRESS).pathname);
    const FILE = path.join(ROOT, NAME.endsWith('/') ? `${NAME}index.html` : NAME);
    const INSIDE = FILE.startsWith(ROOT + path.sep);
    const INFO = INSIDE ? await stat(FILE).catch(() => null) : null;
    if (!INFO?.isFile()) {
        response.writeHead(404).end();
        return;
    }
    let html = null;
    if (FILE === path.resolve(import.meta.dirname, '../index.html')) {
        try {
            html = Buffer.from(await productHtml());
        } catch (error) {
            console.error(error);
            response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            response.end('빌드 정보를 만들 수 없습니다. 개발 서버의 오류를 확인하세요.');
            return;
        }
    }
    response.writeHead(200, {
        'Content-Type': TYPES[path.extname(FILE)] ?? 'application/octet-stream',
        'Content-Length': html?.length ?? INFO.size,
        'Cache-Control': 'no-cache',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
    });
    if (html) {
        response.end(html);
    } else {
        createReadStream(FILE).pipe(response);
    }
});

SERVER.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
        // 이미 켜 둔 서버가 있으면 그 주소를 엽니다.
        console.log(`이미 실행 중입니다: ${ADDRESS}`);
        openBrowser();
        return;
    }
    throw error;
});
SERVER.listen(PORT, 'localhost', () => {
    console.log(`BE A HERO: ${ADDRESS}  (끄려면 이 창을 닫으세요)`);
    openBrowser();
});
