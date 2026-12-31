import assert from 'node:assert/strict';
import { memoryAdapter } from '../vendor/gamekit/save.js';
import { MatchResume } from '../src/net/match-resume.js';
import { ReliablePeerChannel } from '../src/net/mesh.js';

const adapter = memoryAdapter();
const ids = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)];
const pointer = {
    version: 'test-product',
    namespace: 'test-room',
    room: '1234',
    matchId: 'assigned-seed',
    sessionId: 'transport-session',
    playerCount: ids.length,
    ids,
    localPlayerId: ids[1],
};
const first = await MatchResume.open(adapter);
assert.equal(first.value, null);
await first.store(pointer);
const reload = await MatchResume.open(adapter);
assert.deepEqual(reload.value, pointer);
assert.notEqual(MatchResume.key(pointer), MatchResume.key({ ...pointer, room: '1235' }));
await assert.rejects(() => reload.store({ ...pointer, localPlayerId: 'd'.repeat(64) }), /invalid/);
await reload.abandon();
const next = await MatchResume.open(adapter);
assert.equal(next.value, null);
console.log('Exact game vs transport session pointer, immutable seat, explicit abandon and reload storage passed.');

const delivered = [];
let inbound;
const packet = new Uint8Array(9);
new DataView(packet.buffer).setUint32(0, 1);
packet[8] = 42;
const channel = new ReliablePeerChannel(
    {
        subscribeStatus() {},
        subscribe(fn) {
            inbound = fn;
            fn(packet);
        },
        close() {},
        send: () => true,
    },
    (value) => delivered.push(value[0]),
    () => delivered.push('closed'),
);
assert.deepEqual(delivered, []);
delivered.push('peer-connected');
channel.activate();
assert.deepEqual(delivered, ['peer-connected', 42]);
channel.close();
inbound(packet);
assert.deepEqual(delivered, ['peer-connected', 42, 'closed']);
console.log('Synchronous initial transport inbox waits for worker peer-connected; stale closed channel drops input.');
