/** Pair by starting observation. These windows can overlap; the trial unit
 * is a match with a specific timing and attack order, not each recorded tick. */
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const [mode, ...files] = process.argv.slice(2);
assert.ok(files.length > 0 && ['probe', 'race'].includes(mode));
const data = files.map((file) => JSON.parse(readFileSync(file)));
const sum = (rows, key) => rows.reduce((n, x) => n + Number(x[key]), 0);
const models = new Set(data.map((row) => row.modelSha256 ?? row.candidateSha256));
assert.equal(models.size, 1);
assert.equal(new Set(data.map((row) => JSON.stringify([row.seed, row.seat, row.tempo, row.order]))).size, data.length);
const report = { mode, model: [...models][0], cases: data.length };
if (mode === 'probe') {
    const arms = ['carried', 'resetOnce', 'resetEvery'];
    if (data.every((d) => d.probes.every((p) => p.noCredit))) {
        arms.push('noCredit');
    }
    const fields = ['bossDamage', 'taken', 'deaths', 'aliveTicks', 'illegal'];
    const stack = data.flatMap((d) => d.probes);
    report.windows = stack.length;
    report.replayTicks = sum(
        stack.map((p) => p.carried),
        'replayTicks',
    );
    report.fixedChecks = sum(
        stack.map((p) => p.resetEvery),
        'fixedChecks',
    );
    report.byRelease = [1, 2, 3].map((release) => {
        const rows = stack.filter((p) => p.release === release);
        const stats = { release, covered: rows.length };
        for (const arm of arms) {
            const results = rows.map((p) => p[arm]);
            stats[arm] = Object.fromEntries(fields.map((k) => [k, sum(results, k)]));
        }
        return stats;
    });
    report.columns = ['release', 'pattern', ...arms];
    report.outcomeFields = fields;
    report.details = data.map(({ seed, tempo, order, seat, probes, ticks }) => ({
        seed,
        tempo,
        order,
        seat,
        ticks,
        results: probes.map((p) => {
            assert.equal(p.release, p.count);
            assert.equal(p.carried.startCount, p.release);
            assert.equal(p.resetOnce.startCount, 0);
            assert.equal(p.resetEvery.startCount, 0);
            assert.equal(p.resetEvery.fixedChecks, p.carried.replayTicks);
            return [p.release, p.pattern, ...arms.map((k) => fields.map((f) => p[k][f]))];
        }),
    }));
} else {
    assert.equal(new Set(data.map((d) => d.priorSha256)).size, 1);
    report.priorSha256 = data[0].priorSha256;
    for (const key of ['prior', 'candidate']) {
        const rows = data.map((d) => d[key]);
        report[key] = Object.fromEntries(
            [
                'totalBossDamage',
                'totalAliveTicks',
                'wins',
                'bossGames',
                'chains',
                'timeouts',
                'illegal',
                'castleTaken',
            ].map((k) => [k, sum(rows, k)]),
        );
    }
    report.details = data.map(({ seed, tempo, order, seat, races }) => ({
        seed,
        tempo,
        order,
        seat,
        prior: races[0].prior.fights,
        candidate: races[0].candidate.fights,
    }));
}
console.log(JSON.stringify(report));
