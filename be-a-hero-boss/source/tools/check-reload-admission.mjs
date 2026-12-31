import assert from 'node:assert/strict';
import { createNostrGroupRoom, createNostrDynamicRoom } from '../vendor/gamekit/transport.js';
import { memoryAdapter } from '../vendor/gamekit/save.js';

// Intercept the SDK's signaling boundary, not an imitation of its room logic.
// The sentinel stops immediately before opening any relay or RTC connection.
const stopped = new Error('diagnostic: before signaling');
const storage = memoryAdapter();
const resume = { adapter: storage, key: 'reload-contract' };
const group = [];
const dynamic = [];
async function inspect(factory, calls) {
    await assert.rejects(
        factory({
            role: 'host',
            room: '1234',
            namespace: 'comon-reload-contract',
            playerCount: 4,
            maxPlayers: 4,
            resume,
            signalerFactory(options) {
                calls.push({ namespace: options.namespace, identity: options.identity?.id ?? null });
                throw stopped;
            },
        }),
        (error) => error === stopped,
    );
}
await inspect(createNostrGroupRoom, group);
await inspect(createNostrGroupRoom, group);
assert.deepEqual(
    group.map(({ identity }) => identity),
    [null, null],
);
await inspect(createNostrDynamicRoom, dynamic);
await inspect(createNostrDynamicRoom, dynamic);
assert.match(dynamic[0].identity, /^[0-9a-f]{64}$/);
assert.equal(dynamic[0].identity, dynamic[1].identity);
assert.notEqual(group[0].namespace, dynamic[0].namespace);
console.log(
    'GameKit group-v1: no persisted signer even with a resume option. Dynamic-v1: persisted signer reused, separate protocol namespace.',
);
