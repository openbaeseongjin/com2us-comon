import { atCastleGate } from './fixtures/castle.mjs';
import assert from 'node:assert/strict';
import { BOSS_ATTACKS } from '../src/sim/core.js';
import { createHash } from 'node:crypto';
import { createSessionHost } from '../src/session/inputs.js';
import { createLobby, soloSeats } from '../src/session/roster.js';

const local = soloSeats('A');
const ids = local.map((s) => s.id);
const [a, b] = ids;
const lobby = createLobby({ loadTimeoutMs: 20000, reconnectMs: 3000 });
for (const id of ids) {
    assert.ok(lobby.join(id));
    assert.ok(lobby.ready(id));
}
assert.deepEqual(lobby.advance(4999), []);
const [online] = lobby.advance(1);
assert.throws(() => createSessionHost({ matchId: 'x', seats: local.slice(0, 3) }), /Four/);
const trace = (tick, i) => {
    if (i !== 0) {
        return { type: 'move', x: i === 1 ? 1 : 0, y: i === 2 ? -1 : 0 };
    }
    if (tick === 6) {
        return { type: 'respawn' };
    }
    return { type: 'input', value: { aimBoss: true, attackPressed: tick === 8 } };
};
const sum = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function simulate(seats) {
    const match = createSessionHost({ matchId: online.matchId, seats, decide: trace });
    const history = [];
    const view = (id) => match.snapshot(id).snapshot;
    try {
        for (let tick = 0; tick < 20 && !match.ended; tick++) {
            if (tick === 0 || tick === 7) {
                atCastleGate(match, [a]);
            }
            // Same physical fixtures on all paths: one lethal cleave and one kill.
            if (tick === 1 || tick === 8) {
                match.control(a, {
                    type: 'arrange',
                    hero: { x: 560, y: 450, hp: tick === 1 ? BOSS_ATTACKS.cleave.damage : 100 },
                    boss: {
                        x: 560,
                        y: 360,
                        angle: Math.PI / 2,
                        state: tick === 1 ? 'active' : 'recovery',
                        pattern: 'cleave',
                        // Begin inside the live sweep, where the physical blade reaches the fixture.
                        timerMs: 900,
                        durationMs: 1000,
                        hp: tick === 1 ? 900 : 1,
                    },
                });
            }
            for (const [i, { id, source }] of seats.entries()) {
                if (source === 'ai') {
                    continue;
                }
                const action = trace(tick, i);
                if (source === 'remote') {
                    const packet = {
                        matchId: online.matchId,
                        seq: tick + 1,
                        generation: 0,
                        lifeId: view(id).lifeId,
                        action,
                    };
                    assert.ok(match.receive(source, id, packet));
                    assert.equal(match.receive(source, id, packet), false);
                } else {
                    assert.ok(match.send(source, id, action));
                }
            }
            match.step();
            if (tick === 1) {
                assert.equal(view(a).state, 'dead');
                assert.equal(view(a).challenge, null);
            }
            if (tick === 6) {
                assert.equal(view(a).lifeId, 2);
                assert.equal(view(a).state, 'title');
                assert.equal(view(b).walk.timeMs, 350);
                assert.ok(view(b).walk.x > 560);
                assert.equal(
                    match.receive(seats[0].source, a, {
                        matchId: online.matchId,
                        seq: 99,
                        generation: 0,
                        lifeId: 1,
                        action: { type: 'input', value: { attackPressed: true } },
                    }),
                    false,
                );
            }
            history.push(sum(ids.map(view)));
        }
        assert.ok(match.ended);
        assert.deepEqual(view(a).winner, { playerId: a, lifeId: 2, tick: match.tick });
        assert.equal(match.send(seats[1].source, b, { type: 'move', x: 1, y: 0 }), false);
        match.step();
        assert.equal(history.at(-1), sum(ids.map(view)));
        return history;
    } finally {
        match.close();
    }
}
const expected = simulate(local);
function simultaneous(seats) {
    const action = { type: 'input', value: { moveX: 0, moveY: 0 } };
    const game = createSessionHost({ matchId: online.matchId, seats, decide: () => action });
    try {
        atCastleGate(game, ids);
        for (const { source, id } of [...seats].reverse()) {
            if (source !== 'ai') {
                assert.ok(game.send(source, id, action));
            }
        }
        game.step();
        const views = ids.map((id) => game.snapshot(id).snapshot);
        assert.equal(views.filter((v) => v.state === 'playing').length, 1);
        assert.equal(views[0].events.filter((event) => event.type === 'world-busy').length, 3);
        return sum(views);
    } finally {
        game.close();
    }
}
const draw = simultaneous(local);
for (const seats of [
    online.seats,
    local.map(({ id }) => ({ id, source: 'replay' })),
    local.map(({ id }) => ({ id, source: 'ai' })),
]) {
    const history = simulate(seats);
    assert.equal(simultaneous(seats), draw);
    assert.equal(history.length, expected.length);
    history.forEach((v, i) => assert.equal(v, expected[i], 'first mismatch on tick ' + (i + 1)));
}
const host = createSessionHost({ ...online, decide: () => null });
try {
    const packet = { matchId: online.matchId, lifeId: 1, generation: 0, seq: 1, action: { type: 'move', x: 1, y: 0 } };
    for (const action of [
        { type: 'challenge' },
        { type: 'clear' },
        { type: 'arrange' },
        { type: 'input', value: { hp: 800 } },
        { type: 'move', x: NaN, y: 0 },
    ]) {
        assert.equal(host.receive('remote', a, { ...packet, action }), false);
    }
    assert.equal(host.receive('remote', a, { ...packet, matchId: 'old' }), false);
    assert.ok(host.receive('remote', a, packet));
    host.step();
    const pos = host.snapshot(a).snapshot.walk.x;
    assert.equal(host.snapshot(a).ackSeq, 1);
    assert.ok(host.transfer(a, 'ai'));
    assert.equal(host.receive('remote', a, { ...packet, seq: 2 }), false);
    assert.ok(host.transfer(a, 'remote'));
    assert.equal(host.receive('remote', a, { ...packet, seq: 2 }), false);
    host.step();
    assert.equal(host.snapshot(a).snapshot.walk.x, pos);
    assert.ok(host.receive('remote', a, { ...packet, seq: 2, generation: 2 }));
    for (let i = 0; i < 10; i++) {
        host.step();
    }
    const stop = host.snapshot(a).snapshot.walk.x;
    host.step();
    assert.equal(host.snapshot(a).snapshot.walk.x, stop);
} finally {
    host.close();
}
console.log('Four sources, identical tick hashes, independent death, respawn, handoff, timeout and one winner passed.');

// A death screen must not unlock someone else's active challenge.
const next = createSessionHost({ ...online });
try {
    atCastleGate(next, [a]);
    next.step();
    next.control(a, {
        type: 'arrange',
        hero: { x: 560, y: 450, hp: BOSS_ATTACKS.cleave.damage },
        boss: {
            x: 560,
            y: 360,
            angle: Math.PI / 2,
            state: 'active',
            pattern: 'cleave',
            // Begin inside the live sweep, where the physical blade reaches the fixture.
            timerMs: 900,
            durationMs: 1000,
        },
    });
    next.step();
    assert.equal(next.snapshot(a).snapshot.state, 'dead');
    atCastleGate(next, [b]);
    next.step();
    atCastleGate(next, [ids[2]]);
    next.step();
    assert.equal(next.summary().challenge.playerId, b);
    assert.equal(next.snapshot(ids[2]).snapshot.state, 'title');
    const before = next.snapshot(b).snapshot;
    const bind = () => assert.ok(next.syncRoster(lobby.snapshot().matches[0]));
    lobby.disconnect(b);
    bind();
    assert.equal(next.send('remote', b, { type: 'move', x: 1, y: 0 }), false);
    lobby.advance(100);
    lobby.reconnect(b);
    bind();
    assert.equal(next.cursor(b).generation, 2);
    lobby.disconnect(b);
    bind();
    lobby.advance(3000);
    bind();
    assert.equal(next.cursor(b).lifeId, before.lifeId);
    assert.equal(next.tick, before.tick);
    assert.deepEqual(next.snapshot(b).snapshot.battle, before.battle);
    next.step();
    assert.equal(next.snapshot(b).snapshot.battle.timeMs, before.battle.timeMs + 50);
    for (let i = 0; i < 40 && !next.snapshot(b).snapshot.battle.hero.attack; i++) {
        next.step();
    }
    assert.equal(next.snapshot(b).snapshot.battle.hero.attack?.heavy, false);
} finally {
    next.close();
}
console.log('Death screen, next challenge and active AI takeover passed.');
