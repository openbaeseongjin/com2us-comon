import assert from 'node:assert/strict';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';
import { createSessionHost } from '../src/session/inputs.js';
import { createReplicaWorld } from '../src/session/replica.js';
import { WorldPolicyController } from '../src/sim/policy/world-controller.js';
import { WorldPolicySpace, INTENT } from '../src/sim/policy/world-space.js';
import { createPeerSync } from '../src/net/rollback.js';
import { STEP_MS } from '../src/sim/frame.js';

const ids = ['a', 'b', 'c', 'd'];
const codec = createValueCodec();
const model = WorldPolicyController.createNetwork({ seed: 741 });
const controller = new WorldPolicyController(model.export(), { seed: 991 });
const different = new WorldPolicyController(WorldPolicyController.createNetwork({ seed: 742 }).export(), { seed: 991 });
const same = (a, b) => assert.deepEqual(codec.encode(a), codec.encode(b));
const inputs = (tick) => new Map([['a', [tick < 18 ? { type: 'move', x: 1, y: 0 } : { type: 'move', x: 0, y: 0 }]]]);
const seats = ids.map((id, i) => ({ id, source: i ? 'ai' : 'local' }));
const game = createSessionHost({ matchId: 'policy-v3-checkpoint', seats, policyController: controller });
const wrong = createSessionHost({ matchId: 'policy-v3-checkpoint', seats, policyController: different });
const states = [],
    events = [];
try {
    function step(i) {
        for (const command of inputs(i).get('a')) {
            assert.ok(game.send('local', 'a', command));
        }
        game.step();
    }
    for (let i = 1; i <= 80; i++) {
        step(i);
        states[i] = game.save();
        events[i] = game.snapshot('a').snapshot.events;
    }
    const boundary = states.findIndex(
        (s, i) => i > 10 && i < 60 && s.streams.some((stream) => stream.policyMemory.remaining > 0),
    );
    assert.ok(boundary >= 0, 'Expected model-selected macro active at checkpoint');
    assert.ok(states[boundary].streams.slice(1).some((s) => s.policyMemory.hidden.some((x) => x !== 0)));
    assert.ok(!wrong.validate(states[boundary]));
    const bad = structuredClone(states[boundary]);
    bad.streams[1].policyMemory.hidden[0] = NaN;
    assert.ok(!game.validate(bad));
    game.load(codec.decode(codec.encode(states[boundary])));
    for (let i = boundary + 1; i <= 80; i++) {
        step(i);
        same(game.save(), states[i]);
        assert.deepEqual(game.snapshot('a').snapshot.events, events[i]);
    }
    game.transfer('b', 'remote');
    assert.deepEqual(game.save().streams[1].policyMemory, controller.initial());
    game.transfer('b', 'ai');
    assert.deepEqual(game.save().streams[1].policyMemory, controller.initial());
    game.step();
    assert.ok(game.save().streams[1].policyMemory.hidden.some((x) => x !== 0));
    console.log(
        'V3 actual session: checkpoint in macro tick',
        boundary,
        'through 80 byte-identical, model mismatch and invalid hidden rejected, controller transfer reset.',
    );
} finally {
    game.close();
    wrong.close();
}

// True game replica path: three AI seats and one actual input producer.
// A different speculative input is corrected by restoring a saved boundary.
const replicaOptions = { ids, matchId: 'policy-v3-replica', policyController: controller, local: true, id: 'a' };
const a = createReplicaWorld(replicaOptions),
    b = createReplicaWorld(replicaOptions);
try {
    const expected = new Map(),
        active = ['a'];
    for (let tick = 1; tick <= 64; tick++) {
        a.step(inputs(tick), tick, active);
        expected.set(tick, a.save());
    }
    const boundary = 18;
    for (let tick = 1; tick <= 37; tick++) {
        const value = tick === boundary + 2 ? new Map([['a', [{ type: 'move', x: -1, y: 0 }]]]) : inputs(tick);
        b.step(value, tick, active);
    }
    assert.notEqual(b.hash(), hash(expected.get(37)), 'speculative branch must differ');
    b.load(codec.decode(codec.encode(expected.get(boundary))));
    for (let tick = boundary + 1; tick <= 64; tick++) {
        b.step(inputs(tick), tick, active);
        same(b.save(), expected.get(tick));
        b.confirm(tick);
    }
    a.confirm(64);
    assert.equal(b.hash(), a.hash());
    console.log(
        'V3 replica: corrected input replay',
        64 - boundary,
        'ticks identical incl hidden; confirmed hash',
        a.hash(),
    );
} finally {
    a.close();
    b.close();
}
function hash(value) {
    // The direct byte check above is decisive; this checks a distinct branch.
    // Imported function is declared locally below to keep the test legible.
    return hashBytes(codec.encode(value));
}

assert.equal(STEP_MS, 50);

// Enter through the actual village gate as a local player. Then transfer to
// the neural input provider and verify the first observed regional memory.
const regional = createSessionHost({
    matchId: 'policy-v31-region',
    seats: ids.map((id) => ({ id, source: 'local' })),
    policyController: controller,
});
try {
    for (let tick = 0; tick < 120 && regional.summary().world.players[0].place !== 'field'; tick++) {
        const view = regional.snapshot('a').snapshot;
        const e = WorldPolicySpace.choices(view, view.state).find(
            (row) => row.factors[0] === INTENT.travel && row.targetKey === 'village:forest',
        );
        assert.ok(e);
        assert.ok(regional.send('local', 'a', e.command));
        regional.step();
    }
    assert.equal(regional.summary().world.players[0].place, 'field');
    regional.transfer('a', 'ai');
    regional.step();
    const checkpoint = regional.save();
    const remembered = checkpoint.streams[0].policyMemory.regionMemory;
    assert.ok(remembered[0].level > 0 && remembered[0].lastSeenTick >= 0);
    assert.deepEqual(remembered[1], { level: 0, lastSeenTick: -1 });
    const future = structuredClone(checkpoint);
    future.streams[0].policyMemory.regionMemory[0].lastSeenTick = checkpoint.match.tick + 1;
    assert.ok(!regional.validate(future));
    for (let i = 0; i < 15; i++) {
        regional.step();
    }
    const expected = regional.save();
    regional.load(codec.decode(codec.encode(checkpoint)));
    for (let i = 0; i < 15; i++) {
        regional.step();
    }
    same(regional.save(), expected);
    console.log('V3.1 actual region visit remembered, future stale region memory rejected, rollback 15 ticks exact.');
} finally {
    regional.close();
}

// Four real mesh worlds. Isolate one peer; majority switches that seat to
// AI. Hidden state, region memory and continued goals all enter state hashes.
let frame = 0,
    wire = [],
    cut = false;
const peers = new Map(),
    failure = [];
const matchId = 'policy-v31-mesh';
function runPeer(id) {
    const world = createReplicaWorld({ id, ids, matchId, policyController: controller });
    let boundary = 0;
    const history = new Map();
    const sync = createPeerSync({
        id,
        ids,
        matchId,
        version: controller.identity,
        world: {
            ...world,
            step(commands, tick, active) {
                world.step(commands, tick, active);
                if (tick > boundary) {
                    history.set(tick, world.hash());
                }
            },
            confirm(tick) {
                boundary = tick;
                world.confirm(tick);
            },
        },
        send(to, bytes) {
            if (!cut || (id !== 'a' && to !== 'a')) {
                wire.push({ from: id, to, bytes: bytes.slice(), due: frame + (id === 'b' ? 3 : 1) });
            }
        },
        onInvalid(reason) {
            failure.push({ id, reason });
        },
    });
    return {
        world,
        sync,
        history,
        close() {
            sync.close();
            world.close();
        },
    };
}
const run = (frames) => {
    for (let n = 0; n < frames; n++) {
        frame++;
        const due = wire.filter((p) => p.due <= frame);
        wire = wire.filter((p) => p.due > frame);
        for (const packet of due) {
            peers.get(packet.to).sync.receive(packet.from, packet.bytes);
        }
        for (const p of peers.values()) {
            p.sync.advance(frame * STEP_MS, [{ type: 'move', x: frame % 8 < 4 ? 1 : 0, y: 0 }]);
        }
    }
};
const check = (group) => {
    const confirmed = Math.min(...group.map((id) => peers.get(id).sync.status().confirmedTick));
    assert.ok(confirmed > 0);
    const h = peers.get(group[0]).history.get(confirmed);
    for (const id of group) {
        assert.equal(peers.get(id).history.get(confirmed), h, 'mesh divergence ' + id);
    }
    return confirmed;
};
try {
    for (const id of ids) {
        peers.set(id, runPeer(id));
    }
    run(48);
    assert.ok([...peers.values()].some((p) => p.sync.status().rollbacks > 0));
    const before = check(ids);
    cut = true;
    run(132);
    const group = ids.slice(1);
    const after = check(group);
    assert.ok(after > before + 20);
    for (const id of group) {
        const p = peers.get(id);
        assert.equal(p.sync.status().activeIds.length, 3);
        assert.ok(
            p.world.save().streams[0].policyMemory.hidden.some((x) => x !== 0),
            'AI takeover must run neural recurrence',
        );
    }
    assert.deepEqual(failure, []);
    console.log(
        'V3.1 four-peer mesh: delayed inputs, confirmed rollback, majority AI takeover',
        before,
        '→',
        after,
        'matching hashes.',
    );
} finally {
    for (const p of peers.values()) {
        p.close();
    }
}
