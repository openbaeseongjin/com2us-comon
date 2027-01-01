import assert from 'node:assert/strict';
import { createPeerSync } from '../src/net/rollback.js';
import { createSessionHost } from '../src/session/inputs.js';
import { createReplicaWorld } from '../src/session/replica.js';
import { soloSeats } from '../src/session/roster.js';
import { STEP_MS } from '../src/sim/frame.js';
import { fieldLayout } from '../src/sim/world-map.js';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';
import { equipSword } from './fixtures/sword.mjs';

const seats = soloSeats('hunter');
const ids = seats.map((s) => s.id),
    [hunter, challenger] = ids;
const matchId = 'world-rollback';
const mapSeed = 234241;
const tape = new Map();
// W to the village crossroads, D to the gate. Continue fighting while a second player enters the castle.
function action(t, seat) {
    if (seat === 1 && t === 62) {
        return { type: 'challenge' };
    }
    if (seat !== 0) {
        return null;
    }
    if (t === 4 || t === 11) {
        return { type: 'move', x: 0, y: -1 };
    }
    if (t < 56) {
        return t >= 19 && (t - 19) % 8 === 0 ? { type: 'move', x: 1, y: 0 } : null;
    }
    if (t === 56) {
        return { type: 'move', x: 0, y: 0 };
    }
    return tape.get(t);
}
const solo = createSessionHost({ seats, matchId, mapSeed, decide: (n, i) => action(n + 1, i) });
equipSword(solo, hunter);
const codec = createValueCodec();
function digest(state) {
    return hashBytes(codec.encode(state));
}
const expected = new Map();
const limit = 157;
function record() {
    for (let t = 1; t <= limit; t++) {
        if (t > 61) {
            const state = solo.snapshot(hunter).snapshot.content.world;
            const player = state.players[0],
                monster = state.hunt.monsters.find((m) => m.kind === 'wolf');
            assert.equal(player.place, 'field');
            const hero = player.battle.hero;
            const dx = monster.x - hero.x,
                dy = monster.y - hero.y,
                d = Math.hypot(dx, dy);
            tape.set(t, {
                type: 'input',
                value: {
                    aimBoss: true,
                    moveX: d > 55 ? dx / d : 0,
                    moveY: d > 55 ? dy / d : 0,
                    attackPressed: t % 4 === 1,
                    heavyPressed: t % 23 === 5,
                },
            });
        }
        const input = action(t, 0);
        if (input) {
            assert.ok(solo.send('local', hunter, input));
        }
        solo.step();
        const a = solo.snapshot(hunter).snapshot,
            b = solo.snapshot(challenger).snapshot;
        expected.set(t, digest([a, b.battle]));

        if (t === 61) {
            assert.equal(a.content.world.players[0].place, 'field');
            const { hunt } = a.content.world;
            assert.equal(hunt.seed, mapSeed);
            assert.deepEqual(
                hunt.monsters.map(({ id, x, y, kind, region }) => ({ id, x, y, kind, region })),
                fieldLayout(mapSeed).spawns,
            );
        }
        if (t === limit) {
            const { players, hunt } = a.content.world;
            assert.equal(a.challenge.playerId, challenger);
            assert.equal(players[1].place, 'castle');
            assert.ok(b.battle.timeMs > 3000);
            assert.ok(players[0].bag.fang > 0);
            assert.ok(hunt.regions.forest.level > 1);
        }
        confirmedEvents.push(...a.events);
    }
}
let frame = 0;
const confirmedEvents = [],
    peers = new Map(),
    packets = [];
function peer(id) {
    const history = new Map(),
        events = [];
    const world = createReplicaWorld({
        id,
        ids,
        matchId,
        mapSeed,
        onEvent(event) {
            if (event.type === 'content') {
                events.push(...event.events);
            }
        },
    });
    equipSword(world, hunter);
    const sync = createPeerSync({
        id,
        ids,
        matchId,
        version: 'world',
        onInvalid: assert.fail,
        send(to, bytes) {
            // A delayed gate command and combat inputs force resimulation across the region change.
            const lag = id === hunter && frame >= 35 ? 3 : 1;
            packets.push({ to, from: id, bytes: bytes.slice(), due: frame + lag });
            return true;
        },
        world: {
            ...world,
            step(input, tick, active) {
                world.step(input, tick, active);
                if (tick <= limit) {
                    history.set(tick, digest([world.snapshot(hunter), world.snapshot(challenger).battle]));
                }
            },
        },
    });
    return {
        history,
        events,
        sync,
        close() {
            sync.close();
            world.close();
        },
    };
}
try {
    record();
    for (const id of ids) {
        peers.set(id, peer(id));
    }
    for (frame = 0; frame < limit + 75; frame++) {
        for (let i = 0; i < packets.length;) {
            const p = packets[i];
            if (frame < p.due) {
                i++;
                continue;
            }
            peers.get(p.to).sync.receive(p.from, p.bytes);
            packets.splice(i, 1);
        }
        ids.forEach((id, i) => {
            const input = action(frame, i);
            peers.get(id).sync.advance(1000 + frame * STEP_MS, input ? [input] : []);
        });
        if ([...peers.values()].every((p) => p.sync.status().confirmedTick >= limit)) {
            break;
        }
    }
    for (const [id, p] of peers) {
        assert.ok(p.sync.status().confirmedTick >= limit, 'Missing confirmations for ' + id);
        for (const [tick, hash] of expected) {
            assert.equal(p.history.get(tick), hash, 'Diverged at ' + id + ' tick ' + tick);
        }
        assert.deepEqual(p.events, confirmedEvents);
    }
    assert.ok(peers.get(challenger).sync.status().rollbacks > 0);
    assert.ok(confirmedEvents.some((e) => e.type === 'hunt-pickup'));
    assert.deepEqual(
        confirmedEvents.filter((e) => e.type === 'world-boss'),
        [{ type: 'world-boss', id: challenger }],
    );
    console.log(
        'World replay: solo and four delayed peers agree through tick ' +
            limit +
            ' across forest entry, hunting, loot and parallel castle combat.',
    );
} finally {
    solo.close();
    for (const p of peers.values()) {
        p.close();
    }
}
