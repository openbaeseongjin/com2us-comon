/** Evaluate research reward signals on certified, real manual play; never PPO. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { HuntProgress, LongHorizonOutcomes } from './league-strategy.mjs';
import { measures, readOutcome } from './evaluate-policy-skills.mjs';

const [archive, certificate] = process.argv.slice(2);
assert.ok(archive && certificate, 'Provide original JSONL and exact-replay certificate');
const bytes = readFileSync(archive);
const rows = bytes.toString('utf8').trim().split('\n').map(JSON.parse);
const header = rows.shift();
const footer = rows.pop();
const cert = JSON.parse(readFileSync(certificate, 'utf8').replace(/^\uFEFF/, ''));
assert.equal(cert.schema, 'bearo-demo-replay-verification-v1');
assert.equal(cert.rawSha256, createHash('sha256').update(bytes).digest('hex'));
assert.equal(cert.exactPreStates, rows.length);
assert.equal(cert.exactAllInputs, rows.length);
assert.equal(cert.seed, header.seed);
assert.equal(cert.matchId, header.matchId);
assert.equal(cert.ticks, footer.ticks);
assert.equal(cert.truncated, footer.truncated);
assert.deepEqual(cert.winner, footer.winner);
const m = {
    ...measures(),
    bestDamageFraction: 0,
    firstHitTick: null,
    firstKillTick: null,
    sameTargetHit: false,
    repeatHits: 0,
    maxHitsOnOne: 0,
};
const rewards = new LongHorizonOutcomes();
const targets = new Map();
const encounter = { id: null, startHp: 0 };
const positive = [];
for (const row of rows.slice(1)) {
    // Certified pre-state of tick n+1 equals the actual post-state of n.
    const view = row.observation;
    assert.equal(view.id, header.localId);
    readOutcome(view, header.localId, m, encounter);
    HuntProgress.observe(m, targets, view);
    const value = rewards.advance(m, view);
    if (value.some((x) => x > 0)) {
        positive.push({ tick: view.tick, reward: value });
    }
}
console.log(
    JSON.stringify(
        {
            ticks: rows.length,
            observedPostTicks: rows.length - 1,
            rawSha256: cert.rawSha256,
            channels: LongHorizonOutcomes.channels,
            totals: rewards.totals(),
            metrics: m,
            positive,
        },
        null,
        2,
    ),
);
