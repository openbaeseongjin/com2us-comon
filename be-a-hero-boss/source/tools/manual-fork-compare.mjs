/** Compare certified direct-play continuations from one natural match family.
 * The replayed prefix never supplies additional independent training examples. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

export class ManualForkComparison {
    static read(raw, certPath, auditPath) {
        const bytes = readFileSync(raw);
        const records = bytes.toString('utf8').trim().split('\n').map(JSON.parse);
        const header = records.shift();
        const footer = records.pop();
        const cert = readJson(certPath);
        const audit = readJson(auditPath);
        const digest = sha(bytes);
        assert.equal(header.schema, 'bearo-human-demo-v1');
        assert.equal(header.source, 'manual-local-ui');
        assert.equal(cert.schema, 'bearo-demo-replay-verification-v1');
        assert.equal(cert.rawSha256, digest);
        assert.equal(cert.matchId, header.matchId);
        assert.equal(cert.seed, header.seed);
        assert.equal(cert.exactPreStates, records.length);
        assert.equal(cert.exactAllInputs, records.length);
        assert.equal(cert.ticks, records.length);
        assert.equal(footer.ticks, records.length);
        assert.equal(cert.truncated, footer.truncated);
        assert.deepEqual(cert.winner, footer.winner);
        assert.equal(audit.rawSha256, digest);
        assert.equal(audit.ticks, records.length);
        assert.equal(audit.alternate.growthObjective, 'equipped-gear-v2');
        for (const [i, row] of records.entries()) {
            assert.equal(row.tick, i + 1);
            assert.equal(row.preTick, i);
            assert.deepEqual(row.humanActions, row.accepted[header.localId]);
        }
        return { header, footer, records, cert, audit, digest };
    }

    static compare(source, fork) {
        const a = source.header;
        const b = fork.header;
        assert.ok(!a.replayPrefix, 'A nested fork requires explicit root identity');
        assert.ok(b.replayPrefix, 'Missing fork provenance');
        const { cutTick: cut, sourceRawSha256, nextPreStateHash, nextPreStateSha256 } = b.replayPrefix;
        assert.equal(sourceRawSha256, source.digest);
        assert.notEqual(a.runId, b.runId);
        for (const k of ['matchId', 'seed', 'localId', 'seat', 'ids', 'tickRate']) {
            assert.deepEqual(a[k], b[k]);
        }
        for (const k of ['version', 'sourceBase', 'gameKit']) {
            assert.equal(a.product[k], b.product[k]);
        }
        assert.equal(source.cert.verifierCommit, fork.cert.verifierCommit);
        assert.ok(Number.isSafeInteger(cut) && cut > 0 && cut < Math.min(source.records.length, fork.records.length));
        for (let i = 0; i < cut; i++) {
            for (const k of ['observation', 'accepted', 'humanActions', 'rawEvents', 'winner']) {
                assert.deepEqual(source.records[i][k], fork.records[i][k], `Prefix ${i + 1}: ${k}`);
            }
        }
        const pre = source.records[cut].observation;
        assert.deepEqual(pre, fork.records[cut].observation);
        assert.equal(sha(JSON.stringify(pre)), nextPreStateSha256);
        assert.equal(hashBytes(createValueCodec({ omitUndefined: true }).encode(pre)), nextPreStateHash);
        assert.ok(!pre.winner);
        const divergence = source.records.slice(cut).findIndex((row, i) => {
            const other = fork.records[cut + i];
            return other && JSON.stringify(row.humanActions) !== JSON.stringify(other.humanActions);
        });
        assert.ok(divergence >= 0, 'No directly different subsequent action');
        const divergenceTick = cut + divergence + 1;
        const summary = (episode) => {
            const { records, header, footer, audit, digest } = episode;
            const player = records.at(-1).observation.content.world.players.find((p) => p.id === header.localId);
            const crafts = audit.sameLifeProvenance.flatMap((life) => life.crafts).filter((c) => c.tick > cut);
            return {
                rawSha256: digest,
                recordedTicks: records.length,
                directSuffixTicks: records.length - cut,
                terminal: footer.truncated ? 'censored' : footer.winner?.playerId === header.localId ? 'win' : 'loss',
                winner: footer.winner,
                preTerminalHp: player.hp,
                firstDivergentAction: records[divergenceTick - 1].humanActions,
                crafts,
                shadow: player.shadowResult,
                metrics: audit.metrics,
            };
        };
        const first = summary(source);
        const second = summary(fork);
        return {
            schema: 'bearo-paired-manual-strategy-v1',
            familyId: source.digest,
            seed: a.seed,
            matchId: a.matchId,
            verifierCommit: source.cert.verifierCommit,
            verifiedSharedPrefixTicks: cut,
            divergenceTick,
            uniqueDirectTicks: source.records.length + fork.records.length - cut,
            independentFamilies: 1,
            splitPolicy: 'keep-both-continuations-in-same-family',
            source: first,
            fork: second,
            terminalWinnerPreference:
                first.terminal === 'win' && second.terminal === 'loss'
                    ? 'source'
                    : second.terminal === 'win' && first.terminal === 'loss'
                      ? 'fork'
                      : null,
            promotionEligible: false,
        };
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const args = process.argv.slice(2);
    assert.equal(args.length, 6, 'Provide source raw/cert/audit and fork raw/cert/audit');
    const source = ManualForkComparison.read(...args.slice(0, 3));
    const fork = ManualForkComparison.read(...args.slice(3, 6));
    console.log(JSON.stringify(ManualForkComparison.compare(source, fork), null, 2));
}
