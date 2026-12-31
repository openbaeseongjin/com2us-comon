import assert from 'node:assert/strict';
import { createReplicaWorld } from '../src/session/replica.js';
import { soloSeats } from '../src/session/roster.js';
import { HumanDemoRecorder } from '../src/research/human-demo-recorder.js';

// Isolated instrumentation smoke only. No synthetic player inputs enter a
// recorded demonstration; these two empty test frames are never exported.
const IDS = soloSeats('player').map((seat) => seat.id);
const RECORDER = new HumanDemoRecorder({ build: 'test-only' });
const OPTIONS = { id: IDS[0], ids: IDS, matchId: 'instrumentation-smoke', local: true };
const BASELINE = createReplicaWorld(OPTIONS);
const RECORDING = createReplicaWorld({
    ...OPTIONS,
    humanDemo: true,
    onEvent(event) {
        if (event.type === 'research-human-demo') {
            RECORDER.receive(event.row);
        }
    },
});
try {
    assert.equal(HumanDemoRecorder.enabled(new URL('https://example.org/?humanDemo=1')), false);
    assert.equal(HumanDemoRecorder.enabled(new URL('http://localhost:5189/?humanDemo=1')), true);
    for (let tick = 1; tick <= 2; tick++) {
        BASELINE.step(new Map(), tick);
        RECORDING.step(new Map(), tick);
        assert.equal(BASELINE.hash(), RECORDING.hash(), 'instrumentation does not affect world state');
        assert.equal(RECORDER.status()[0]?.ticks ?? 0, tick - 1, 'unconfirmed row remains unpublished');
        BASELINE.confirm(tick);
        RECORDING.confirm(tick);
    }
    const ROWS = (await RECORDER.archive().text()).trim().split('\n').map(JSON.parse);
    assert.equal(ROWS.length, 4);
    assert.equal(ROWS[0].localId, IDS[0]);
    assert.equal(ROWS[1].observation.state, 'title');
    assert.equal(ROWS[1].observation.tick, 0);
    assert.deepEqual(ROWS[1].humanActions, []);
    assert.deepEqual(ROWS[2].humanActions, []);
    assert.ok(ROWS[1].observation.content.world);
    assert.equal(ROWS[3].truncated, true);
    assert.equal(ROWS[3].ticks, 2);
    console.log(
        'Human demo trace: exact world hash, actual no-input ticks, confirmation-only and truncated archive PASS',
    );
} finally {
    BASELINE.close();
    RECORDING.close();
}
