import assert from 'node:assert/strict';
import { createPeerSync } from '../src/net/rollback.js';
import { createReplicaWorld } from '../src/session/replica.js';
import { STEP_MS } from '../src/sim/frame.js';

const ids = ['A', 'B', 'C', 'D'];
const matchId = 'fresh-session-reload-test';
const peers = new Map();
const failures = [];
let now = 0;
let packets = [];

function open(id, resumedRoom = null) {
    const world = createReplicaWorld({ id, ids, matchId });
    const hashes = new Map();
    let highestLoaded = 0;
    let firstLoaded = null;
    let firstStepped = null;
    let staleControls = 0;
    const sync = createPeerSync({
        id,
        ids,
        matchId,
        resumedRoom,
        world: {
            ...world,
            load(state) {
                highestLoaded = Math.max(highestLoaded, state.tick);
                firstLoaded ??= state.tick;
                world.load(state);
                hashes.set(state.tick, world.hash());
            },
            step(actions, tick, active) {
                firstStepped ??= tick;
                if (actions.get('B')?.some((action) => action.x === 0.1234)) {
                    staleControls++;
                }
                world.step(actions, tick, active);
                hashes.set(tick, world.hash());
            },
        },
        send(to, bytes) {
            if (peers.has(to)) {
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
            const x = id === 'B' && sync.status().status === 'resynchronizing' ? 0.1234 : -1;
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
    }
}

for (const id of ids) {
    open(id);
}
try {
    await pump(120);
    const before = peers.get('B').sync.status();
    assert.ok(before.confirmedTick > 40);
    close('B');
    await pump(140);
    const live = peers.get('A').sync.status();
    assert.ok(live.confirmedTick > before.confirmedTick);
    assert.equal(live.activeIds.includes('B'), false);
    const resumedRoom = {
        localPlayerId: 'B',
        sessionId: matchId,
        epoch: before.epoch,
        players: ids,
        coordinatorId: before.coordinatorId,
    };
    open('B', resumedRoom);
    assert.equal(peers.get('B').sync.status().tick, 0);
    await pump(240);
    const record = [...peers].map(([id, p]) => ({ id, ...p.sync.status(), loaded: p.loaded() }));
    console.log(JSON.stringify(record), failures);
    const after = peers.get('B').sync.status();
    const resumed = peers.get('B');
    assert.ok(resumed.firstLoaded() >= live.confirmedTick, 'must restore a donor state rather than restart');
    assert.ok(resumed.firstStepped() > resumed.firstLoaded(), 'must not execute any fresh-world ticks');
    assert.ok(
        [...peers.values()].every((p) => p.staleControls() === 0),
        'bootstrap must discard input captured before recovery',
    );
    assert.deepEqual(failures, []);
    assert.ok(after.confirmedTick > live.confirmedTick);
    assert.ok(after.activeIds.includes('B'));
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
