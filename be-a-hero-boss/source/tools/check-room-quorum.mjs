import assert from 'node:assert/strict';
import { createPeerSync } from '../src/net/rollback.js';
import { createReplicaWorld } from '../src/session/replica.js';
import { STEP_MS } from '../src/sim/frame.js';

// Deterministic same-worker contract test. Physical network timing is not measured.
class Network {
    constructor(humanCount) {
        this.humans = ['A', 'B', 'C', 'D'].slice(0, humanCount);
        this.ids = [...this.humans, ...Array.from({ length: 4 - humanCount }, (_, i) => 'bot/' + (humanCount + i))];
        this.peers = new Map();
        this.packets = [];
        this.now = 0;
        this.failures = [];
        this.groups = [this.humans];
        for (const id of this.humans) {
            this.open(id);
        }
    }
    connected(a, b) {
        return this.groups.some((group) => group.includes(a) && group.includes(b));
    }
    open(id) {
        const thisHumanCount = this.humans.length;
        const hashes = new Map();
        const confirmed = [];
        const events = [];
        const world = createReplicaWorld({
            id,
            ids: this.ids,
            humanCount: this.humans.length,
            matchId: 'quorum',
            onConfirm: (tick, summary) => confirmed.push({ tick, winner: summary.winner }),
            onEvent: (event) => events.push(event),
        });
        const sync = createPeerSync({
            id,
            ids: this.ids,
            humanCount: this.humans.length,
            matchId: 'quorum',
            roomMeta: {
                localPlayerId: id,
                matchId: 'quorum',
                sessionId: 'transport-quorum',
                epoch: 1,
                players: this.humans,
                coordinatorId: this.humans[0],
                resumed: false,
                connectedPlayers: this.humans.filter((p) => p !== id),
            },
            roomCommand: (value) => {
                if (value.op === 'mesh') {
                    queueMicrotask(() =>
                        sync.roomEvent({
                            op: 'mesh-result',
                            request: value.request,
                            error: value.participants.every((peer) => this.connected(id, peer))
                                ? undefined
                                : 'not connected',
                        }),
                    );
                }
            },
            world: {
                ...world,
                step(actions, tick, active) {
                    assert(
                        active.length >= Math.floor(thisHumanCount / 2) + 1,
                        'subquorum simulation step is forbidden',
                    );
                    world.step(actions, tick, active);
                    hashes.set(tick, world.hash());
                },
            },
            send: (to, bytes) => {
                if (this.connected(id, to)) {
                    this.packets.push({ from: id, to, bytes: bytes.slice() });
                }
            },
            onInvalid: (reason) => this.failures.push({ id, reason }),
        });
        this.peers.set(id, { world, sync, hashes, confirmed, events });
    }
    split(groups) {
        const before = this.groups;
        this.groups = groups;
        this.packets = this.packets.filter(({ from, to }) => this.connected(from, to));
        for (const [id, { sync }] of this.peers) {
            for (const peer of this.humans.filter((p) => p !== id)) {
                const was = before.some((group) => group.includes(id) && group.includes(peer));
                const live = this.connected(id, peer);
                if (was !== live) {
                    sync.roomEvent({ type: live ? 'peer-connected' : 'peer-disconnected', peerId: peer });
                }
            }
        }
    }
    async pump(count) {
        for (let i = 0; i < count; i++) {
            this.now += STEP_MS;
            const due = this.packets;
            this.packets = [];
            for (const { from, to, bytes } of due) {
                this.peers.get(to).sync.receive(from, bytes);
            }
            for (const { sync } of this.peers.values()) {
                sync.advance(this.now, []);
            }
            await Promise.resolve();
        }
    }
    status(id) {
        return this.peers.get(id).sync.status();
    }
    close() {
        for (const { world, sync } of this.peers.values()) {
            sync.close();
            world.close();
        }
    }
}
const four = new Network(4);
try {
    // Three workers finish terrain generation first. Their majority cannot
    // start the game or time out the fourth before its first checkpoint.
    const buffered = [];
    for (; four.now < 25000; four.now += STEP_MS) {
        const due = four.packets;
        four.packets = [];
        for (const { from, to, bytes } of due) {
            if (to === 'D') {
                buffered.push({ from, to, bytes });
            } else {
                four.peers.get(to).sync.receive(from, bytes);
            }
        }
        for (const id of ['A', 'B', 'C']) {
            four.peers.get(id).sync.advance(four.now, []);
            assert.equal(four.status(id).tick, 0);
        }
    }
    assert.deepEqual(four.failures, []);
    four.packets.unshift(...buffered);
    await four.pump(100);
    const before = four.humans.map((id) => four.status(id).confirmedTick);
    const tickBefore = four.humans.map((id) => four.status(id).tick);
    const eventsBefore = four.humans.map((id) => four.peers.get(id).events.length);
    assert(before.every((t) => t > 40));
    four.split([
        ['A', 'B'],
        ['C', 'D'],
    ]);
    await four.pump(40);
    assert(
        four.humans.every(
            (id, i) =>
                four.status(id).paused &&
                four.status(id).confirmedTick === before[i] &&
                four.status(id).tick === tickBefore[i] &&
                four.peers.get(id).events.length === eventsBefore[i],
        ),
    );
    four.split([['A', 'B', 'C'], ['D']]);
    await four.pump(140);
    const majority = ['A', 'B', 'C'].map((id) => four.status(id));
    assert(
        majority.every((s) => !s.invalid && !s.paused && s.confirmedTick > Math.max(...before)),
        JSON.stringify({ before, majority, failures: four.failures }),
    );
    const through = Math.min(...majority.map((s) => s.confirmedTick));
    const hashes = ['A', 'B', 'C'].map((id) => four.peers.get(id).hashes.get(through));
    assert(hashes[0] !== undefined && hashes.every((h) => h === hashes[0]));
    assert(four.status('D').paused);
    assert.deepEqual(four.failures, []);
    console.log('Original 4-human quorum: 2+2 both freeze; 3 reunited peers confirmed and hashed', through);
} finally {
    four.close();
}
const two = new Network(2);
try {
    await two.pump(100);
    const before = two.status('A').confirmedTick;
    const tickBefore = two.humans.map((id) => two.status(id).tick);
    const eventsBefore = two.humans.map((id) => two.peers.get(id).events.length);
    const confirmedBefore = two.humans.map((id) => two.peers.get(id).confirmed.length);
    assert(before > 40);
    two.split([['A'], ['B']]);
    await two.pump(100);
    assert(two.status('A').paused && two.status('A').confirmedTick === before);
    assert(two.status('A').activeIds.length === 2);
    assert.deepEqual(two.failures, []);
    await two.pump(200);
    assert.deepEqual(two.failures, [], 'no premature void before existing 15s timeout');
    await two.pump(1);
    assert.equal(two.failures.length, 2, 'both original devices void exactly after the existing timeout');
    assert(
        two.humans.every(
            (id, i) =>
                two.status(id).invalid &&
                two.status(id).tick === tickBefore[i] &&
                two.peers.get(id).events.length === eventsBefore[i] &&
                two.peers.get(id).confirmed.length === confirmedBefore[i],
        ),
    );
    console.log(
        'Original 2-human quorum: bots never count; no solo progress, new confirmed events or rewards; both void only after 15s.',
    );
} finally {
    two.close();
}
