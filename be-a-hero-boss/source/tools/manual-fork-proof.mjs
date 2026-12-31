/** Prepare a natural fork from an exact archived assistant match. No synthetic
 * action is created; the prefix is a replay, not new demonstration data. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';
import { createSessionHost } from '../src/session/inputs.js';

const [rawFile, certFile, cutText, out] = process.argv.slice(2);
assert.ok(rawFile && certFile && cutText && out);
const bytes = readFileSync(rawFile),
    cert = JSON.parse(readFileSync(certFile, 'utf8').replace(/^\uFEFF/, ''));
const sha = (x) => createHash('sha256').update(x).digest('hex');
const rows = bytes.toString('utf8').trim().split('\n').map(JSON.parse),
    header = rows.shift(),
    footer = rows.pop();
const cut = Number(cutText),
    codec = createValueCodec({ omitUndefined: true });
assert.equal(cert.schema, 'bearo-demo-replay-verification-v1');
assert.equal(cert.rawSha256, sha(bytes));
assert.equal(cert.matchId, header.matchId);
assert.equal(cert.seed, header.seed);
assert.equal(cert.exactPreStates, rows.length);
assert.equal(cert.exactAllInputs, rows.length);
assert.equal(cert.ticks, footer.ticks);
assert.deepEqual(cert.winner, footer.winner);
assert.equal(cert.truncated, footer.truncated);
assert.equal(header.source, 'manual-local-ui');
assert.ok(Number.isSafeInteger(cut) && cut > 0 && cut < rows.length);
const normalize = (v) => JSON.parse(JSON.stringify(v));
let accepted;
const host = createSessionHost({
    matchId: header.matchId,
    seats: header.ids.map((id) => ({ id, source: id === header.localId ? 'remote' : 'ai' })),
    onInputs(tick, applied) {
        accepted = { tick, rows: Object.fromEntries(applied) };
    },
});
try {
    const inputs = [];
    for (let i = 0; i < cut; i++) {
        const row = rows[i];
        assert.equal(row.preTick, i);
        assert.equal(row.tick, i + 1);
        const pre = normalize(host.snapshot(header.localId).snapshot);
        assert.deepEqual(pre, row.observation);
        assert.deepEqual(row.humanActions, row.accepted[header.localId]);
        host.stepFrame(new Map([[header.localId, row.humanActions]]), [header.localId]);
        assert.equal(accepted.tick, i + 1);
        assert.deepEqual(normalize(accepted.rows), row.accepted);
        inputs.push(row.humanActions);
    }
    const pre = normalize(host.snapshot(header.localId).snapshot);
    assert.deepEqual(pre, rows[cut].observation);
    assert.ok(!pre.winner);
    const own = pre.content.world.players.find((p) => p.id === header.localId);
    const bundle = {
        schema: 'bearo-manual-fork-prefix-v1',
        sourceRawSha256: cert.rawSha256,
        sourceVerifierCommit: cert.verifierCommit,
        product: header.product,
        matchId: header.matchId,
        seed: header.seed,
        localId: header.localId,
        ids: header.ids,
        cutTick: cut,
        prefixInputs: inputs,
        nextPreStateHash: hashBytes(codec.encode(pre)),
        nextPreStateSha256: sha(JSON.stringify(pre)),
        checkpointHash: hashBytes(codec.encode(host.save())),
        outcomeContext: { place: own.place, hp: own.hp, bag: own.bag, challenge: pre.challenge },
        exactPreStates: cut,
        exactAllInputs: cut,
        sourceNextActions: rows[cut].humanActions,
    };
    writeFileSync(out, JSON.stringify(bundle), { flag: 'wx' });
    console.log(JSON.stringify({ ...bundle, prefixInputs: undefined }));
} finally {
    host.close();
}
