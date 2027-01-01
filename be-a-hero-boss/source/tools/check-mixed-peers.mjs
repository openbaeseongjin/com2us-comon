import assert from 'node:assert/strict';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';
import { createPeerSync } from '../src/net/rollback.js';
import { defaultDecisions } from '../src/session/inputs.js';
import { createReplicaWorld } from '../src/session/replica.js';
import { STEP_MS } from '../src/sim/frame.js';

const ids = ['A', 'B', 'C', 'D'];
const matchId = 'mixed-peers';
const finish = process.argv.includes('--finish');
const mapSeed = Number(process.argv.find((arg) => arg.startsWith('--seed='))?.slice(7) ?? 1);
const limit = 65;
const fiveMinutes = (5 * 60 * 1000) / STEP_MS;
// Allow for the full overland journey and retries, as in check-competition.
const finishLimit = (18 * 60 * 1000) / STEP_MS;
const codec = createValueCodec({ omitUndefined: true });

// Script only the human seats. Every bot makes its own decision from each
// replica's current snapshot, including when a delayed move causes rollback.
function move(tick, seat) {
    if (tick === 0 || tick === 6 || tick === 14) {
        return { type: 'move', x: seat === 1 ? 1 : -1, y: tick === 14 ? 1 : 0 };
    }
    return tick === 18 ? { type: 'move', x: 0, y: 0 } : null;
}

async function check(humanCount) {
    const humans = ids.slice(0, humanCount);
    const peers = new Map();
    const tape = [];
    // Record decisions for seats B/C once. Replay them as human commands
    // while the last seat continues deciding independently on every peer.
    function decide(tick, seat, read, state) {
        if (!finish) {
            return seat < humanCount ? move(tick, seat) : defaultDecisions(tick, seat, read, state);
        }
        const action = defaultDecisions(tick, seat, read, state);
        if (seat < humanCount) {
            (tape[tick] ??= [])[seat] = structuredClone(action);
        }
        return action;
    }
    let frame = 0,
        packets = [],
        isolate = false;
    function create(id, local) {
        const history = new Map();
        const options = { id, ids, matchId, mapSeed, local, ...(local ? {} : { humanCount }) };
        const world = createReplicaWorld({
            ...options,
            inputDelayTicks: finish ? 0 : 2,
            decide: local ? decide : undefined,
        });
        const sync = createPeerSync({
            ...options,
            onInvalid: assert.fail,
            send(to, bytes) {
                assert.ok(!local && to !== id && humans.includes(to), 'Only real peers may exchange packets');
                if (!isolate || (id !== 'A' && to !== 'A')) {
                    packets.push({ from: id, to, bytes: bytes.slice(), due: frame + (id === 'B' ? 3 : 1) });
                }
            },
            world: {
                ...world,
                step(inputs, tick, active) {
                    world.step(inputs, tick, active);
                    // Controller metadata differs. Game state includes events,
                    // all four seats and the shared world. Keep the queue too.
                    const { match, queue } = world.save();
                    history.set(tick, hashBytes(codec.encode({ match, queue })));
                },
            },
        });
        // A coordinator change may replay already sealed input ticks. GameKit carries
        // those commands over. Only read from the tape at a new input boundary.
        let sent = -1;
        let reached = 0;
        return {
            sync,
            world,
            history,
            advance() {
                const tick = sync.status().tick;
                const action =
                    tick === sent || tick < reached
                        ? null
                        : finish
                          ? tape[tick]?.[ids.indexOf(id)]
                          : move(tick, ids.indexOf(id));
                sent = tick;
                const status = sync.advance(frame * STEP_MS, action ? [action] : []);
                reached = Math.max(reached, status.tick);
            },
        };
    }
    async function run(count) {
        for (let i = 0; i < count; i++) {
            frame++;
            const due = packets.filter((p) => p.due <= frame);
            packets = packets.filter((p) => p.due > frame);
            for (const p of due) {
                peers.get(p.to).sync.receive(p.from, p.bytes);
            }
            for (const peer of peers.values()) {
                peer.advance();
            }
            await Promise.resolve();
        }
    }
    const local = create('A', true);
    try {
        for (const id of humans) {
            peers.set(id, create(id, false));
        }
        for (frame = 1; frame <= limit; frame++) {
            local.advance();
        }
        if (finish) {
            for (; !local.world.ended && frame <= finishLimit; frame++) {
                local.advance();
                if (frame === fiveMinutes && !local.world.ended) {
                    console.log('No winner at 300s. Continuing the same match to 1080s.');
                }
            }
            const winner = local.world.summary().winner;
            console.log('Solo replay', {
                mapSeed,
                elapsedSeconds: ((frame - 1) * STEP_MS) / 1000,
                winner,
                wonWithinFiveMinutes: !!winner && winner.tick <= fiveMinutes,
            });
            assert.ok(local.world.ended, 'No winner in eighteen minutes');
        }
        frame = 0;
        await run(limit + 15);
        const statuses = () => [...peers.values()].map((p) => p.sync.status());
        assert.ok(statuses().some((s) => s.rollbacks > 0) || humanCount === 1);
        for (const [id, peer] of peers) {
            const status = peer.sync.status();
            assert.deepEqual(status.activeIds, humans);
            assert.ok(status.confirmedTick >= limit);
            assert.ok(
                peer.world
                    .summary()
                    .world.players.slice(humanCount)
                    .every((p) => p.place === 'field'),
            );
            for (let tick = 1; tick <= limit; tick++) {
                assert.ok(local.history.has(tick));
                assert.equal(
                    peer.history.get(tick),
                    local.history.get(tick),
                    `Human count ${humanCount}, peer ${id} diverged at tick ${tick}`,
                );
            }
        }
        if (finish) {
            const winner = local.world.summary().winner;
            // An election uses control frames but never counts as progress in the game.
            // Wait for the actual confirmed game tick; keep the game-time limit above.
            let stagnant = 0;
            let through = 0;
            while (through < winner.tick && stagnant < 120) {
                await run(1);
                const next = Math.min(...statuses().map((s) => s.confirmedTick));
                stagnant = next > through ? 0 : stagnant + 1;
                through = next;
            }
            for (const [id, peer] of peers) {
                assert.ok(peer.sync.status().confirmedTick >= winner.tick);
                assert.deepEqual(peer.world.summary().winner, winner);
                for (let tick = limit + 1; tick <= winner.tick; tick++) {
                    assert.ok(local.history.has(tick));
                    assert.equal(peer.history.get(tick), local.history.get(tick), id + ' diverged at ' + tick);
                }
            }
            console.log('Victory confirmed on every device', winner);
        } else if (humanCount === 2) {
            isolate = true;
            await run(45);
            const stopped = statuses();
            assert.ok(stopped.every((s) => s.paused));
            await run(8);
            assert.deepEqual(statuses(), stopped);
            isolate = false;
            await run(32);
            assert.ok(statuses().every((s, i) => !s.paused && s.confirmedTick > stopped[i].confirmedTick));
        } else if (humanCount === 3) {
            isolate = true;
            await run(135);
            const [old, ...remaining] = statuses();
            assert.ok(old.paused);
            assert.equal(remaining[0].coordinatorId, remaining[1].coordinatorId);
            for (const id of ['B', 'C']) {
                assert.deepEqual(
                    peers
                        .get(id)
                        .world.save()
                        .streams.map((s) => s.source),
                    ['ai', 'remote', 'remote', 'ai'],
                );
            }
            for (const status of remaining) {
                assert.deepEqual(status.activeIds, ['B', 'C']);
                assert.notEqual(status.coordinatorId, 'A');
                assert.ok(status.confirmedTick > old.confirmedTick);
            }
            const through = Math.min(...remaining.map((s) => s.confirmedTick));
            assert.ok(peers.get('B').history.has(through));
            assert.equal(peers.get('B').history.get(through), peers.get('C').history.get(through));
        }
    } finally {
        for (const peer of [local, ...peers.values()]) {
            peer.sync.close();
            peer.world.close();
        }
    }
    console.log(
        `Mixed peers: humans=${humanCount}, bots=${4 - humanCount}, local and matched states agree through tick ${limit}.`,
    );
}
for (const n of finish ? [3] : [1, 2, 3]) {
    await check(n);
}
