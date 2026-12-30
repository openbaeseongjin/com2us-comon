import { ITEMS } from '../src/sim/gear.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [base, prior, candidate, oldSkill, newSkill] = process.argv
    .slice(2)
    .map((p) => JSON.parse(readFileSync(p, 'utf8')));
assert.equal(base.races.length, base.seeds.length);
assert.ok(base.races.length >= 4);
assert.equal(base.opponentSha256, null);
assert.equal(base.kind, 'baseline');
assert.equal(prior.kind, 'v4');
assert.equal(candidate.kind, 'strategy');
assert.equal(prior.modelSha256, oldSkill.modelSha256);
assert.equal(candidate.modelSha256, newSkill.modelSha256);
for (const run of [prior, candidate]) {
    assert.deepEqual(run.seeds, base.seeds);
    assert.equal(run.ticks, base.ticks);
    assert.equal(run.opponentSha256, null);
    assert.equal(run.races.length, base.seeds.length);
}
assert.equal(new Set(candidate.races.map((r) => r.seat)).size, 4);
assert.equal(oldSkill.rows.length, newSkill.rows.length);
let lost = 0,
    gained = 0;
for (const [i, row] of oldSkill.rows.entries()) {
    const other = newSkill.rows[i];
    for (const key of ['digest', 'seat', 'replica', 'rng', 'checkpointTick']) {
        assert.equal(other[key], row[key]);
    }
    lost += Number(row.success && !other.success);
    gained += Number(!row.success && other.success);
}
const report = {
    policy: candidate.modelSha256,
    prior: prior.modelSha256,
    ticks: base.ticks,
    encounters: { trials: oldSkill.rows.length, before: oldSkill.success, after: newSkill.success, lost, gained },
    races: [],
};
function summarize(r) {
    const m = r.metrics;
    assert.equal(m.illegal, 0);
    assert.equal(m.applied, m.requested);
    // A complete sequence must occur on the same life and include an
    // equipped weapon at admission. Late scavenging or a bare entry alone
    // cannot satisfy the whole sequence.
    let stages = [],
        armed = false,
        chain = null;
    for (const e of r.events) {
        if (e.type === 'world-fall') {
            stages = [];
            armed = false;
        }
        if (e.type === 'weapon-change') {
            armed = !!e.weapon;
        }
        if (e.type === ['world-enter', 'hunt-kill', 'hunt-pickup', 'world-return'][stages.length]) {
            stages.push(e.tick);
        } else if (
            stages.length === 4 &&
            e.type === 'world-gear' &&
            e.intent === 'forge' &&
            ITEMS.some((item) => item.slot === 'weapon' && item.id === e.item)
        ) {
            stages.push(e.tick);
        } else if (stages.length === 5 && e.type === 'world-boss' && armed) {
            chain ??= [...stages, e.tick];
        }
    }
    return {
        chain,
        growth: r.events
            .filter((e) => e.type === 'progress' && chain && e.tick >= chain[0] && e.tick <= chain[5])
            .map((e) => ({ tick: e.tick, level: e.regionLevel, region: e.region, weapon: e.weapon, bag: e.bag })),
        entry: m.firstEntry,
        hits: m.huntHits,
        kills: m.kills,
        pickups: m.pickups,
        returns: m.returns,
        firstWeaponForge: m.firstWeaponForge,
        firstEquip: m.firstEquip,
        armedChallenges: m.armedChallenges,
        damage: m.bossDamage,
        falls: m.falls,
        illegal: m.illegal,
        won: m.won,
        winner: m.winner,
        timeout: m.timeout,
        ticks: m.elapsedTicks,
    };
}
for (const [i, r] of base.races.entries()) {
    const old = prior.races[i],
        next = candidate.races[i];
    for (const key of ['seed', 'seat', 'id', 'rng', 'initialHash']) {
        assert.equal(old[key], r[key]);
        assert.equal(next[key], r[key]);
    }
    report.races.push({
        seed: r.seed,
        seat: r.seat,
        initialHash: r.initialHash,
        baseline: summarize(r),
        prior: summarize(old),
        candidate: summarize(next),
    });
}
console.log(JSON.stringify(report));
