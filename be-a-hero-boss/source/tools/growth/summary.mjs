import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rows = process.argv.slice(2).flatMap((path) =>
    readFileSync(path, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line)),
);
assert.ok(rows.length);
const group = (r) => [r.opponent, r.seed, r.miss, r.cost, r.route].join('/');
const key = (r) => group(r) + '/' + r.seat;
const trials = rows.filter((r) => !r.join);
const twins = new Map(rows.filter((r) => r.join).map((r) => [key(r), r]));
const groups = Map.groupBy(trials, group);
const mean = (values) =>
    values.length ? (values.reduce((a, b) => a + Math.round(b * 20), 0) / values.length / 20).toFixed(2) : '-';
const summary = [];
for (const [name, list] of groups) {
    assert.deepEqual(list.map((r) => r.seat).sort(), [0, 1, 2, 3], name);
    const entries = list.filter((r) => r.first);
    const completed = list.filter((r) => r.winner);
    summary.push({
        name,
        wins: list.filter((r) => r.win).length,
        games: list.length,
        timeout: list.length - completed.length,
        entered: entries.length,
        first: mean(entries.map((r) => r.first)),
        deaths: list.reduce((n, r) => n + r.deaths, 0),
        finish: mean(completed.map((r) => r.time)),
    });
}
console.table(summary);
const pairs = [];
for (const r of trials) {
    if (r.entries[0]?.[1] === 'p' + r.seat || !r.entries.length) {
        continue;
    }
    const twin = twins.get(key(r));
    assert.equal(!!r.opportunity, !!twin, key(r));
    if (twin) {
        assert.deepEqual(twin.entries[0], r.entries[0]);
        assert.deepEqual(twin.opportunity, r.opportunity);
        twins.delete(key(r));
    }
    const result = (x) => (x ? [x.entries[1]?.[1] ?? '-', x.winner ?? '-'].join('/') : '-');
    pairs.push({
        key: key(r),
        at: r.opportunity?.[0] ?? '-',
        shadowTicks: twin?.shadow ?? 0,
        delay: twin?.winner && r.winner ? (twin.time - r.time).toFixed(2) : '-',
        forgeDelay: twin?.forge[1] && r.forge[1] ? (twin.forge[1][0] - r.forge[1][0]).toFixed(2) : '-',
        farm: result(r),
        join: result(twin),
    });
}
assert.equal(twins.size, 0);
assert.equal(rows.length, trials.length + trials.filter((r) => r.opportunity).length);
console.table(pairs);
