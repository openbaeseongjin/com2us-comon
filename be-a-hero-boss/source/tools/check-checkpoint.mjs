import { atCastleGate, atField } from './fixtures/castle.mjs';
import { profiles } from '../vendor/gamekit/rollback.js';
import { createReplicaWorld } from '../src/session/replica.js';
import { defaultDecisions } from '../src/session/inputs.js';
import assert from 'node:assert/strict';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';
import { createMatch } from '../src/sim/match.js';
import { FRAME_BYTES, createView, readFrame } from '../src/sim/frame.js';

const codec = createValueCodec({ omitUndefined: true });
const ids = ['a', 'b', 'c', 'd'],
    matchId = 'rollback';
const bytes = new Uint8Array(FRAME_BYTES);
const capture = {
    emit() {},
    emitFrameBoundary() {},
    publish(write) {
        write(bytes);
    },
};
const mapSeed = 0xfedcba98;
const game = createMatch({ matchId, ids, mapSeed, clockMs: 38321, output: () => capture });
const replica = createMatch({ matchId, ids, mapSeed, clockMs: 81237 });
const read = (m, id = 'a') => m.snapshot(id).snapshot;
const move = { type: 'move', x: 1, y: 0 };
const input = (v) => ({ type: 'input', value: v });
const packet = (seq, action) => ({ matchId, lifeId: 1, seq, action });
const blank = new Map();
const battle = (m, hp = 900) =>
    m.host('a', {
        type: 'arrange',
        hero: { x: 560, y: 450 },
        boss: { x: 560, y: 360, state: 'recovery', timerMs: 8000, durationMs: 8000, hp },
    });
const frame = (actions) =>
    new Map([
        ['a', actions],
        ['b', [move]],
    ]);
function compare(a, b, label) {
    assert.deepEqual(a, b, label);
    assert.equal(hashBytes(codec.encode(a)), hashBytes(codec.encode(b)), label);
}
try {
    const initial = game.save();
    assert.equal(initial.tick, 0);
    assert.equal(initial.content.world.hunt.seed, mapSeed);
    const wrongMap = structuredClone(initial);
    wrongMap.content.world.hunt.seed++;
    assert.throws(() => replica.load(wrongMap), /roster/);
    assert.throws(() => replica.load({ ...initial, matchId: 'stale' }), /roster/);
    // Restore the sword/axe loadout this mid-combo replay exercises.
    const player = initial.content.world.players[0];
    Object.assign(player.gear.levels, { sword: 0, axe: 0 });
    player.weapon = 0;
    game.load(initial);
    game.stepInputs(frame([{ type: 'world', intent: 'equip', item: 'axe', level: 0 }]));
    atCastleGate(game, ['a']);
    game.stepInputs(frame([]));
    battle(game);
    game.stepInputs(frame([input({ attackPressed: true, aimBoss: true })]));
    game.stepInputs(frame([input({ attackPressed: true, aimBoss: true })]));
    const checkpoint = game.save();
    const copy = structuredClone(checkpoint);
    assert.ok(checkpoint.slots[0].actor.nextAttack);
    assert.equal(checkpoint.slots[0].actor.selection, 3);
    assert.ok(checkpoint.slots[0].actor.physics.bytes.byteLength > 100);
    const events = [];
    const actions = Array.from({ length: 44 }, (_, i) =>
        frame([input({ moveX: i > 20 ? 0.5 : 0, attackPressed: i % 7 === 4, aimBoss: true, jump: i === 17 })]),
    );
    for (const [i, commands] of actions.entries()) {
        game.stepInputs(commands, 60000 + i * 50);
        events.push(game.save());
    }
    for (let i = 0; i < 3; i++) {
        replica.load(i === 0 ? checkpoint : codec.decode(codec.encode(checkpoint)));
        compare(replica.save(), checkpoint, 'restored boundary');
        for (const [n, commands] of actions.entries()) {
            replica.stepInputs(commands);
            compare(replica.save(), events[n], 'replay ' + n);
        }
    }
    compare(copy, checkpoint, 'source checkpoint changed');
    // Restore in the middle of a collision after Rapier has created contacts.
    for (let n = 3; n < events.length - 1; n += 5) {
        replica.load(codec.decode(codec.encode(events[n])));
        replica.stepInputs(actions[n + 1]);
        compare(replica.save(), events[n + 1], 'contact replay ' + n);
    }
    const before = game.save();
    game.presentPeer('a', 912345678);
    const view = createView();
    readFrame(bytes, view);
    assert.equal(view.sampleTimeMs, 912345678);
    compare(game.save(), before, 'presentation affected authority');

    game.load(initial);
    assert.ok(game.receive('b', packet(17, move)));
    game.step();
    assert.ok(game.receive('b', packet(23, { type: 'move', x: -1, y: 0 })));
    const pending = game.save();
    replica.load(pending);
    assert.equal(replica.snapshot('b').ackSeq, 17);
    assert.equal(replica.receive('b', packet(22, move)), false);
    for (let n = 0; n < 14; n++) {
        game.step();
        replica.step();
        compare(game.save(), replica.save(), 'ack/timeout ' + n);
        assert.equal(replica.snapshot('b').ackSeq, 23);
    }
    assert.equal(read(replica, 'b').walk.walk, 0);

    game.load(initial);
    game.stepInputs(frame([{ type: 'world', intent: 'equip', item: 'axe', level: 0 }]));
    atCastleGate(game, ['a']);
    game.stepInputs(frame([]));
    battle(game, 1);
    const beforeWin = game.save();
    const attack = frame([input({ aimBoss: true, attackPressed: true })]);
    game.stepInputs(attack);
    for (let n = 0; n < 4 && !game.ended; n++) {
        game.stepInputs(blank);
    }
    assert.ok(game.ended);
    const victory = game.save();
    game.present('a', 91333);
    compare(victory, game.save(), 'presentation advanced final checkpoint');
    assert.equal(game.validate({ ...victory, tick: -1 }), false);
    assert.equal(game.validate(victory), true);
    replica.load(victory);
    assert.deepEqual(replica.summary(), game.summary());
    replica.load(beforeWin);
    assert.equal(replica.ended, false);
    replica.stepInputs(blank);
    assert.equal(replica.ended, false);
    replica.load(beforeWin);
    replica.stepInputs(attack);
    for (let n = 0; n < 4 && !replica.ended; n++) {
        replica.stepInputs(blank);
    }
    compare(replica.save(), victory, 'replay winner');
    console.log('Checkpoint restore, physics replay, post-win rollback, pending inputs and expiry passed.');
} finally {
    game.close();
    replica.close();
}

// Exercise four disjoint physics neighbourhoods. The rollback adapter retains
// one encoded checkpoint per tick, including all solver and membership data.
const field = createReplicaWorld({ id: ids[0], ids, matchId, mapSeed });
try {
    const start = field.save();
    atField(start, ids);
    const { players, hunt } = start.match.content.world;
    const locations = [];
    for (const p of players) {
        const site = hunt.monsters.find((m) => locations.every((s) => Math.hypot(s.x - m.x, s.y - m.y) > 1200));
        assert.ok(site, 'expected separate hunting areas');
        locations.push(site);
        p.region = site.region;
        Object.assign(p.battle.hero, { x: site.x, y: site.y + 80 });
    }
    field.load(start);
    field.step(new Map(), 1);
    const transport = createValueCodec();
    const bytes = transport.encode(field.save()).slice();
    const { maxSnapshotBytes, maxHistoryBytes, stateHistorySize } = profiles.action;
    assert.ok(bytes.length <= maxSnapshotBytes);
    assert.ok(bytes.length * stateHistorySize <= maxHistoryBytes, 'field exceeds rollback history budget');
    field.step(new Map(), 2);
    const expected = field.hash();
    const restored = transport.decode(bytes);
    assert.ok(field.validate(restored));
    field.load(restored);
    field.step(new Map(), 2);
    assert.equal(field.hash(), expected);
    console.log('Four separated hunters:', bytes.length, 'bytes per checkpoint;', stateHistorySize, 'retained.');
} finally {
    field.close();
}

// Seed 451 produces overlapping contacts at tick 368. Check the wire bytes
// immediately after loading and after each step of the same input sequence.
function checkFieldBootstrap() {
    const options = { id: 'A', ids: ['A', 'B', 'C', 'D'], matchId: 'mixed-peers', mapSeed: 451, local: true };
    const source = createReplicaWorld(options);
    const receiver = createReplicaWorld(options);
    const transport = createValueCodec();
    const checkpoint = 368;
    try {
        for (let tick = 1; tick <= checkpoint + 70; tick++) {
            const read = () => source.snapshot(options.id);
            const action = defaultDecisions(tick - 1, 0, read, read().state);
            const moves = new Map([[options.id, action ? [action] : []]]);
            source.step(moves, tick, [options.id]);
            source.confirm(tick);
            if (tick < checkpoint) {
                continue;
            }
            const expected = transport.encode(source.save()).slice();
            if (tick === checkpoint) {
                const state = transport.decode(expected);
                assert.ok(receiver.validate(state));
                receiver.load(state);
            } else {
                receiver.step(moves, tick, [options.id]);
            }
            const actual = transport.encode(receiver.save());
            assert.equal(actual.length, expected.length, 'bootstrap size at tick ' + tick);
            assert.equal(Buffer.compare(actual, expected), 0, 'bootstrap bytes at tick ' + tick);
        }
        console.log('Field bootstrap: seed 451, tick 368 and 70 subsequent checkpoints byte-identical.');
    } finally {
        receiver.close();
        source.close();
    }
}
checkFieldBootstrap();
