/** Compare complete, paired strategy-race reports. Emit only audit metrics, never raw traces. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ITEMS } from '../src/sim/gear.js';

const files = process.argv.slice(2);
assert.equal(files.length, 2, 'Usage: node tools/compare-boss-races.mjs PRIOR.json NEW.json');
const [prior, candidate] = files.map((path) => JSON.parse(readFileSync(path, 'utf8')));
const weaponIds = new Set(ITEMS.filter((item) => item.slot === 'weapon').map((item) => item.id));

function summarize({ events, metrics: m, id }) {
    assert.equal(m.requested, m.applied + m.illegal);
    assert.equal(m.won, m.winner === id);
    assert.equal(m.timeout, m.winner === null);
    const fights = [];
    let active = null,
        weapon = null,
        chain = null,
        stages = [];
    let lastTick = 0;
    function close(end, result) {
        // Admission itself is post-step. First combat input occurs on the next step.
        active.aliveTicks = end - active.entry;
        active.result = result;
        active = null;
    }

    for (const e of events) {
        assert.ok(Number.isSafeInteger(e.tick) && e.tick >= lastTick && e.tick <= m.elapsedTicks);
        lastTick = e.tick;
        if (e.type === 'weapon-change') {
            weapon = e.weapon;
        }
        if (e.type === ['world-enter', 'hunt-kill', 'hunt-pickup', 'world-return'][stages.length]) {
            stages.push(e.tick);
        } else if (stages.length === 4 && e.type === 'world-gear' && e.intent === 'forge' && weaponIds.has(e.item)) {
            stages.push(e.tick);
        }
        if (e.type === 'world-boss') {
            assert.equal(active, null, 'Overlapping boss admissions');
            if (stages.length === 5 && weapon) {
                chain ??= [...stages, e.tick];
            }
            active = {
                entry: e.tick,
                weapon,
                damage: 0,
                taken: 0,
                evades: 0,
                airClears: 0,
                parries: 0,
                guardedHits: 0,
            };
            fights.push(active);
        }
        if (e.type === 'world-fall') {
            stages = [];
            weapon = null;
            // The battle publishes death and world-fall in the same step.
            if (active && e.source === 'castle') {
                close(e.tick, 'death');
            }
        }
        if (!active || !Number.isInteger(e.id)) {
            continue;
        }
        if (e.type === 'hit' && e.shadowId === undefined) {
            active.damage += e.damage;
        } else if (e.type === 'hurt') {
            active.taken += e.damage;
            active.guardedHits += Number(!!e.guarded);
        } else if (e.type === 'evade') {
            active.evades++;
        } else if (e.type === 'airClear') {
            active.airClears++;
        } else if (e.type === 'parrySuccess') {
            active.parries++;
        } else if (e.type === 'death' || e.type === 'victory') {
            close(e.tick, e.type);
        }
    }
    if (active) {
        assert.ok(m.timeout, 'Missing terminal battle event');
        close(m.elapsedTicks, 'timeout');
    }
    assert.equal(fights.length, m.challenges);
    assert.equal(fights.filter((f) => f.weapon).length, m.armedChallenges);
    assert.equal(
        fights.some((f) => f.result === 'victory'),
        m.won,
    );
    // Hero hits resolve before enemy contacts. A fatal tick can hide the final
    // HP change from readOutcome even though its hit event was published.
    const best = Math.max(0, ...fights.map((f) => f.damage));
    assert.ok(best >= m.bossDamage, 'Missing boss hit events');
    return {
        chain,
        firstEntry: m.firstEntry,
        kills: m.kills,
        pickups: m.pickups,
        weaponForges: m.weaponForges,
        firstEquip: m.firstEquip,
        firstWeaponForge: m.firstWeaponForge,
        armedChallenges: m.armedChallenges,
        fights,
        bossDamage: best,
        ...(m.bossDamage !== best ? { sampledBossDamage: m.bossDamage } : {}),
        falls: m.falls,
        illegal: m.illegal,
        winner: m.winner,
        won: m.won,
        timeout: m.timeout,
        ticks: m.elapsedTicks,
    };
}

function total(rows, key) {
    return rows.reduce((sum, row) => sum + row[key], 0);
}
function aggregate(rows) {
    const fights = rows.flatMap((r) => r.fights);
    const completed = fights.filter((f) => f.result !== 'timeout');
    return {
        games: rows.length,
        wins: total(rows, 'won'),
        timeouts: total(rows, 'timeout'),
        illegal: total(rows, 'illegal'),
        entries: rows.filter((r) => r.firstEntry !== null).length,
        kills: total(rows, 'kills'),
        pickups: total(rows, 'pickups'),
        weaponForges: total(rows, 'weaponForges'),
        armedGames: rows.filter((r) => r.armedChallenges > 0).length,
        chains: rows.filter((r) => r.chain).length,
        bossGames: rows.filter((r) => r.fights.length).length,
        attempts: fights.length,
        completedAttempts: completed.length,
        totalAliveTicks: total(fights, 'aliveTicks'),
        meanCompletedAliveTicks: completed.length ? total(completed, 'aliveTicks') / completed.length : null,
        sumBestBossDamage: total(rows, 'bossDamage'),
        totalBossDamage: total(fights, 'damage'),
        castleTaken: total(fights, 'taken'),
        evades: total(fights, 'evades'),
        airClears: total(fights, 'airClears'),
        parries: total(fights, 'parries'),
        guardedHits: total(fights, 'guardedHits'),
        falls: total(rows, 'falls'),
    };
}

assert.ok(prior.seeds.length > 0 && new Set(prior.seeds).size === prior.seeds.length);
assert.deepEqual([...prior.seeds].sort(), [...candidate.seeds].sort(), 'Mismatched matches');
for (const key of ['ticks', 'opponentSha256']) {
    assert.deepEqual(prior[key], candidate[key], 'Mismatched ' + key);
}
for (const report of [prior, candidate]) {
    assert.equal(report.races.length, report.seeds.length, 'Incomplete race set');
    for (const [i, r] of report.races.entries()) {
        assert.equal(r.seed, report.seeds[i]);
        assert.equal(r.seat, (i + report.offset) % 4);
        assert.ok(r.id && r.initialHash && Number.isSafeInteger(r.rng));
        assert.ok(r.metrics.elapsedTicks <= report.ticks);
        if (r.metrics.timeout) {
            assert.equal(r.metrics.elapsedTicks, report.ticks);
        }
    }
}
const races = prior.races.map((r) => {
    const other = candidate.races.find((x) => x.seed === r.seed);
    for (const key of ['seed', 'seat', 'id', 'rng', 'initialHash']) {
        assert.equal(r[key], other[key], 'Mismatched ' + key + ' for ' + r.seed);
    }
    const before = summarize(r),
        after = summarize(other);
    // Check that the new head had no effect before the first admission.
    // An opponent's later behaviour may of course change in response.
    const entry = before.fights[0]?.entry ?? Infinity;
    assert.equal(after.fights[0]?.entry ?? Infinity, entry, 'Pre-admission drift');
    assert.deepEqual(
        r.events.filter((e) => e.tick <= entry),
        other.events.filter((e) => e.tick <= entry),
        'Pre-admission events changed',
    );
    return { seed: r.seed, seat: r.seat, initialHash: r.initialHash, prior: before, candidate: after };
});
// Holding the number and identity of races fixed prevents extra admissions
// or repeated deaths in one race from changing the comparison denominator.
const paired = races.filter(({ prior, candidate }) =>
    [prior, candidate].every((r) => r.fights.length && r.fights[0].result !== 'timeout'),
);
const firstDelta = (key) => paired.reduce((sum, r) => sum + r.candidate.fights[0][key] - r.prior.fights[0][key], 0);
console.log(
    JSON.stringify({
        pairedFirstAttempts: {
            games: paired.length,
            totalAliveTicksDelta: paired.length ? firstDelta('aliveTicks') : null,
            totalBossDamageDelta: paired.length ? firstDelta('damage') : null,
        },
        priorSha256: prior.modelSha256,
        candidateSha256: candidate.modelSha256,
        opponentSha256: prior.opponentSha256,
        ticks: prior.ticks,
        prior: aggregate(races.map((r) => r.prior)),
        candidate: aggregate(races.map((r) => r.candidate)),
        races,
    }),
);
