import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deserialize, serialize } from 'node:v8';
import { gunzipSync } from 'node:zlib';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';

const root = mkdtempSync(join(tmpdir(), 'league-test-'));
const model = join(root, 'policy.json');
const input = join(root, 'request.json');
const output = join(root, 'game.json');
const recoveryFile = join(root, 'recovery.bin');
const actor = fileURLToPath(new URL('./league-game.mjs', import.meta.url));
const options = {
    matchId: 'roll-test',
    seed: 24,
    ticks: 68,
    output,
    models: Array(4).fill(model),
    learn: [0, 1, 2, 3],
};

function run(extra, error) {
    writeFileSync(input, JSON.stringify({ ...options, ...extra }));
    const result = spawnSync(process.execPath, [actor, input], { encoding: 'utf8' });
    if (error) {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, error);
        return;
    }
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(readFileSync(output, 'utf8'));
}

try {
    writeFileSync(model, JSON.stringify(ContentPolicyController.createModel({ seed: 11 })));
    assert.equal(run({ curriculum: 'finish', captureTicks: 1 }).unavailable, 'finish');
    const first = run({ saveRecovery: recoveryFile, revisitTicks: 32, stream: true });
    assert.equal(first.winner, null);
    assert.equal(first.recovery.reason, 'timeout');
    assert.equal(first.recovery.tick, 32);
    assert.equal(first.episodes.length, 4);
    for (const ep of first.episodes) {
        const steps = gunzipSync(readFileSync(ep.file))
            .toString()
            .trim()
            .split('\n')
            .map((row) => JSON.parse(row));
        assert.equal(steps.length, 68);
        assert.equal(ep.terminal, false);
        assert.ok(steps.every((step) => step.reward === 0));
        assert.equal(steps.filter((step) => step.actor).length, first.metrics[ep.seat].decisions);
        assert.equal(first.metrics[ep.seat].illegal, 0);
    }
    const evaluation = run({ learn: [] });
    assert.equal(evaluation.initialHash, first.initialHash);
    assert.deepEqual(evaluation.metrics, first.metrics);
    assert.deepEqual(evaluation.episodes, []);
    const baseline = run({ learn: [], models: Array(4).fill(null), ticks: 160 });
    for (const m of baseline.metrics) {
        assert.ok(m.firstHitTick > 0 && m.firstHitTick <= 160);
        assert.equal(m.firstKillTick !== null, m.kills > 0);
        assert.ok(m.huntDamage > 0 && m.sameTargetHit && m.repeatHits < m.huntHits);
        assert.ok(m.maxHitsOnOne > 1 && m.maxHitsOnOne <= m.huntHits);
    }
    assert.ok(baseline.metrics.some((m) => m.firstKillTick > m.firstHitTick));
    // Same four policies and world, one or four traces. Only the observation
    // boundary and verified damage determine the training signal.
    const practice = { curriculum: 'encounter', captureTicks: 120, seed: 6, ticks: 20, captureIndex: 3 };
    const focused = run({ ...practice, focusOnly: true, shaping: true });
    const unshaped = run(practice);
    assert.equal(focused.initialHash, unshaped.initialHash);
    assert.deepEqual(focused.metrics, unshaped.metrics);
    assert.equal(focused.episodes.length, 1);
    assert.equal(focused.episodes[0].seat, focused.curriculumSeat);
    assert.ok(unshaped.episodes.every((e) => e.steps.every((step) => step.reward === 0)));
    const ep = focused.episodes[0];
    const metric = focused.metrics[ep.seat];
    assert.ok(metric.huntDamage > 0 && metric.firstHitTick > focused.startTick);
    assert.ok(ep.steps.slice(0, metric.firstHitTick - focused.startTick - 1).every((step) => step.reward === 0));
    const discounted = ep.steps.reduceRight((next, step) => step.reward + ep.gamma * next, 0);
    const potential = 0.5 * (metric.bestDamageFraction + Number(metric.kills > 0));
    assert.ok(Math.abs(discounted - ep.gamma ** ep.count * potential) < 1e-8);
    const early = run({ ...practice, captureIndex: 0, ticks: 1 });
    assert.notEqual(early.encounterStart.positionHash, focused.encounterStart.positionHash);
    assert.ok(early.startTick < focused.startTick && focused.encounterStart.distance <= 85);
    const rotated = run({ ...practice, learn: [2, 3, 0, 1], focusOnly: true, ticks: 1 });
    assert.equal(rotated.episodes[0].seat, 2);
    assert.equal(run({ ...practice, captureTicks: 1 }).unavailable, 'encounter');
    run({ focusOnly: true }, /Invalid focusOnly/);
    const retry = { curriculum: 'recovery', recoveryFile, seed: 72, ticks: 4 };
    const resumed = run(retry);
    assert.equal(resumed.initialHash, first.recovery.digest);
    assert.equal(resumed.startTick, 32);
    assert.ok(resumed.episodes.every((e) => e.steps.length === 4 && e.steps[0].hidden.every((v) => v === 0)));
    const bad = deserialize(readFileSync(recoveryFile));
    bad.fingerprint = 'incompatible';
    writeFileSync(recoveryFile, serialize(bad));
    run(retry, /Changed simulation/);
    run({ ...retry, learn: [] }, /Curriculum/);
    if (process.argv.includes('--finish')) {
        const config = { curriculum: 'finish', beforeWin: 1, ticks: 8, finishCache: join(root, 'finish.bin') };
        const end = run(config);
        assert.notEqual(end.winner, null);
        for (const ep of end.episodes) {
            assert.ok(ep.terminal && ep.bootstrap === 0);
            assert.equal(ep.steps.at(-1).reward, end.winner === ep.seat ? 1 : -1 / 3);
        }
        assert.deepEqual(run(config), end);
        const live = run({ curriculum: 'finish', beforeWin: 1, ticks: 8, requireDecision: true, stream: true });
        assert.ok(live.rewoundTicks > 0);
        assert.equal(live.startTick + live.rewoundTicks, end.startTick);
    }
    console.log('Four seats, training/eval parity, truncated rewards, recovery, cache identity OK');
} finally {
    rmSync(root, { recursive: true, force: true });
}
