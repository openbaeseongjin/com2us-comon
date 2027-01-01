import { atCastleGate } from './fixtures/castle.mjs';
import assert from 'node:assert/strict';
import { createPeerSync } from '../src/net/rollback.js';
import { createReplicaWorld } from '../src/session/replica.js';
import { STEP_MS } from '../src/sim/frame.js';

const ids = ['A', 'B', 'C', 'D'];
const split = (from, to) => from < 'C' !== to < 'C';
const isolateHost = (from, to) => from === 'A' || to === 'A';
const together = () => false;
// Passing a non-first seat catches accidental use of the online coordinator
// or GameKit's default local ID. No startup handshake or dummy packet is due.
function checkLocal() {
    const id = ids[2];
    let current = 0,
        confirmed = 0;
    const batches = [];
    const sync = createPeerSync({
        local: true,
        id,
        ids,
        matchId: 'local-rollback-test',
        send() {
            assert.fail('local session attempted network I/O');
        },
        onInvalid: assert.fail,
        world: {
            save: () => ({ tick: current }),
            load(state) {
                current = state.tick;
            },
            step(actions, tick, active) {
                assert.equal(tick, current + 1);
                assert.deepEqual(active, [id]);
                assert.deepEqual([...actions.keys()], [id]);
                batches.push(actions.get(id));
                current = tick;
            },
            confirm(tick) {
                assert.equal(tick, confirmed + 1);
                assert.equal(tick, current);
                confirmed = tick;
            },
        },
    });
    try {
        for (let i = 0; i < 100; i++) {
            const actions =
                i % 3 === 1
                    ? []
                    : [
                          { type: 'input', value: { attackPressed: true, moveX: 0.5 } },
                          { type: 'world', intent: 'equip', item: 'sword', level: i % 5 },
                      ];
            const result = sync.advance(i * STEP_MS, actions);
            assert.deepEqual(batches[i], actions);
            assert.equal(batches.length, i + 1);
            assert.equal(result.tick, i + 1);
            assert.equal(result.confirmedTick, i + 1);
            assert.equal(confirmed, i + 1);
            assert.equal(result.paused, false);
            assert.equal(result.invalid, false);
        }
    } finally {
        sync.close();
    }
}
checkLocal();
console.log('Local GameKit: one immediate confirmed step per pulse, all 100 batches preserved.');
function network({ timeout = 15000 } = {}) {
    const peers = new Map(),
        failures = [],
        history = new Map();
    let n = 0,
        queue = [],
        cut = together;
    for (const id of ids) {
        const matchId = 'rollback-test';
        const world = createReplicaWorld({ id, ids, matchId });
        atCastleGate(world, ['B'], 0);
        const confirmed = new Map();
        history.set(id, confirmed);
        let boundary = 0;
        const sync = createPeerSync({
            id,
            ids,
            matchId,
            splitTimeoutMs: timeout,
            world: {
                ...world,
                step(actions, tick, active) {
                    world.step(actions, tick, active);
                    if (tick > boundary) {
                        confirmed.set(tick, world.hash());
                    }
                },
                confirm(tick) {
                    assert.ok(tick > boundary);
                    assert.ok(tick <= world.save().tick, 'cannot confirm unexecuted frame');
                    boundary = tick;
                    world.confirm(tick);
                },
            },
            send(to, bytes) {
                if (!cut(id, to)) {
                    queue.push({ from: id, to, bytes: bytes.slice(), due: n + (id === 'B' ? 3 : 1) });
                }
            },
            onInvalid(reason) {
                failures.push({ id, reason });
            },
        });
        peers.set(id, { sync, world });
    }
    return {
        failures,
        assertAdmission() {
            for (const { world } of peers.values()) {
                assert.equal(world.summary().challenge?.playerId, 'B');
            }
        },
        partition(block) {
            cut = block;
        },
        status() {
            return [...peers.values()].map(({ sync }) => sync.status());
        },
        check(group = ids) {
            const end = Math.min(...group.map((id) => peers.get(id).sync.status().confirmedTick));
            assert.ok(end > 0);
            for (const id of group) {
                assert.equal(history.get(id).get(end), history.get(group[0]).get(end), id + ' diverged at ' + end);
            }
            return end;
        },
        async run(count) {
            for (let i = 0; i < count; i++) {
                n++;
                const due = queue.filter((p) => p.due <= n);
                queue = queue.filter((p) => p.due > n);
                for (const { from, to, bytes } of due) {
                    peers.get(to).sync.receive(from, bytes);
                }
                for (const [id, { sync }] of peers) {
                    const actions =
                        id === 'B'
                            ? [{ type: 'input', value: { moveX: n <= 10 ? 0 : n % 2, moveY: 0, aimBoss: true } }]
                            : [{ type: 'move', x: Math.floor(n / 10) % 2, y: 0 }];
                    sync.advance(n * STEP_MS, actions);
                }
                await Promise.resolve();
            }
        },
        close() {
            for (const { sync, world } of peers.values()) {
                sync.close();
                world.close();
            }
        },
    };
}

const room = network();
try {
    await room.run(48);
    room.assertAdmission();
    assert.ok(room.status().some((s) => s.rollbacks > 0));
    const pre = room.check();
    room.partition(split);
    await room.run(45);
    const stop = room.status();
    assert.ok(stop.every((s) => s.paused));
    await room.run(35);
    assert.deepEqual(room.status(), stop);
    room.partition(together);
    await room.run(55);
    assert.ok(room.check() > pre + 30);
    const previous = room.check();
    room.partition(isolateHost);
    await room.run(132);
    assert.ok(
        room
            .status()
            .slice(1)
            .every((s) => s.coordinatorId !== 'A' && s.activeIds.length === 3),
    );
    const majority = room.check(ids.slice(1));
    assert.ok(majority > previous + 15);
    room.partition(together);
    await room.run(95);
    assert.deepEqual(room.failures, []);
    assert.ok(room.status().every((s) => s.coordinatorId !== 'A' && s.activeIds.length === 4));
    assert.ok(room.check() > majority);
} finally {
    room.close();
}

const lost = network({ timeout: 1300 });
try {
    await lost.run(12);
    lost.partition(split);
    await lost.run(75);
    assert.equal(lost.failures.length, 4);
    assert.ok(lost.status().every((s) => s.invalid && s.paused));
    const at = lost.status();
    lost.partition(together);
    await lost.run(4);
    assert.deepEqual(lost.status(), at);
} finally {
    lost.close();
}
console.log(
    'Rollback: 4 real worlds, delayed input, 2:2 freeze / resume / timeout, host transfer and stale host recovery passed.',
);
