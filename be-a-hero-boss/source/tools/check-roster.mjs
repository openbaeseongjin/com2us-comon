import assert from 'node:assert/strict';
import { createLobby, soloSeats } from '../src/session/roster.js';

const lobby = () => createLobby({ loadTimeoutMs: 8000, reconnectMs: 3000 });
function admit(room, ids) {
    for (const id of ids) {
        assert.ok(room.join(id));
        assert.ok(room.ready(id));
    }
}
const solo = soloSeats('me');
assert.deepEqual(
    solo.map((s) => s.source),
    ['local', 'ai', 'ai', 'ai'],
);
assert.equal(new Set(solo.map((s) => s.id)).size, 4);
assert.throws(() => soloSeats(' '));
assert.throws(() => lobby().advance(-1));

const q = lobby();
admit(q, 'ABC');
assert.deepEqual(q.advance(100000), []);
assert.equal(q.join('A'), false);
admit(q, 'DE');
assert.deepEqual(
    q.snapshot().waiting.map((w) => w.ids),
    [['A', 'B', 'C', 'D'], ['E']],
);
assert.deepEqual(q.advance(4999), []);
assert.equal(q.ready('A'), false);
assert.ok(q.disconnect('C'));
assert.equal(q.snapshot().waiting[0].remainingMs, 5000);
assert.deepEqual(q.advance(4999), []);
const [match] = q.advance(1);
assert.deepEqual(
    match.seats,
    [...'ABDE'].map((id) => ({ id, source: 'remote' })),
);
assert.deepEqual(q.advance(5000), []);
assert.equal(q.join('A'), false);
admit(q, 'F');
assert.ok(q.disconnect('A'));
q.advance(2999);
assert.ok(q.reconnect('A'));
q.advance(1);
assert.ok(q.disconnect('B'));
assert.ok(q.leave('D'));
assert.ok(q.disconnect('E'));
assert.ok(q.leave('A'));
assert.equal(q.snapshot().matches.length, 1);
assert.equal(q.snapshot().matches[0].seats[0].source, 'ai');
q.advance(3000);
assert.equal(q.reconnect('B'), false);
assert.equal(q.snapshot().matches.length, 0);
assert.deepEqual(q.snapshot().waiting[0].ids, ['F']);

const grouped = lobby();
admit(grouped, 'ABCDEFGH');
grouped.advance(2000);
grouped.leave('A');
assert.deepEqual(
    grouped.advance(3000)[0].seats.map((s) => s.id),
    [...'EFGH'],
);
assert.ok(grouped.finish('match-1'));
assert.ok(grouped.join('E'));
assert.equal(grouped.finish('match-1'), false);

function stalled() {
    const room = lobby();
    room.join('slow');
    admit(room, 'ABCD');
    return room;
}
const slow = stalled();
assert.deepEqual(slow.advance(8000), []);
assert.equal(slow.ready('slow'), false);
const onTime = slow.advance(5000);
assert.equal(onTime.length, 1);
assert.deepEqual(stalled().advance(13000), onTime);
console.log('Four seats, FIFO refill, countdown, timeout, reconnect and takeover passed.');
