// Unity 판의 음악(WAV)을 AAC로 줄여 assets/에 둡니다. 인코더는 이 컴퓨터의 Chrome이나 Edge에 있는 것을 씁니다.
// 사용법: node tools/export-music.mjs <Unity 프로젝트의 Assets/Bearo 폴더>
/* global AudioData, AudioEncoder, OfflineAudioContext */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TRACKS = { IntroMusic: 'intro', WalkMusic: 'walk', CrownMusic: 'crown' };
const BIT_RATE = 128000;
const TIME_LIMIT_MS = 60000;
const BROWSERS = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];

const SOURCE = process.argv[2];
const OUT = path.resolve(import.meta.dirname, '../assets');
const BROWSER = BROWSERS.find(existsSync);
if (!SOURCE || !existsSync(path.join(SOURCE, 'Generated/IntroMusic.wav')) || !BROWSER) {
    console.error('사용법: node tools/export-music.mjs <Assets/Bearo 폴더>  (Chrome이나 Edge가 있어야 합니다)');
    process.exit(1);
}

/** 브라우저 안에서 도는 코드. 소리를 풀어 AAC(ADTS)로 다시 묶어 돌려보냅니다. */
async function encodeInPage(names, bitrate) {
    for (const NAME of names) {
        const WAV = await (await fetch(`/${NAME}.wav`)).arrayBuffer();
        const SOUND = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(WAV);
        const { length: FRAMES, sampleRate: RATE } = SOUND;
        const CHUNKS = [];
        const ENCODER = new AudioEncoder({
            output(chunk) {
                const BYTES = new Uint8Array(chunk.byteLength);
                chunk.copyTo(BYTES);
                CHUNKS.push(BYTES);
            },
            error: (error) => fetch('/failed', { method: 'POST', body: String(error) }),
        });
        ENCODER.configure({
            codec: 'mp4a.40.2',
            sampleRate: RATE,
            numberOfChannels: 2,
            bitrate,
            aac: { format: 'adts' },
        });
        const SIZE = 4096;
        for (let from = 0; from < FRAMES; from += SIZE) {
            const COUNT = Math.min(SIZE, FRAMES - from);
            const DATA = new Float32Array(COUNT * 2);
            DATA.set(SOUND.getChannelData(0).subarray(from, from + COUNT), 0);
            DATA.set(SOUND.getChannelData(SOUND.numberOfChannels - 1).subarray(from, from + COUNT), COUNT);
            const PART = new AudioData({
                format: 'f32-planar',
                sampleRate: RATE,
                numberOfFrames: COUNT,
                numberOfChannels: 2,
                timestamp: Math.round((from / RATE) * 1e6),
                data: DATA,
            });
            ENCODER.encode(PART);
            PART.close();
        }
        await ENCODER.flush();
        const BODY = new Blob(CHUNKS);
        const CHECK = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await BODY.arrayBuffer());
        await fetch(`/done/${NAME}/${CHECK.duration}/${SOUND.duration}`, { method: 'POST', body: BODY });
    }
    await fetch('/finished', { method: 'POST' });
}

const PAGE = `<!doctype html><script>(${encodeInPage})(${JSON.stringify(Object.keys(TRACKS))}, ${BIT_RATE})
.catch((error) => fetch('/failed', { method: 'POST', body: String(error) }));</script>`;

const FINISHED = Promise.withResolvers();
const SERVER = createServer(async (request, response) => {
    const [, NAME, TRACK, DECODED, ORIGINAL] = request.url.split('/');
    if (request.method === 'GET') {
        const WAV = Object.keys(TRACKS).find((track) => NAME === `${track}.wav`);
        response.setHeader('Content-Type', WAV ? 'audio/wav' : 'text/html; charset=utf-8');
        response.end(WAV ? await readFile(path.join(SOURCE, 'Generated', NAME)) : PAGE);
        return;
    }
    const BODY = Buffer.concat(await Array.fromAsync(request));
    response.end();
    if (NAME === 'done') {
        await writeFile(path.join(OUT, `${TRACKS[TRACK]}.aac`), BODY);
        console.log(
            `${TRACKS[TRACK]}.aac ${(BODY.length / 1024).toFixed(0)} KB, ` +
                `길이 ${Number(DECODED).toFixed(2)}초 (원본 ${Number(ORIGINAL).toFixed(2)}초)`,
        );
    } else if (NAME === 'finished') {
        FINISHED.resolve();
    } else {
        FINISHED.reject(new Error(BODY.toString()));
    }
});
await new Promise((resolve) => SERVER.listen(0, '127.0.0.1', resolve));

const PROFILE = await mkdtemp(path.join(os.tmpdir(), 'bearo-music-'));
const PAGE_URL = `http://127.0.0.1:${SERVER.address().port}/`;
const CHROME = spawn(
    BROWSER,
    ['--headless=new', `--user-data-dir=${PROFILE}`, '--no-first-run', '--remote-debugging-port=0', PAGE_URL],
    { stdio: 'ignore' },
);
const EXITED = new Promise((resolve) => CHROME.on('exit', resolve));
const TIMER = setTimeout(() => FINISHED.reject(new Error('시간 안에 끝나지 않았습니다')), TIME_LIMIT_MS);
try {
    await FINISHED.promise;
} finally {
    clearTimeout(TIMER);
    CHROME.kill();
    await EXITED;
    SERVER.close();
    await rm(PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
