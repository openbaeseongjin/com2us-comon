import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createSessionHost } from '../src/session/inputs.js';
import { ContentPolicyController as Controller } from '../src/sim/policy/content-controller.js';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';
import { performance } from 'node:perf_hooks';

const ids = ['a', 'b', 'c', 'd'],
    seats = ids.map((id) => ({ id, source: 'ai' }));
const matchId = 'content-runtime-natural-field';
const codec = createValueCodec();
const manifest = Controller.createModel({ seed: 271, hybrid: true });
const controller = new Controller(manifest, { seed: 43 });
const source = createSessionHost({ matchId, seats });
let checkpoint;
try {
    while (!source.ended && source.tick < 1600) {
        source.step();
        if (source.snapshot(ids[0]).snapshot.content.world.players.every((p) => p.place === 'field')) {
            checkpoint = source.save();
            break;
        }
    }
} finally {
    source.close();
}
assert.ok(checkpoint);
const originalMatch = codec.encode(checkpoint.match);
// Actual map/simulation state from normal baseline play. Only test input ownership
// metadata is swapped to the research policy; no fixture-injected items or actors.
checkpoint.policy = controller.identity;
checkpoint.streams = checkpoint.streams.map((s) => ({ ...s, policyMemory: controller.initial() }));
assert.deepEqual(originalMatch, codec.encode(checkpoint.match));
const game = createSessionHost({ matchId, seats, policyController: controller });
const expected = [],
    times = [];
const steps = 128;
try {
    assert.ok(game.validate(checkpoint));
    game.load(checkpoint);
    for (let i = 0; i < steps && !game.ended; i++) {
        const start = performance.now();
        game.step();
        times.push(performance.now() - start);
        expected.push(createHash('sha256').update(codec.encode(game.save())).digest('hex'));
    }
    assert.equal(expected.length, steps);
} finally {
    game.close();
}
function stats(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return {
        n: values.length,
        mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
        p99: sorted[Math.ceil(sorted.length * 0.99) - 1],
        max: sorted.at(-1),
        over50: sorted.filter((x) => x > 50).length,
        speedTPS: (1000 * sorted.length) / sorted.reduce((a, b) => a + b, 0),
    };
}
console.log(
    'Natural four-field checkpoint tick',
    checkpoint.match.tick,
    'actual 4 neural authority step Node',
    JSON.stringify(stats(times)),
);
const modulePath = process.env.PLAYWRIGHT_MODULE;
if (!modulePath) {
    console.log('Optional native Chrome Worker proof not run: set PLAYWRIGHT_MODULE');
} else {
    const { chromium } = await import(pathToFileURL(modulePath));
    const port = 5287,
        url = 'http://localhost:' + port + '/';
    let server, browser;
    try {
        server = spawn(process.execPath, ['tools/serve.mjs', '--port', String(port)], {
            cwd: process.cwd(),
            stdio: 'ignore',
            windowsHide: true,
        });
        let ok = false;
        for (let i = 0; i < 60; i++) {
            try {
                if ((await fetch(url + 'tools/content-runtime-qa.html')).ok) {
                    ok = true;
                    break;
                }
            } catch {
                /* wait */
            }
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        assert.ok(ok);
        browser = await chromium.launch({
            channel: 'chrome',
            headless: true,
            args: ['--disable-background-timer-throttling', '--mute-audio'],
        });
        const page = await browser.newPage();
        page.on('console', (m) => console.log('browser', m.type(), m.text()));
        page.on('pageerror', (e) => console.log('pageerror', e.message));
        page.on('worker', (w) => console.log('native worker URL', w.url()));
        page.on('requestfailed', (r) => console.log('requestfailed', r.url(), r.failure()));
        await page.goto(url + 'tools/content-runtime-qa.html');
        const result = await page.evaluate(
            async ({ manifest, matchId, seats, bytes, steps }) => {
                const worker = new globalThis.Worker('/tools/content-runtime-worker-entry.mjs', { type: 'module' });
                return await new Promise((resolve, reject) => {
                    const timeout = setTimeout(() => {
                        worker.terminate();
                        reject(new Error('Worker runtime timed out'));
                    }, 45000);
                    worker.onerror = (e) => {
                        clearTimeout(timeout);
                        worker.terminate();
                        reject(new Error(e.message || 'Worker initialization failed'));
                    };
                    worker.onmessage = ({ data }) => {
                        if (data.ready) {
                            console.log('research worker ready');
                            worker.postMessage({ manifest, matchId, seats, bytes, steps });
                            return;
                        }
                        if (data.progress) {
                            console.log('research worker', data.progress);
                            return;
                        }
                        clearTimeout(timeout);
                        worker.terminate();
                        resolve(data);
                    };
                });
            },
            { manifest, matchId, seats, bytes: Buffer.from(codec.encode(checkpoint)).toString('base64'), steps },
        );
        assert.ok(!result.error, result.error);
        assert.deepEqual(result.hashes, expected);
        console.log(
            'Native Chrome Worker actual 4 neural authority',
            await browser.version(),
            JSON.stringify(stats(result.times)),
            '128/128 SHA256 exact Node/Chrome',
        );
    } finally {
        if (browser) {
            await browser.close();
        }
        if (server) {
            server.kill();
        }
    }
}
