import { connectMesh } from '../src/net/mesh.js';
import { MatchResume } from '../src/net/match-resume.js';
import { memoryAdapter } from '../vendor/gamekit/save.js';
import { createNostrSignaler } from '../vendor/gamekit/transport.js';
import { createSimulationHost } from '../vendor/gamekit/simulation-host.js';
import { FRAME_BYTES } from '../src/sim/frame.js';

// Local signed Nostr relay fixture. Real RTC data channels, no internet or
// artificial match state. Shorter wall-clock pauses do not set product grace.
class Relay extends EventTarget {
    static sockets = new Set();
    readyState = 0;
    constructor() {
        super();
        Relay.sockets.add(this);
        queueMicrotask(() => {
            if (this.readyState === 0) {
                this.readyState = 1;
                this.dispatchEvent(new Event('open'));
            }
        });
    }
    deliver(value) {
        if (this.readyState === 1) {
            this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) }));
        }
    }
    send(text) {
        const [type, ...args] = JSON.parse(text);
        if (type === 'REQ') {
            [this.subscription, this.filter] = args;
            queueMicrotask(() => this.deliver(['EOSE', this.subscription]));
        } else if (type === 'EVENT') {
            const event = args[0];
            queueMicrotask(() => {
                this.deliver(['OK', event.id, true, '']);
                const topic = event.tags.find((tag) => tag[0] === 'd')?.[1];
                for (const socket of Relay.sockets) {
                    if (socket.filter?.['#d']?.includes(topic)) {
                        socket.deliver(['EVENT', socket.subscription, event]);
                    }
                }
            });
        }
    }
    close() {
        if (this.readyState !== 3) {
            this.readyState = 3;
            Relay.sockets.delete(this);
            this.dispatchEvent(new Event('close'));
        }
    }
}

const assert = (condition, reason) => {
    if (!condition) {
        throw new Error(reason);
    }
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const adapters = Array.from({ length: 3 }, () => memoryAdapter());
const peers = new Map();
const failures = [];
const version = 'reconnect-' + crypto.randomUUID();
const query = new URL(globalThis.location.href).searchParams;
const reloading = query.get('seat') === 'host' ? 0 : 1;
const realtime = query.get('runtime') === 'realtime';
async function open(index, reload = false) {
    const store = await MatchResume.open(adapters[index]);
    const pending = [];
    let host;
    function deliver(packet) {
        if (host) {
            host.send(packet);
        } else {
            pending.push(packet);
        }
    }
    const link = await connectMesh({
        version,
        invite: reload ? undefined : { role: index === 0 ? 'host' : 'join', room: '7801', playerCount: 3 },
        resumeMatch: reload ? store.value : undefined,
        resumeStore: store,
        rtcConfig: { iceServers: [] },
        signalerFactory: (options) =>
            createNostrSignaler({
                ...options,
                relays: ['wss://fixture.invalid'],
                WebSocketImpl: Relay,
                publishIntervalMs: 0,
            }),
        onMessage: (from, bytes) => deliver({ type: 'peer-data', from, bytes }),
        onDisconnect: (from) => deliver({ type: 'peer-lost', from }),
        onRoomEvent: (value) => deliver({ type: 'peer-room-event', value }),
    });
    const peer = { link, host: null, match: null };
    peers.set(index, peer);
    host = await createSimulationHost({
        runtimeModuleUrl: new URL('../src/sim/runtime.js', import.meta.url).href,
        workerUrl: new URL('../vendor/gamekit/simulation-host-worker.js', import.meta.url).href,
        frameBytes: FRAME_BYTES,
        mode: 'auto',
        init: {
            manual: !realtime,
            reportMatch: true,
            peer: {
                id: link.id,
                ids: link.ids,
                matchId: link.matchId,
                humanCount: link.humanCount,
                roomMeta: link.roomMeta,
                version,
            },
        },
        onEvent(event) {
            if (event.type === 'peer-data') {
                link.send(event.to, event.bytes);
            } else if (event.type === 'peer-room-control') {
                void link.roomCommand(event.value);
            } else if (event.type === 'match') {
                peer.match = event.value;
            } else if (event.type === 'peer-failed') {
                failures.push(event.value);
            }
        },
        onError(error) {
            failures.push(String(error));
        },
    });
    peer.host = host;
    for (const packet of pending) {
        host.send(packet);
    }
    return peer;
}
async function pulse(count, until) {
    for (let i = 0; i < count; i++) {
        for (const peer of peers.values()) {
            if (!realtime) {
                peer.host?.send({ type: 'advance', ticks: 1 });
            }
        }
        await wait(realtime ? 50 : 35);
        if (failures.length) {
            throw new Error(failures.join('; '));
        }
        if (until?.()) {
            return;
        }
    }
    assert(!until, 'condition not reached within fixture pulses');
}
async function scenario() {
    await Promise.all(adapters.map((_, index) => open(index)));
    assert(
        [...peers.values()].every(({ host, link }) => host.mode !== 'inline' && link.ids.length === 4),
        'real Worker + three humans and one bot',
    );
    await pulse(200, () => [...peers.values()].every(({ match }) => match?.net?.confirmedTick >= 50));
    const old = peers.get(reloading);
    const before = {
        id: old.link.id,
        seat: old.match.seat,
        tick: old.match.net.confirmedTick,
        matchId: old.match.matchId,
    };
    old.host.send({ type: 'walk', scene: 'village', id: 1 });
    old.host.send({ type: 'walk', id: 1, move: { x: 1, y: 0 } });
    await pulse(15);
    old.host.send({ type: 'walk', id: 1 });
    const oldState = old.match.world.players.find((p) => p.id === before.id);
    old.host.close();
    old.link.close();
    peers.delete(reloading);
    // Let the original two-device majority progress under the existing policy.
    await pulse(200, () =>
        [...peers.values()].every(
            ({ match }) => match?.net?.confirmedTick > before.tick + 20 && !match.net.activeIds.includes(before.id),
        ),
    );
    const live = peers.get(reloading === 0 ? 1 : 0).match.net.confirmedTick;
    const restored = await open(reloading, true);
    assert(restored.link.roomMeta.resumed && restored.link.id === before.id, 'authenticated original signer');
    assert(restored.link.matchId === before.matchId, 'original game seed');
    await pulse(300, () =>
        [...peers.values()].every(
            ({ match }) =>
                match?.net?.ready && match.net.confirmedTick > live && match.net.activeIds.includes(before.id),
        ),
    );
    assert(restored.match.seat === before.seat, 'original seat');
    const own = restored.match.world.players.find((p) => p.id === before.id);
    assert(own && oldState, 'original actor exists');
    return {
        passed: true,
        humans: 3,
        realtime,
        bots: 1,
        hostModes: [...peers.values()].map(({ host }) => host.mode),
        beforeTick: before.tick,
        liveTick: live,
        afterTick: restored.match.net.confirmedTick,
        epoch: restored.match.net.epoch,
        originalSeat: before.seat,
        restoredSeat: restored.match.seat,
        activeHumans: restored.match.net.activeIds.length,
        failures,
    };
}
try {
    const result = await scenario();
    globalThis.document.querySelector('#result').textContent = JSON.stringify(result);
} catch (error) {
    globalThis.document.querySelector('#result').textContent = JSON.stringify({
        passed: false,
        error: String(error),
        failures,
    });
} finally {
    for (const { host, link } of peers.values()) {
        host?.close();
        link.close();
    }
}
