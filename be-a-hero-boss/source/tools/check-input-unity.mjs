import { atCastleGate } from './fixtures/castle.mjs';
import assert from 'node:assert/strict';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';
import { createPeerSync } from '../src/net/rollback.js';
import { createReplicaWorld } from '../src/session/replica.js';
import { STEP_MS } from '../src/sim/frame.js';
import { equipSword } from './fixtures/sword.mjs';

const ids = ['A', 'B', 'C', 'D'];
const inputDelayTicks = 2;
const matchId = 'input-unity';
const codec = createValueCodec({ omitUndefined: true });
const digest = (state) => hashBytes(codec.encode(state));
// Allow the challenger to cross the larger arena before the delayed swing.
const attackTick = 46;
const limit = attackTick + 13;

// B keeps moving inside the gate, then releases on source tick 5. The release
// applies on tick 8, so the sixth stationary tick is 13 on every replica.
// B is an AI in solo and a real GameKit sender online. C is the local human.
function decide(tick, i) {
    if (i === 1 && tick === 0) {
        return { type: 'input', value: { moveY: -1 } };
    }
    if (tick < 5 || tick >= attackTick + 7) {
        return null;
    }
    if (i === 1) {
        if (tick < 11) {
            return { type: 'input', value: { moveY: 0 } };
        }
        return {
            type: 'input',
            value: {
                moveX: 0,
                moveY: tick < attackTick - 1 ? -1 : 0,
                aimBoss: true,
                attackPressed: tick === attackTick,
            },
        };
    }
    if (![5, 8, 12].includes(tick)) {
        return null;
    }
    return { type: 'move', x: tick === 8 ? 0 : i === 0 ? -1 : 1, y: i === 3 ? -1 : 0 };
}
function commands(tick, i) {
    const action = decide(tick, i);
    return action ? [action] : [];
}

const pending = [],
    peers = new Map();
let frame = 0;
function runSeat(id, local) {
    const tape = new Map(),
        history = new Map(),
        sent = new Set();
    const world = createReplicaWorld({
        id,
        ids,
        matchId,
        local,
        inputDelayTicks,
        decide,
        onInputs(tick, map) {
            tape.set(tick, structuredClone(map));
        },
    });
    equipSword(world, 'B');
    atCastleGate(world, ['B'], 0);
    const sync = createPeerSync({
        id,
        ids,
        local,
        matchId,
        version: 'unity',
        onInvalid: assert.fail,
        send(to, bytes) {
            assert.ok(!local, 'Local play attempted network I/O');
            pending.push({ from: id, to, bytes: bytes.slice(), at: frame + (id === 'B' ? 3 : 1) });
            return true;
        },
        world: {
            ...world,
            step(map, tick, active) {
                world.step(map, tick, active);
                const state = world.save();
                // Controller identity is expected to differ. Compare only simulation
                // state and scheduled actions, including the unconsumed queue.
                history.set(tick, {
                    hash: digest(state.match),
                    queue: state.queue,
                    challenge: state.match.challenge?.playerId,
                    damage: world.snapshot('B').battle?.damageDealt,
                });
            },
        },
    });
    return {
        sync,
        tape,
        history,
        advance() {
            const tick = sync.status().tick;
            const input = sent.has(tick) ? [] : commands(tick, ids.indexOf(id));
            sent.add(tick);
            sync.advance(1000 + frame * STEP_MS, input);
        },
        close() {
            sync.close();
            world.close();
        },
    };
}
function compare() {
    const local = runSeat('C', true);
    try {
        for (const id of ids) {
            peers.set(id, runSeat(id, false));
        }
        for (frame = 0; frame < 120; frame++) {
            for (let i = 0; i < pending.length;) {
                const p = pending[i];
                if (p.at > frame) {
                    i++;
                    continue;
                }
                peers.get(p.to).sync.receive(p.from, p.bytes);
                pending.splice(i, 1);
            }
            local.advance();
            for (const peer of peers.values()) {
                peer.advance();
            }
            if ([...peers.values()].every((p) => p.sync.status().confirmedTick >= limit)) {
                break;
            }
        }
        assert.ok(local.sync.status().confirmedTick >= limit);
        assert.ok(
            [...peers.values()].some((p) => p.sync.status().rollbacks > 0),
            'Expected a real rollback',
        );
        for (let tick = 1; tick <= limit; tick++) {
            const expected = new Map(ids.map((id, i) => [id, commands(tick - 1 - inputDelayTicks, i)]));
            assert.deepEqual(local.tape.get(tick), expected, 'Local action delay at ' + tick);
            for (const [id, peer] of peers) {
                assert.ok(peer.sync.status().confirmedTick >= tick);
                assert.deepEqual(peer.tape.get(tick), expected, 'Peer ' + id + ' action delay at ' + tick);
                assert.deepEqual(
                    peer.history.get(tick),
                    local.history.get(tick),
                    'Peer ' + id + ' diverged at ' + tick,
                );
            }
        }
        assert.equal(local.history.get(12).challenge, undefined);
        assert.equal(local.history.get(13).challenge, 'B');
        assert.ok(local.history.get(limit).damage > 0, 'No combat after delayed challenge');
    } finally {
        local.close();
        for (const peer of peers.values()) {
            peer.close();
        }
    }
}

// A disconnect cancels pending human commands. The AI's first command must
// wait the same two ticks, including across save/load and replay.
function takeover() {
    const move = { type: 'input', value: { moveY: -1 } };
    const tape = new Map();
    const world = createReplicaWorld({
        id: 'A',
        ids,
        matchId,
        inputDelayTicks,
        decide: (tick, i) => (tick === 1 && i === 1 ? move : null),
        onInputs(tick, map) {
            tape.set(tick, structuredClone(map));
        },
    });
    atCastleGate(world, ['B'], 0);
    const dropped = ids.filter((id) => id !== 'B');
    try {
        world.step(new Map([['B', [{ type: 'input', value: { moveX: 1 } }]]]), 1, ids);
        world.step(new Map(), 2, dropped);
        const saved = world.save();
        assert.ok(world.validate(saved));
        assert.equal(saved.queue.length, 1);
        assert.deepEqual(saved.queue[0].packet.action, move);
        const replay = () => {
            world.step(new Map(), 3, dropped);
            assert.equal(world.summary().challenge, null);
            assert.equal(world.summary().world.players[1].waitMs, 3 * STEP_MS);
            assert.deepEqual(tape.get(3).get('B'), []);
            world.step(new Map(), 4, dropped);
            assert.equal(world.summary().world.players[1].waitMs, 0);
            assert.deepEqual(tape.get(4).get('B'), [move]);
            return world.hash();
        };
        const hash = replay();
        world.load(saved);
        assert.equal(replay(), hash);
    } finally {
        world.close();
    }
}
compare();
takeover();
console.log(
    'Same delayed inputs, pending queues and simulation hashes across local AI and 4 GameKit peers, including rollback and takeover replay.',
);
