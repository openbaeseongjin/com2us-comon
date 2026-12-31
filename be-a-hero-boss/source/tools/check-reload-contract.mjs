import assert from 'node:assert/strict';
import { createPeerSync } from '../src/net/rollback.js';
import { createReplicaWorld } from '../src/session/replica.js';
import { STEP_MS } from '../src/sim/frame.js';

const reloading = process.argv[2] ?? 'B';
const humanCount = Number(process.argv[3] ?? 4);
const partial = process.argv[4] === 'partial';
assert(!partial || (humanCount === 4 && reloading !== 'D'));
const humans = ['A', 'B', 'C', 'D'].slice(0, humanCount);
const ids = [...humans, ...Array.from({ length: 4 - humanCount }, (_, i) => 'bot/' + (humanCount + i))];
const matchId = 'fresh-session-reload-test';
const sdkSessionId = 'transport-session-distinct-from-match';
const roomCommands = [];
const peers = new Map();
const failures = [];
let now = 0;
let packets = [];
const blocked = new Set();
const edge = (a, b) => [a, b].sort().join('/');
const connected = (a, b) => peers.has(b) && !blocked.has(edge(a, b));

function open(id, resumedRoom = null) {
    const world = createReplicaWorld({ id, ids, matchId, humanCount });
    const hashes = new Map();
    let highestLoaded = 0;
    let firstLoaded = null;
    let firstStepped = null;
    let staleControls = 0;
    const sync = createPeerSync({
        id,
        ids,
        matchId,
        humanCount,
        roomMeta: {
            localPlayerId: id,
            matchId,
            sessionId: sdkSessionId,
            epoch: resumedRoom?.epoch ?? 1,
            players: humans,
            connectedPlayers: humans.filter((peer) => peer !== id && (!resumedRoom || connected(id, peer))),
            coordinatorId: resumedRoom?.coordinatorId ?? ids[0],
            resumed: !!resumedRoom,
        },
        roomCommand(value) {
            roomCommands.push({ id, value });
            if (value.op === 'mesh') {
                queueMicrotask(() => sync.roomEvent({ op: 'mesh-result', request: value.request }));
            }
        },
        world: {
            ...world,
            load(state) {
                highestLoaded = Math.max(highestLoaded, state.tick);
                firstLoaded ??= state.tick;
                world.load(state);
                hashes.set(state.tick, world.hash());
            },
            step(actions, tick, active) {
                assert(active.length >= Math.floor(humanCount / 2) + 1, 'subquorum simulation step is forbidden');
                firstStepped ??= tick;
                if (actions.get(reloading)?.some((action) => action.x === 0.1234)) {
                    staleControls++;
                }
                world.step(actions, tick, active);
                hashes.set(tick, world.hash());
            },
        },
        send(to, bytes) {
            if (connected(id, to)) {
                packets.push({ from: id, to, bytes: bytes.slice() });
            }
        },
        onInvalid(reason) {
            failures.push({ id, reason });
        },
    });
    peers.set(id, {
        world,
        sync,
        hashes,
        loaded: () => highestLoaded,
        firstLoaded: () => firstLoaded,
        firstStepped: () => firstStepped,
        staleControls: () => staleControls,
    });
}

async function pump(count) {
    for (let i = 0; i < count; i++) {
        now += STEP_MS;
        const due = packets;
        packets = [];
        for (const { from, to, bytes } of due) {
            peers.get(to)?.sync.receive(from, bytes);
        }
        for (const [id, { sync }] of peers) {
            const x = id === reloading && sync.status().status === 'resynchronizing' ? 0.1234 : -1;
            sync.advance(now, [{ type: 'move', x, y: 0 }]);
        }
        await Promise.resolve();
    }
}

function close(id) {
    const prior = peers.get(id);
    prior.sync.close();
    prior.world.close();
    peers.delete(id);
    packets = packets.filter((packet) => packet.from !== id && packet.to !== id);
    for (const { sync } of peers.values()) {
        sync.disconnect(id);
        sync.roomEvent({ type: 'peer-disconnected', peerId: id });
    }
}

for (const id of humans) {
    open(id);
}
try {
    await pump(120);
    if (partial) {
        close('D');
        await pump(140);
    }
    const before = peers.get(reloading).sync.status();
    assert.ok(before.confirmedTick > 40);
    close(reloading);
    await pump(partial ? 40 : 140);
    const live = peers.get(humans.find((id) => id !== reloading)).sync.status();
    if (partial) {
        assert(live.paused && live.confirmedTick >= before.confirmedTick - 2);
        assert.equal(live.activeIds.includes('D'), false);
    } else {
        assert.ok(live.confirmedTick > before.confirmedTick);
        assert.equal(live.activeIds.includes(reloading), false);
    }
    const resumedRoom = {
        localPlayerId: reloading,
        sessionId: matchId,
        epoch: before.epoch,
        players: humans,
        coordinatorId: before.coordinatorId,
    };
    const latePeer = partial ? humans.find((id) => id !== reloading && id !== 'D' && id !== live.coordinatorId) : null;
    if (latePeer) {
        blocked.add(edge(reloading, latePeer));
    }
    open(reloading, resumedRoom);
    for (const [id, { sync }] of peers) {
        if (id !== reloading && id !== latePeer) {
            sync.roomEvent({ type: 'peer-connected', peerId: reloading });
        }
    }
    assert.equal(peers.get(reloading).sync.status().tick, 0);
    if (latePeer) {
        await pump(20);
        assert.equal(peers.get(reloading).sync.status().tick, 0);
        assert(peers.get(reloading).sync.status().paused);
        blocked.delete(edge(reloading, latePeer));
        peers.get(reloading).sync.roomEvent({ type: 'peer-connected', peerId: latePeer });
        peers.get(latePeer).sync.roomEvent({ type: 'peer-connected', peerId: reloading });
    }
    await pump(240);
    const record = [...peers].map(([id, p]) => ({ id, ...p.sync.status(), loaded: p.loaded() }));
    console.log(JSON.stringify(record), failures);
    const after = peers.get(reloading).sync.status();
    const resumed = peers.get(reloading);
    assert.ok(resumed.firstLoaded() >= live.confirmedTick, 'must restore a donor state rather than restart');
    assert.ok(resumed.firstStepped() > resumed.firstLoaded(), 'must not execute any fresh-world ticks');
    assert.ok(
        [...peers.values()].every((p) => p.staleControls() === 0),
        'bootstrap must discard input captured before recovery',
    );
    assert.deepEqual(failures, []);
    assert(roomCommands.some(({ value }) => value.op === 'roster' && value.value.epoch > 0));
    assert.ok(after.confirmedTick > live.confirmedTick);
    assert.ok(after.activeIds.includes(reloading));
    if (partial) {
        assert.equal(after.activeIds.length, 3);
    }
    const boundary = Math.min(...record.map((s) => s.confirmedTick));
    const hashes = record.map(({ id }) => peers.get(id).hashes.get(boundary));
    assert.ok(
        hashes.every((hash) => hash !== undefined && hash === hashes[0]),
        'same confirmed history',
    );
} finally {
    for (const id of [...peers.keys()]) {
        close(id);
    }
}
