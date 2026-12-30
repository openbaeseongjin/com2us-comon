import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';
import { createSessionHost } from '../src/session/inputs.js';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';

const codec = createValueCodec();
const [candidate, other] = process.argv.slice(2);
function host(path) {
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    return createSessionHost({
        matchId: 'v4-snapshot-replay',
        seats: ['a', 'b', 'c', 'd'].map((id) => ({ id, source: 'ai' })),
        policyController: new ContentPolicyController(manifest, { seed: 1093 }),
    });
}
const live = host(candidate),
    replay = host(candidate),
    mismatch = host(other);
try {
    let start;
    for (let i = 0; i < 64; i++) {
        live.step();
        const snapshot = live.save();
        if (start === undefined && i >= 8 && snapshot.streams.some((s) => s.policyMemory.remaining > 0)) {
            start = snapshot.match.tick;
            assert.equal(mismatch.validate(snapshot), false);
            replay.load(codec.decode(codec.encode(snapshot)));
        } else if (start !== undefined) {
            replay.step();
            assert.deepEqual(codec.encode(replay.save()), codec.encode(snapshot));
        }
    }
    assert.ok(start > 0 && start < 32);
    console.log('Four learned controllers replay exactly through 64 from tick', start);
} finally {
    for (const game of [live, replay, mismatch]) {
        game.close();
    }
}
