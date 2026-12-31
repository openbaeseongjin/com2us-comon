import { createRequire } from 'node:module';
import { groupInvite } from '../vendor/gamekit/transport.js';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.COMON_PLAYWRIGHT_MODULE || 'playwright');
const { WebSocketServer } = require('ws');
const assert = require('assert').strict;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const reloadRole = process.env.COMON_RELOAD_ROLE ?? 'host';
assert(['host', 'guest'].includes(reloadRole));
const relay = new WebSocketServer({ port: 5200, host: '127.0.0.1' });
const seen = new Set();
relay.on('connection', (ws) =>
    ws.on('message', (raw) => {
        const [type, ...a] = JSON.parse(raw.toString());
        if (type === 'REQ') {
            ws.sub = a[0];
            ws.filter = a[1];
            ws.send(JSON.stringify(['EOSE', ws.sub]));
        } else if (type === 'EVENT') {
            const e = a[0];
            ws.send(JSON.stringify(['OK', e.id, true, '']));
            if (seen.has(e.id)) {
                return;
            }
            seen.add(e.id);
            const tag = e.tags.find((t) => t[0] === 'd')?.[1];
            for (const c of relay.clients) {
                if (c.readyState === 1 && c.filter?.['#d']?.includes(tag)) {
                    c.send(JSON.stringify(['EVENT', c.sub, e]));
                }
            }
        }
    }),
);
(async () => {
    const browser = await chromium.launch({
        headless: true,
        args: [
            '--mute-audio',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
        ],
    });
    const errors = [];
    try {
        const pages = [];
        for (let i = 0; i < 3; i++) {
            const ctx = await browser.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 });
            await ctx.addInitScript(() => {
                const WS = globalThis.WebSocket;
                globalThis.WebSocket = class extends WS {
                    constructor(url, protocols) {
                        super(
                            String(url).startsWith('wss:') ? 'ws://127.0.0.1:5200' : url,
                            ...(protocols === undefined ? [] : [protocols]),
                        );
                    }
                };
                const RTC = globalThis.RTCPeerConnection;
                globalThis.RTCPeerConnection = class extends RTC {
                    constructor(config) {
                        super({ ...config, iceServers: [] });
                    }
                };
            });
            const p = await ctx.newPage();
            p.on('console', (msg) => {
                if (msg.text().includes('RoomSession failure')) {
                    console.log('SDK diagnostic', i, msg.text());
                }
            });
            p.on('pageerror', (e) => {
                errors.push(String(e));
                console.log('error', i, String(e));
            });

            await p.goto(i === 0 ? 'http://localhost:5189/' : 'http://localhost:5189/tools/peer-fixture.html');
            if (i > 0) {
                const result = await p.evaluate(
                    () =>
                        new Promise((resolve) => {
                            const s = new WebSocket('ws://127.0.0.1:5200');
                            s.onopen = () => {
                                s.close();
                                resolve('local relay socket open');
                            };
                            s.onerror = () => resolve('local relay socket error');
                        }),
                );
                console.log('probe', i, result);
            }
            pages.push(p);
        }
        const game = pages[0];
        await game.locator('#join').waitFor({ state: 'visible', timeout: 90000 });
        const version = await game.evaluate(() => {
            const d = globalThis.document.querySelector('#product').dataset;
            return d.version + '-' + d.build;
        });
        console.log('UI loaded', version);
        await game.locator('#invite-open').click();
        let room = groupInvite({ capacity: 4, playerCount: 3 }).room;
        if (reloadRole === 'host') {
            await game.locator('#invite-count').selectOption('3');
            await game.locator('#invite-host').click();
            await game.locator('#invite-code').waitFor({ state: 'visible' });
            room = (await game.locator('#invite-code').textContent()).trim();
        }
        console.log('invite created', reloadRole);
        for (let i = 1; i < 3; i++) {
            await pages[i].evaluate(
                ({ version, index, room, role }) => {
                    globalThis.fixture = { index, waiting: null, match: null, error: null };
                    void (async () => {
                        const [{ connectMesh }, { MatchResume }, { createSimulationHost }, { FRAME_BYTES }] =
                            await Promise.all([
                                import('/src/net/mesh.js'),
                                import('/src/net/match-resume.js'),
                                import('/vendor/gamekit/simulation-host.js'),
                                import('/src/sim/frame.js'),
                            ]);
                        const store = await MatchResume.open();
                        let host;
                        const pending = [];
                        const deliver = (packet) => (host ? host.send(packet) : pending.push(packet));
                        const link = await connectMesh({
                            invite: { role, room, playerCount: 3 },
                            version,
                            resumeStore: store,
                            onWaiting: (party) => {
                                globalThis.fixture.waiting = party;
                            },
                            onStatus: (text) => (globalThis.fixture.status = text),
                            onMessage: (from, bytes) => deliver({ type: 'peer-data', from, bytes }),
                            onDisconnect: (from) => deliver({ type: 'peer-lost', from }),
                            onRoomEvent: (value) => deliver({ type: 'peer-room-event', value }),
                        });
                        host = await createSimulationHost({
                            runtimeModuleUrl: globalThis.location.origin + '/src/sim/runtime.js',
                            workerUrl: globalThis.location.origin + '/vendor/gamekit/simulation-host-worker.js',
                            frameBytes: FRAME_BYTES,
                            mode: 'auto',
                            init: {
                                reportMatch: true,
                                peer: {
                                    id: link.id,
                                    ids: link.ids,
                                    matchId: link.matchId,
                                    version,
                                    humanCount: link.humanCount,
                                    roomMeta: link.roomMeta,
                                },
                            },
                            onEvent: (event) => {
                                if (event.type === 'peer-data') {
                                    link.send(event.to, event.bytes);
                                } else if (event.type === 'peer-room-control') {
                                    void link.roomCommand(event.value);
                                } else if (event.type === 'match') {
                                    globalThis.fixture.match = event.value;
                                } else if (event.type === 'peer-failed') {
                                    globalThis.fixture.error = event.value;
                                }
                            },
                            onError: (e) => (globalThis.fixture.error = String(e)),
                        });
                        globalThis.fixture.hostMode = host.mode;
                        for (const p of pending) {
                            host.send(p);
                        }
                    })().catch(
                        (e) =>
                            (globalThis.fixture.error =
                                String(e) + ' cause:' + String(e.cause) + ' stack:' + String(e.stack).slice(0, 300)),
                    );
                },
                { version, index: i, room, role: reloadRole === 'guest' && i === 1 ? 'host' : 'join' },
            );
        }
        if (reloadRole === 'guest') {
            await game.locator('#invite-input').fill(room);
            await game.locator('#invite-join').click();
        }
        console.log('joining direct invite');
        const status = async () =>
            game.evaluate(() => {
                const s = globalThis.bearoStatus?.();
                const m = s?.match;
                const me = m?.world?.players.find((p) => p.id === m.localId);
                const location = s?.mode === 'village' ? s.village : (me?.battle?.hero ?? s?.view?.hero);
                return {
                    gate: globalThis.document.querySelector('#gate p')?.textContent,
                    hidden: globalThis.document.querySelector('#gate')?.hidden,
                    mode: s?.mode,
                    end: globalThis.document.querySelector('#match-end')?.hidden
                        ? null
                        : globalThis.document.querySelector('#match-end p')?.textContent,
                    tick: m?.net?.tick,
                    confirmed: m?.net?.confirmedTick,
                    state: m?.net?.status,
                    epoch: m?.net?.epoch,
                    active: m?.net?.activeIds?.length,
                    id: m?.localId,
                    seat: m?.seat,
                    matchId: m?.matchId,
                    me,
                    xy: location && [location.x, location.y],
                };
            });
        for (let i = 0; i < 40; i++) {
            const s = await status();
            const fixtures = await Promise.all(
                pages.slice(1).map((p) =>
                    p.evaluate(() => ({
                        status: globalThis.fixture.status,
                        confirmed: globalThis.fixture.match?.net?.confirmedTick,
                        error: globalThis.fixture.error,
                        hostMode: globalThis.fixture.hostMode,
                    })),
                ),
            );
            console.log(
                'startup',
                i,
                JSON.stringify({
                    gate: s.gate,
                    mode: s.mode,
                    tick: s.tick,
                    confirmed: s.confirmed,
                    state: s.state,
                    fixtures,
                }),
            );
            if (s.confirmed > 30 && fixtures.every((x) => x.confirmed > 30)) {
                break;
            }
            assert(!fixtures.some((f) => f.error));
            if (i === 39) {
                throw Error('fresh match not running');
            }
            await wait(2000);
        }
        const input = game.getByRole('textbox', { name: '도전자의 이름' });
        if (await input.isVisible()) {
            await input.fill('QA');
            await game.getByRole('button', { name: '마을로 들어가기' }).click();
        }
        await game.keyboard.down('w');
        await wait(600);
        await game.keyboard.up('w');
        await wait(400);
        const before = await status();
        assert.equal(before.active, 3);
        assert.equal(before.seat === 1, reloadRole === 'host');
        console.log('before', { seat: before.seat, confirmed: before.confirmed, mode: before.mode });
        await game.reload();
        let survivorFloor = before.confirmed;
        for (let i = 0; i < 45; i++) {
            const s = await status();
            const peers = await Promise.all(
                pages.slice(1).map((p) =>
                    p.evaluate(() => ({
                        tick: globalThis.fixture.match?.net?.tick,
                        confirmed: globalThis.fixture.match?.net?.confirmedTick,
                        state: globalThis.fixture.match?.net?.status,
                        epoch: globalThis.fixture.match?.net?.epoch,
                        active: globalThis.fixture.match?.net?.activeIds?.length,
                        error: globalThis.fixture.error,
                    })),
                ),
            );
            console.log(
                'restore',
                i,
                JSON.stringify({
                    gate: s.gate,
                    hidden: s.hidden,
                    tick: s.tick,
                    confirmed: s.confirmed,
                    state: s.state,
                    mode: s.mode,
                    end: s.end,
                    peers,
                }),
            );
            if (s.end) {
                throw Error('terminal restore: ' + s.end);
            }
            if (!s.hidden || s.active !== 3) {
                survivorFloor = Math.max(survivorFloor, ...peers.map((p) => p.confirmed ?? 0));
            }
            if (
                s.hidden &&
                s.id === before.id &&
                s.confirmed > before.confirmed &&
                s.confirmed >= survivorFloor &&
                s.state === 'running' &&
                s.active === 3 &&
                peers.every((p) => p.active === 3 && p.epoch === s.epoch && !p.error)
            ) {
                break;
            }
            if (i === 44) {
                throw Error('game did not restore');
            }
            await wait(2000);
        }
        const after = await status();
        assert.equal(after.id, before.id);
        assert.equal(after.seat, before.seat);
        assert.equal(after.matchId, before.matchId);
        await game.keyboard.down('d');
        await wait(600);
        const held = await status();
        await game.keyboard.up('d');
        await wait(400);
        const moved = await status();
        assert.equal(errors.length, 0);
        assert(moved.confirmed > after.confirmed);
        const movedDistance = after.xy?.every(Number.isFinite)
            ? Math.max(
                  ...[held.xy, moved.xy].map((xy) =>
                      xy?.every(Number.isFinite) ? Math.hypot(xy[0] - after.xy[0], xy[1] - after.xy[1]) : 0,
                  ),
              )
            : 0;
        const acceptedFieldInput =
            held.me?.place === 'field' &&
            held.me.lastInput > after.me.lastInput &&
            Math.hypot(held.me.input.moveX ?? 0, held.me.input.moveY ?? 0) > 0;
        assert(movedDistance > 1 || acceptedFieldInput, 'actual movement or authoritative held field input');
        console.log(
            JSON.stringify({
                passed: true,
                reloadRole,
                survivorFloor,
                before: {
                    seat: before.seat,
                    confirmed: before.confirmed,
                    mode: before.mode,
                    xy: before.xy,
                },
                after: {
                    seat: after.seat,
                    confirmed: after.confirmed,
                    mode: after.mode,
                    epoch: after.epoch,
                    active: after.active,
                    xy: after.xy,
                },
                held: { confirmed: held.confirmed, xy: held.xy, acceptedFieldInput, movedDistance },
                moved: { confirmed: moved.confirmed, xy: moved.xy },
                errors,
            }),
        );
    } finally {
        await browser.close();
        for (const ws of relay.clients) {
            ws.terminate();
        }
        await new Promise((r) => relay.close(r));
    }
})().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
