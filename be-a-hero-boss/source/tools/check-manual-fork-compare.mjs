import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';
import { ManualForkComparison } from './manual-fork-compare.mjs';

const player = { id: 'p', hp: 90, shadowResult: null };
const row = (tick, action) => ({
    tick,
    preTick: tick - 1,
    observation: { tick: tick - 1, winner: null, content: { world: { players: [player] } } },
    accepted: { p: action },
    humanActions: action,
    rawEvents: [],
    winner: null,
});
const a = {
    header: {
        runId: 'a',
        matchId: 'm',
        seed: 1,
        localId: 'p',
        seat: 0,
        ids: ['p', 'r'],
        tickRate: 20,
        product: { version: '0', sourceBase: 's', gameKit: 'g' },
    },
    records: [row(1, []), row(2, [{ type: 'shadow' }])],
    footer: { truncated: false, winner: { playerId: 'r', tick: 2 } },
    cert: { verifierCommit: 'v' },
    audit: { sameLifeProvenance: [], metrics: {} },
    digest: 'source',
};
const b = structuredClone(a);
b.header.runId = 'b';
b.digest = 'fork';
b.records[1] = row(2, [{ type: 'move' }]);
const pre = a.records[1].observation;
b.header.replayPrefix = {
    cutTick: 1,
    sourceRawSha256: a.digest,
    nextPreStateHash: hashBytes(createValueCodec({ omitUndefined: true }).encode(pre)),
    nextPreStateSha256: createHash('sha256').update(JSON.stringify(pre)).digest('hex'),
};
const valid = ManualForkComparison.compare(a, b);
assert.equal(valid.uniqueDirectTicks, 3);
assert.equal(valid.independentFamilies, 1);
assert.equal(valid.terminalWinnerPreference, null);
const winner = structuredClone(b);
winner.footer.winner.playerId = 'p';
assert.equal(ManualForkComparison.compare(a, winner).terminalWinnerPreference, 'fork');
const censored = structuredClone(winner);
censored.footer.truncated = true;
censored.footer.winner = null;
assert.equal(ManualForkComparison.compare(a, censored).terminalWinnerPreference, null);
for (const edit of [
    (v) => {
        v.header.seed++;
    },
    (v) => {
        v.header.replayPrefix.sourceRawSha256 = 'wrong';
    },
    (v) => {
        v.records[0].rawEvents = [{ type: 'fake' }];
    },
    (v) => {
        v.records[0].accepted.p = [{ type: 'move' }];
    },
    (v) => {
        v.records[1].observation.tick++;
    },
    (v) => {
        v.header.replayPrefix.nextPreStateSha256 = 'wrong';
    },
    (v) => {
        v.records[1].humanActions = a.records[1].humanActions;
    },
]) {
    const invalid = structuredClone(b);
    edit(invalid);
    assert.throws(() => ManualForkComparison.compare(a, invalid));
}
console.log('paired fork lineage, divergence, censoring and corruption tests passed');
