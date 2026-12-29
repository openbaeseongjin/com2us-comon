import assert from 'node:assert/strict';
import { createPeerSync } from '../src/net/rollback.js';
import { createSessionHost } from '../src/session/inputs.js';
import { createReplicaWorld } from '../src/session/replica.js';
import { soloSeats } from '../src/session/roster.js';
import { STEP_MS } from '../src/sim/frame.js';
import { gameContent } from '../src/sim/content.js';
import { hunt } from './fixtures/hunt.mjs';

// A and B approach from the left. C and D compete for the right-hand drop.
// B hits before A's final attack, but the others see A kill and loot first.
const seats = soloSeats('A'),
    ids = seats.map((s) => s.id);
const [a, b, c] = ids;
const matchId = 'content-parity';
const attack = { type: 'hunt', intent: 'attack' };
function command(frame, i) {
    if (frame === 4) {
        return { type: 'hunt', intent: i < 2 ? 'right' : 'left' };
    }
    if (i === 0 && [6, 8, 14].includes(frame)) {
        return attack;
    }
    if (i === 1 && frame === 13) {
        return attack;
    }
    return null;
}
const baseline = createSessionHost({ matchId, seats });
try {
    assert.equal(baseline.send('local', a, attack), false);
    assert.equal(Object.hasOwn(baseline.snapshot(a).snapshot.content, 'hunt'), false);
} finally {
    baseline.close();
}

// One game-side registration in this test process, shared by all input paths.
gameContent.push(hunt);
let frame = 0;
const peers = new Map(),
    wire = [];
function makePeer(id) {
    const history = new Map(),
        published = [];
    let committing = false,
        confirmed = 0,
        predictedPickup = 0,
        restored = false;
    const world = createReplicaWorld({
        id,
        ids,
        matchId,
        onEvent(event) {
            assert.ok(committing, 'Unconfirmed event escaped');
            assert.equal(event.type, 'content');
            published.push(...event.events);
        },
    });
    const sync = createPeerSync({
        id,
        ids,
        matchId,
        version: 'content',
        onInvalid: assert.fail,
        send(to, bytes) {
            const delay = id === b && frame >= 13 ? 6 : 1;
            wire.push({ from: id, to, bytes: bytes.slice(), due: frame + delay });
            return true;
        },
        world: {
            ...world,
            load(state) {
                world.load(state);
                if (predictedPickup && !world.snapshot(a).content.hunt.hunters[0].inventory.length) {
                    restored = true;
                }
            },
            step(inputs, tick, active) {
                world.step(inputs, tick, active);
                if (tick <= confirmed) {
                    return;
                }
                const states = ids.map((key) => world.snapshot(key));
                const state = states[0].content.hunt;
                if (state.golem.killer === a && state.hunters[0].inventory.includes('steel')) {
                    predictedPickup = tick;
                }
                history.set(tick, { states, inputs: structuredClone(inputs) });
            },
            confirm(tick) {
                committing = true;
                world.confirm(tick);
                committing = false;
                confirmed = Math.max(confirmed, tick);
            },
        },
    });
    return {
        history,
        published,
        sync,
        get confirmed() {
            return confirmed;
        },
        get restored() {
            return restored;
        },
        get prediction() {
            return predictedPickup;
        },
        close() {
            sync.close();
            world.close();
        },
    };
}

function run() {
    for (const id of ids) {
        peers.set(id, makePeer(id));
    }
    for (frame = 0; frame < 100; frame++) {
        for (let i = 0; i < wire.length;) {
            const packet = wire[i];
            if (packet.due > frame) {
                i++;
                continue;
            }
            wire.splice(i, 1);
            peers.get(packet.to).sync.receive(packet.from, packet.bytes);
        }
        ids.forEach((id, i) => {
            const action = command(frame, i);
            peers.get(id).sync.advance(1000 + STEP_MS * frame, action ? [action] : []);
        });
        if ([...peers.values()].every((peer) => peer.confirmed >= 32)) {
            break;
        }
    }
    assert.ok(
        [...peers.values()].every((peer) => peer.confirmed >= 32),
        'Missing final confirmations',
    );
    const local = peers.get(a);
    assert.ok(local.restored && local.sync.status().rollbacks > 0, 'A never rolled back speculative loot');
    const afterReplay = local.history.get(local.prediction).states[0].content.hunt;
    assert.equal(afterReplay.golem.killer, b);
    assert.deepEqual(afterReplay.hunters[0].inventory, []);
    assert.deepEqual(afterReplay.hunters[1].inventory, ['steel']);
    const solo = createSessionHost({ matchId, seats, decide: (tick, i) => command(tick + 1, i) });
    try {
        assert.equal(solo.send('local', a, { ...attack, damage: 99 }), false);
        const events = [];
        for (let tick = 1; tick <= 32; tick++) {
            const action = command(tick, 0);
            if (action) {
                assert.ok(solo.send('local', a, action));
            }
            solo.step();
            const states = ids.map((key) => solo.snapshot(key).snapshot);
            events.push(...states[0].events);
            for (const [id, peer] of peers) {
                const result = peer.history.get(tick);
                assert.ok(result, 'Missing tick ' + tick);
                ids.forEach((key, i) =>
                    assert.deepEqual(
                        result.inputs.get(key) ?? [],
                        command(tick, i) ? [command(tick, i)] : [],
                        'input at ' + id + ' tick ' + tick + ' for ' + key,
                    ),
                );
                assert.deepEqual(result.states, states, 'state at ' + id + ' tick ' + tick);
            }
        }
        for (const [id, peer] of peers) {
            assert.deepEqual(peer.published, events, 'confirmed events on ' + id);
        }
        assert.ok(events.some((e) => e.type === 'hurt'));
        assert.equal(events.filter((e) => e.type === 'kill').length, 1);
        const { tick: death, id: killer } = events.find((e) => e.type === 'kill');
        assert.equal(killer, b);
        const pickups = events.filter((e) => e.type === 'pickup');
        assert.deepEqual(
            pickups.map((e) => [e.item, e.id, (e.tick - death) * STEP_MS]),
            [
                ['steel', b, 50],
                ['gem', c, 500],
            ],
        );
        const result = solo.snapshot(a).snapshot.content.hunt;
        assert.deepEqual(
            result.hunters.map((h) => h.inventory),
            [[], ['steel'], ['gem'], []],
        );
        assert.equal(result.drops.length, 0);
        console.log(
            'Hunting extension: solo and 4 peers identical over 32 confirmed ticks; A pickup reverted, B won steel, C won gem at 500ms.',
        );
    } finally {
        solo.close();
    }
}
try {
    run();
} finally {
    for (const peer of peers.values()) {
        peer.close();
    }
}
