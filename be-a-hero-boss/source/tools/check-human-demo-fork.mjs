import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSimulationRuntime } from '../src/sim/runtime.js';
import { HumanDemoRecorder } from '../src/research/human-demo-recorder.js';
import { ResearchFork } from '../src/research/research-fork.js';

const [proofFile, rawFile] = process.argv.slice(2);
assert.ok(proofFile && rawFile, 'Usage: proof.json source.jsonl');
const PROOF = ResearchFork.validate(JSON.parse(readFileSync(proofFile, 'utf8')));
const source = readFileSync(rawFile, 'utf8').trim().split('\n').map(JSON.parse).slice(1, -1);
const events = [];
const recorder = new HumanDemoRecorder(PROOF.product);
const io = {
    emit(event) {
        events.push(event);
        if (event.type === 'research-human-demo') {
            recorder.receive(event.row);
        }
    },
    publish() {},
    emitFrameBoundary() {},
};
assert.throws(() => createSimulationRuntime(io, { demoFork: PROOF }), /local research only/);
assert.throws(() => ResearchFork.validate({ ...PROOF, cutTick: 0 }), /Invalid/);
const runtime = createSimulationRuntime(io, {
    humanDemo: true,
    demoPace: 40,
    demoRoundOffset: Number(PROOF.matchId.slice(6)) - 1,
    demoFork: PROOF,
    reportMatch: true,
});
try {
    runtime.command({ type: 'walk', scene: 'village', id: 1 });
    const restored = events.find((e) => e.type === 'research-human-demo-fork');
    assert.equal(restored?.hash, PROOF.nextPreStateHash);
    assert.equal(restored.tick, PROOF.cutTick);
    const recorded = events.filter((e) => e.type === 'research-human-demo').map((e) => e.row);
    const normalized = (v) => JSON.parse(JSON.stringify(v));
    assert.equal(recorded.length, PROOF.cutTick);
    for (let i = 0; i < recorded.length; i++) {
        assert.deepEqual(normalized(recorded[i].observation), source[i].observation);
        assert.deepEqual(normalized(recorded[i].accepted), source[i].accepted);
        assert.equal(recorded[i].identity.replayPrefix.cutTick, PROOF.cutTick);
    }
    const prefix = JSON.parse((await recorder.archive().text()).split('\n')[0]);
    assert.equal(prefix.replayPrefix.sourceRawSha256, PROOF.sourceRawSha256);
    // Fixture only: one no-input new tick verifies a fresh suffix, not the old next shadow action.
    runtime.command({ type: 'research-human-demo-clock', intent: 'step' });
    const suffix = events.filter((e) => e.type === 'research-human-demo').at(-1).row;
    assert.equal(suffix.tick, PROOF.cutTick + 1);
    assert.deepEqual(normalized(suffix.observation), source[PROOF.cutTick].observation);
    assert.deepEqual(suffix.humanActions, []);
    assert.notDeepEqual(suffix.humanActions, source[PROOF.cutTick].humanActions);
    console.log({
        exactPrefix: recorded.length,
        verifiedBoundary: restored.hash,
        newSuffixTick: suffix.tick,
        shadowInputReplayed: false,
    });
} finally {
    runtime.close();
}
