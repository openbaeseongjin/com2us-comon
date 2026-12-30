import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createSessionHost } from '../src/session/inputs.js';
import { WorldPolicyController } from '../src/sim/policy/world-controller.js';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';

// Playwright is optional QA tooling; never imported by game runtime.
const modulePath = process.env.PLAYWRIGHT_MODULE;
if (!modulePath) {
    throw new Error('Set PLAYWRIGHT_MODULE to the installed Playwright package entry point');
}
const { chromium } = await import(pathToFileURL(modulePath));
const port = 5231;
const url = 'http://localhost:' + port + '/';
const model = WorldPolicyController.createNetwork({ seed: 304 }).export();
const seats = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, source: i ? 'ai' : 'local' }));
const commands = Array.from({ length: 64 }, (_, i) => ({
    type: 'move',
    x: i < 24 ? 1 : 0,
    y: i >= 24 && i < 48 ? -1 : 0,
}));
const expected = [];
const game = createSessionHost({
    matchId: 'policy-browser-v31',
    seats,
    policyController: new WorldPolicyController(model, { seed: 662 }),
});
const codec = createValueCodec();
try {
    for (const command of commands) {
        assert.ok(game.send('local', 'a', command));
        game.step();
        expected.push(createHash('sha256').update(codec.encode(game.save())).digest('hex'));
    }
} finally {
    game.close();
}
let server, browser;
try {
    server = spawn(process.execPath, ['tools/serve.mjs', '--port', String(port)], {
        cwd: process.cwd(),
        stdio: 'ignore',
        windowsHide: true,
    });
    for (let i = 0; i < 60; i++) {
        try {
            if ((await fetch(url)).ok) {
                break;
            }
        } catch {
            /* wait */
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    browser = await chromium.launch({
        channel: 'chrome',
        headless: true,
        args: ['--disable-background-timer-throttling', '--mute-audio'],
    });
    const page = await browser.newPage();
    await page.goto(url);
    const actual = await page.evaluate(
        async ({ model, seats, commands }) => {
            const { createSessionHost } = await import('/src/session/inputs.js');
            const { WorldPolicyController } = await import('/src/sim/policy/world-controller.js');
            const { createValueCodec } = await import('/vendor/gamekit/deterministic.js');
            const game = createSessionHost({
                matchId: 'policy-browser-v31',
                seats,
                policyController: new WorldPolicyController(model, { seed: 662 }),
            });
            const codec = createValueCodec(),
                hashes = [];
            try {
                for (const command of commands) {
                    if (!game.send('local', 'a', command)) {
                        throw new Error('Input rejected in browser');
                    }
                    game.step();
                    const bytes = codec.encode(game.save());
                    const hash = await crypto.subtle.digest('SHA-256', bytes);
                    hashes.push(Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join(''));
                }
                return hashes;
            } finally {
                game.close();
            }
        },
        { model, seats, commands },
    );
    assert.deepEqual(actual, expected);
    console.log(
        'V3.1 actual Node/Chrome simulation: 64/64 SHA256 checkpoint exact, including model hidden and region memory. Browser',
        await browser.version(),
    );
} finally {
    if (browser) {
        await browser.close();
    }
    if (server) {
        server.kill();
    }
}
