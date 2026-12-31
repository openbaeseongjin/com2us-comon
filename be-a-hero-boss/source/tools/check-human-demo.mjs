import assert from 'node:assert/strict';
import { createReplicaWorld } from '../src/session/replica.js';
import { soloSeats } from '../src/session/roster.js';
import { HumanDemoRecorder } from '../src/research/human-demo-recorder.js';
import { createSimulationRuntime } from '../src/sim/runtime.js';

// Instrumentation regression fixtures only; never export these as demonstration data.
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
    assert.equal(HumanDemoRecorder.pace(new URL('http://localhost:5190/?humanDemo=1&demoPace=10')), 10);
    assert.equal(HumanDemoRecorder.pace(new URL('http://localhost:5190/?demoPace=10')), 1);
    assert.equal(HumanDemoRecorder.pace(new URL('http://localhost:5190/?humanDemo=1&demoPace=100')), 1);
    assert.equal(HumanDemoRecorder.roundOffset(new URL('http://localhost/?humanDemo=1&demoRoundOffset=1')), 1);
    assert.equal(HumanDemoRecorder.roundOffset(new URL('https://example.org/?humanDemo=1&demoRoundOffset=1')), 0);
    assert.equal(HumanDemoRecorder.roundOffset(new URL('http://localhost/?demoRoundOffset=1')), 0);
    assert.equal(HumanDemoRecorder.roundOffset(new URL('http://localhost/?humanDemo=1&demoRoundOffset=-1')), 0);
    const MOVE = { type: 'move', x: 1, y: 0 };
    for (let tick = 1; tick <= 2; tick++) {
        const FRAME = tick === 1 ? new Map([[IDS[0], [MOVE]]]) : new Map();
        BASELINE.step(FRAME, tick);
        RECORDING.step(FRAME, tick);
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
    assert.deepEqual(ROWS[1].humanActions, [MOVE]);
    assert.deepEqual(ROWS[2].humanActions, []);
    assert.ok(ROWS[1].observation.content.world);
    assert.equal(ROWS[3].truncated, true);
    assert.equal(ROWS[3].ticks, 2);
    console.log(
        'Human demo trace: exact world hash, accepted and no-input ticks, confirmation-only and truncated archive PASS',
    );
} finally {
    BASELINE.close();
    RECORDING.close();
}

// Both paths use the actual runtime commands and all four real actors; only
// the wall-clock scheduler differs. A paused study tick is explicit.
const BASE_EVENTS = [];
const STUDY_EVENTS = [];
const IO = (events) => ({
    emit(event) {
        events.push(event);
    },
    publish() {},
    emitFrameBoundary() {},
});
const BASE = createSimulationRuntime(IO(BASE_EVENTS), { manual: true, reportMatch: true });
const STUDY = createSimulationRuntime(IO(STUDY_EVENTS), { humanDemo: true, demoPace: 40, reportMatch: true });
try {
    const WALK = { type: 'walk', scene: 'village', id: 1 };
    const MOVE = { type: 'walk', id: 1, move: { x: 1, y: 0 } };
    STUDY.command({ type: 'research-human-demo-clock', intent: 'pause' });
    BASE.command(WALK);
    STUDY.command(WALK);
    BASE.command(MOVE);
    STUDY.command(MOVE);
    for (let i = 0; i < 3; i++) {
        BASE.command({ type: 'advance', ticks: 1 });
        STUDY.command({ type: 'research-human-demo-clock', intent: 'step' });
    }
    const BASE_MATCH = BASE_EVENTS.filter((event) => event.type === 'match').map((event) => event.value);
    const STUDY_MATCH = STUDY_EVENTS.filter((event) => event.type === 'match').map((event) => event.value);
    assert.equal(BASE_MATCH.length, 3);
    assert.deepEqual(STUDY_MATCH, BASE_MATCH, 'paced runtime produces same world projection as baseline');
    const ROWS = STUDY_EVENTS.filter((event) => event.type === 'research-human-demo').map((event) => event.row);
    assert.equal(ROWS.length, 3);
    assert.deepEqual(
        ROWS.map((row) => row.tick),
        [1, 2, 3],
    );
    assert.deepEqual(
        ROWS.flatMap((row) => row.humanActions),
        [{ type: 'move', x: 1, y: 0, blockTravel: false, lockBoss: false }],
    );
    await new Promise((resolve) => setTimeout(resolve, 2100));
    assert.equal(
        STUDY_EVENTS.filter((event) => event.type === 'research-human-demo').length,
        3,
        'paused wall-clock does not advance',
    );
    STUDY.command({ type: 'research-human-demo-clock', intent: 'resume' });
    await new Promise((resolve) => setTimeout(resolve, 2100));
    assert.equal(STUDY_EVENTS.filter((event) => event.type === 'research-human-demo').length, 4);
    console.log('Paced clock: baseline projection equality, accepted move, paused wall clock, resume PASS');
} finally {
    BASE.close();
    STUDY.close();
}

const OFFSET_EVENTS = [];
const OFFSET = createSimulationRuntime(IO(OFFSET_EVENTS), {
    humanDemo: true,
    demoPace: 40,
    demoRoundOffset: 1,
    reportMatch: true,
});
try {
    OFFSET.command({ type: 'research-human-demo-clock', intent: 'pause' });
    OFFSET.command({ type: 'walk', scene: 'village', id: 1 });
    OFFSET.command({ type: 'research-human-demo-clock', intent: 'step' });
    const row = OFFSET_EVENTS.find((e) => e.type === 'research-human-demo').row;
    assert.equal(row.matchId, 'local-2');
    assert.equal(row.tick, 1);
    const ordinary = createReplicaWorld({ id: IDS[0], ids: IDS, matchId: 'local-2', local: true });
    try {
        ordinary.step(new Map(), 1);
        ordinary.confirm(1);
        assert.notEqual(row.identity.seed, 1377215242);
    } finally {
        ordinary.close();
    }
    console.log('Independent research initial match ID local-2, normal tick zero seed contract PASS');
} finally {
    OFFSET.close();
}
