/** Evaluate research reward signals on certified, real manual play; never PPO. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { HuntProgress, LongHorizonOutcomes } from './league-strategy.mjs';
import { measures, readOutcome } from './evaluate-policy-skills.mjs';
import { ITEMS, isEquipped, levelOf } from '../src/sim/gear.js';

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
const alternate = new LongHorizonOutcomes('equipped-gear-v2');

/** Retrospective source audit, not policy observation/reward. Own inventory
 * attribution is conservative: any unknown pickup/spend ambiguity remains
 * unknown. No credit for an unrelated previous life or rival-owned drop. */
class LifeProvenance {
    lives = [];
    current = this.newLife(0);
    ownGuaranteed = new Map();

    newLife(startTick) {
        return { segmentStartTick: startTick, respawnTick: null, endTick: null, kills: [], pickups: [], crafts: [] };
    }

    observe(pre, post, id) {
        const a = pre.content.world.players.find((p) => p.id === id);
        const b = post.content.world.players.find((p) => p.id === id);
        const own = post.events.filter((ev) => ev.id === id);
        const life = this.current;
        if (a.place === 'dead' && b.place !== 'dead') {
            life.respawnTick = post.tick;
        }
        for (const event of own) {
            if (event.type === 'hunt-kill') {
                life.kills.push({ tick: post.tick, monster: event.monster, material: event.item });
            } else if (event.type === 'hunt-pickup') {
                const drop = pre.content.world.hunt.drops.find((d) => d.id === event.drop);
                const kills = life.kills.filter((k) => k.tick === drop?.born && k.material === event.item);
                const sameLifeOwn = drop?.owner === id && kills.length > 0;
                life.pickups.push({
                    tick: post.tick,
                    drop: event.drop,
                    material: event.item,
                    owner: drop?.owner ?? null,
                    born: drop?.born ?? null,
                    source: sameLifeOwn
                        ? 'same-life-own-kill'
                        : drop?.owner === id
                          ? 'own-other-life-or-unverified'
                          : drop
                            ? 'rival'
                            : 'unknown',
                    monster: sameLifeOwn && kills.length === 1 ? kills[0].monster : null,
                });
                if (sameLifeOwn) {
                    this.ownGuaranteed.set(event.item, (this.ownGuaranteed.get(event.item) ?? 0) + 1);
                }
            } else if (event.type === 'world-gear' && event.intent === 'forge') {
                const item = ITEMS.find((i) => i.id === event.item);
                assert.ok(item);
                const cost = levelOf(a, item) < 0 ? item.craft : item.costs[levelOf(a, item)];
                const eligible =
                    !own.some((e) => e.type === 'hunt-pickup') &&
                    own.filter((e) => e.type === 'world-gear' && e.intent === 'forge').length === 1;
                const ingredients = Object.entries(cost ?? {}).map(([key, required]) => {
                    const observedSpent = a.bag[key] - b.bag[key];
                    const minOwn = Math.min(
                        required,
                        Math.max(0, required - (a.bag[key] - (this.ownGuaranteed.get(key) ?? 0))),
                    );
                    return {
                        material: key,
                        required,
                        observedSpent,
                        sameLifeOwnMinimum: eligible && observedSpent === required ? minOwn : 0,
                    };
                });
                life.crafts.push({
                    tick: post.tick,
                    item: item.id,
                    equipped: isEquipped(b, item),
                    tier: levelOf(b, item),
                    ingredients,
                    verifiedOwnRecipe:
                        ingredients.length > 0 && ingredients.every((i) => i.required === i.sameLifeOwnMinimum),
                });
            }
        }
        for (const [key, before] of Object.entries(a.bag)) {
            const spent = Math.max(0, before - b.bag[key]);
            this.ownGuaranteed.set(key, Math.max(0, Math.min(b.bag[key], (this.ownGuaranteed.get(key) ?? 0) - spent)));
        }
        if (own.some((event) => event.type === 'world-fall')) {
            life.endTick = post.tick;
            this.lives.push(life);
            this.current = this.newLife(post.tick + 1);
            this.ownGuaranteed.clear();
        }
    }

    summary() {
        return [...this.lives, this.current];
    }
}
const provenance = new LifeProvenance();
const targets = new Map();
const encounter = { id: null, startHp: 0 };
const positive = [],
    alternatePositive = [];
for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    // Certified pre-state of tick n+1 equals the actual post-state of n.
    const view = row.observation;
    assert.equal(view.id, header.localId);
    readOutcome(view, header.localId, m, encounter);
    provenance.observe(rows[i - 1].observation, view, header.localId);
    HuntProgress.observe(m, targets, view);
    const value = rewards.advance(m, view);
    const alt = alternate.advance(m, view);
    if (alt.some((x) => x > 0)) {
        alternatePositive.push({ tick: view.tick, reward: alt });
    }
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
            alternate: {
                growthObjective: alternate.growthMode,
                totals: alternate.totals(),
                positive: alternatePositive,
            },
            sameLifeProvenance: provenance.summary(),
            metrics: m,
            positive,
        },
        null,
        2,
    ),
);
