/** Actual outcome-linked candidate intent/target labels. No reconstructed macro
 * action, no hidden state/target leakage into decision-time observations. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { ContentPolicy } from '../src/sim/policy/content-policy.js';
import { ContentSpace } from '../src/sim/policy/content-space.js';
import { ManualProjection } from './manual-demo-project.mjs';
import { SemanticRasterCache } from '../src/sim/policy/semantic-raster.js';
import { INTENT } from '../src/sim/policy/world-space.js';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const parse = (bytes) => bytes.toString('utf8').trim().split('\n').map(JSON.parse);
const eventList = (row, id) => row.rawEvents.flatMap((batch) => batch.events ?? []).filter((e) => e.id === id);

export class GoalEvidence {
    constructor(archive, cert, projection, manifest) {
        this.rows = archive.slice(1, -1);
        this.header = archive[0];
        this.cert = cert;
        this.projection = projection;
        this.manifest = manifest;
        this.id = this.header.localId;
        this.suggestions = [];
        this.missed = [];
    }

    player(row) {
        return row.observation.content.world.players.find((p) => p.id === this.id);
    }

    add(tick, intent, target, event, outcomeTick) {
        assert.ok(tick <= outcomeTick && tick > 0);
        this.suggestions.push({ tick, intent, target, event, outcomeTick });
    }

    milestones() {
        for (const event of this.projection.at(-1).strategicGoals.labels) {
            // Initial semantic approach, observed pickup; no bare gate entry as
            // a success surrogate. Attack execution is separately evidenced.
            if (['world-enter', 'hunt-kill', 'hunt-pickup'].includes(event.event)) {
                this.add(event.startTick, ...event.goal, event.event, event.outcomeTick);
            }
        }
        // Admission alone is not a successful boss strategy. A real own
        // challenge with subsequent damage supplies a local travel milestone.
        for (const event of this.projection.at(-1).strategicGoals.labels) {
            if (event.event !== 'world-boss') {
                continue;
            }
            const arrival = this.rows[event.outcomeTick];
            const challenge = arrival?.observation?.challenge;
            if (challenge?.playerId !== this.id || this.player(arrival).place !== 'castle') {
                continue;
            }
            const damage = this.rows
                .slice(event.outcomeTick)
                .find(
                    (row) =>
                        row.observation.challenge?.id === challenge.id &&
                        this.player(row).place === 'castle' &&
                        row.observation.arena?.damageDealt > 0,
                );
            if (damage) {
                this.add(event.startTick, ...event.goal, 'boss-entry-with-own-damage', damage.preTick);
            }
        }
        let lastMotion = null;
        for (const row of this.rows) {
            const p = this.player(row);
            if (p.place !== 'field') {
                lastMotion = null;
            }
            if (
                p.place === 'field' &&
                row.humanActions.some((a) => a.type === 'input' && (a.value.moveX || a.value.moveY))
            ) {
                lastMotion = row.tick;
            }
            for (const ev of eventList(row, this.id)) {
                if (ev.type === 'world-gear' && ev.intent === 'forge') {
                    this.add(row.tick, INTENT.forge, 'item:' + ev.item, 'actual-forge', row.tick);
                }
                if (ev.type === 'world-return' && lastMotion && row.tick - lastMotion <= 40) {
                    this.add(lastMotion, INTENT.return, 'field:gate:' + ev.region, 'actual-return', row.tick);
                }
            }
        }
    }

    attacks() {
        let attack = null;
        const flush = () => {
            if (attack?.directEdge && attack.hits.size === 1) {
                const [target] = attack.hits;
                this.add(
                    attack.tick,
                    INTENT.combat,
                    'monster:' + target,
                    'successful-attack-onset',
                    attack.lastHitTick,
                );
            }
            attack = null;
        };
        for (let i = 0; i + 1 < this.rows.length; i++) {
            const row = this.rows[i],
                next = this.rows[i + 1];
            const a = this.player(row),
                b = this.player(next);
            if (a.place !== 'field' || b.place !== 'field') {
                flush();
                continue;
            }
            const before = a.battle.hero.attack,
                after = b.battle.hero.attack;
            const onset = after && (!before || after.timeMs < before.timeMs);
            if (onset) {
                flush();
                const edge = after.heavy ? 'heavyPressed' : 'attackPressed';
                const directEdge = row.humanActions.some((a) => a.type === 'input' && a.value[edge] === true);
                // Exclude buffered attacks without a same-tick edge from
                // actor supervision; their onset is not the decision time.
                attack = { tick: row.tick, directEdge, hits: new Set(), lastHitTick: row.tick };
            }
            for (const ev of eventList(row, this.id)) {
                if (ev.type === 'hunt-hit' && attack && ev.damage > 0 && !(before && onset)) {
                    attack.hits.add(ev.monster);
                    attack.lastHitTick = row.tick;
                }
            }
            if (!after) {
                flush();
            }
        }
        flush();
    }

    castleAttacks() {
        let attack = null;
        const flush = () => {
            if (attack?.directEdge && attack.hitTick != null) {
                this.add(attack.tick, INTENT.combat, attack.target, 'successful-boss-attack-onset', attack.hitTick);
            }
            attack = null;
        };
        for (let i = 0; i + 1 < this.rows.length; i++) {
            const row = this.rows[i],
                next = this.rows[i + 1];
            const a = row.observation.arena,
                b = next.observation.arena;
            const challenge = row.observation.challenge;
            if (
                this.player(row).place !== 'castle' ||
                this.player(next).place !== 'castle' ||
                challenge?.playerId !== this.id ||
                next.observation.challenge?.id !== challenge.id ||
                !a ||
                !b
            ) {
                flush();
                continue;
            }
            const before = a.hero.attack,
                after = b.hero.attack;
            const onset = after && (!before || after.timeMs < before.timeMs);
            if (onset) {
                flush();
                const edge = after.heavy ? 'heavyPressed' : 'attackPressed';
                const directEdge = row.humanActions.some(
                    (input) => input.type === 'input' && input.value[edge] === true,
                );
                attack = { tick: row.tick, target: 'boss:' + challenge.id, directEdge, hitTick: null };
            }
            // Raw battle events are this local authoritative arena; verify that
            // own damageDealt actually rose and reject ambiguous attack overlap.
            if (
                attack &&
                !(before && onset) &&
                b.damageDealt > a.damageDealt &&
                row.rawEvents.some(
                    (batch) =>
                        batch.type === 'battle' &&
                        batch.events?.some((event) => event.type === 'hit' && event.damage > 0),
                )
            ) {
                attack.hitTick ??= row.tick;
            }
            if (!after) {
                flush();
            }
        }
        flush();
    }
    label() {
        const grouped = new Map();
        for (const suggestion of this.suggestions) {
            const list = grouped.get(suggestion.tick) ?? [];
            list.push(suggestion);
            grouped.set(suggestion.tick, list);
        }
        const labels = [];
        const memory = { phase: null, lastFactors: null, duration: 1, remaining: 0, regionMemoryById: {} };
        const cache = this.manifest.global ? new SemanticRasterCache() : undefined;
        for (const row of this.rows) {
            const old = this.projection[row.tick];
            assert.equal(old.tick, row.tick);
            if (!grouped.has(row.tick)) {
                // Recompute history exactly, including visible region memory.
                ManualProjection.observe(row.observation, memory, this.manifest, cache);
                memory.lastFactors = old.status === 'exact' ? old.factors : null;
                continue;
            }
            const { rows, result } = ManualProjection.observe(row.observation, memory, this.manifest, cache);
            assert.deepEqual(result.observation, old.observation, 'Decision-time observation drift');
            memory.lastFactors = old.status === 'exact' ? old.factors : null;
            const tuples = rows.map(ContentPolicy.factors);
            const visibleColumn = ContentSpace.featureIds.indexOf('spatial:visible');
            const visible = new Set(
                result.observation.keys.filter(
                    (_, i) => result.observation.tokens[i * ContentSpace.tokenWidth + visibleColumn] === 1,
                ),
            );
            const evidence = grouped.get(row.tick).filter((ev) => {
                const needsVisible =
                    ev.target.startsWith('monster:') || ev.target.startsWith('drop:') || ev.target.startsWith('boss:');
                const allowed =
                    tuples.some((t) => t[0] === ev.intent && t[1] === ev.target) &&
                    (!needsVisible || visible.has(ev.target));
                if (!allowed) {
                    this.missed.push({ ...ev, reason: 'not-legal-visible-at-decision' });
                }
                return allowed;
            });
            const intents = new Set(evidence.map((e) => e.intent));
            if (intents.size !== 1) {
                if (evidence.length) {
                    this.missed.push({ tick: row.tick, reason: 'ambiguous-intent', evidence });
                }
                continue;
            }
            const targets = new Set(evidence.map((e) => e.target));
            const intent = [...intents][0];
            const factors = tuples.find((t) => t[0] === intent && targets.has(t[1]));
            let prefix = tuples;
            const legal = factors.map((f, k) => {
                const support = [...new Set(prefix.map((p) => p[k]))];
                prefix = prefix.filter((p) => p[k] === f);
                return support;
            });
            assert.ok(prefix.length === 1);
            // Multi-target pickup at the same boundary gives intent evidence
            // but no unique target. Lower factors are always unlabeled.
            labels.push({
                tick: row.tick,
                factors,
                legal,
                tuples,
                labelMask: [true, targets.size === 1, false, false, false, false],
                evidence,
                phase: old.phase,
            });
        }
        return labels;
    }

    static run(rawPath, certPath, projectionPath, modelPath, output) {
        const raw = readFileSync(rawPath),
            model = readFileSync(modelPath),
            projectionBytes = readFileSync(projectionPath);
        const cert = JSON.parse(readFileSync(certPath, 'utf8').replace(/^\uFEFF/, ''));
        const archive = parse(raw),
            projection = parse(gunzipSync(projectionBytes));
        const header = archive[0],
            footer = archive.at(-1);
        assert.equal(cert.schema, 'bearo-demo-replay-verification-v1');
        assert.equal(cert.rawSha256, hash(raw));
        assert.equal(cert.rawSha256, projection.at(-1).rawSha256);
        assert.equal(cert.exactPreStates, footer.ticks);
        assert.equal(cert.exactAllInputs, footer.ticks);
        assert.equal(cert.matchId, header.matchId);
        assert.equal(cert.seed, header.seed);
        assert.equal(projection[0].modelSha256, hash(model));
        assert.deepEqual(projection[0].demonstration, header);
        const job = new this(archive, cert, projection, JSON.parse(model));
        job.milestones();
        job.attacks();
        job.castleAttacks();
        const labels = job.label();
        const result = {
            schema: 'bearo-outcome-goals-v1',
            modelSha256: hash(model),
            projectionSha256: hash(projectionBytes),
            rawSha256: hash(raw),
            verifierCommit: cert.verifierCommit,
            matchId: header.matchId,
            seed: header.seed,
            labels,
            missed: job.missed,
        };
        writeFileSync(output, JSON.stringify(result), { flag: 'wx' });
        console.log(
            JSON.stringify({
                matchId: result.matchId,
                labels: labels.length,
                targetLabels: labels.filter((x) => x.labelMask[1]).length,
                attackLabels: labels.filter((x) =>
                    x.evidence.some((e) =>
                        ['successful-attack-onset', 'successful-boss-attack-onset'].includes(e.event),
                    ),
                ).length,
                missed: job.missed.length,
            }),
        );
    }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const [, , archive, cert, projection, model, output] = process.argv;
    if (!archive || !cert || !projection || !model || !output) {
        throw new Error('Usage: raw certificate projection model output');
    }
    GoalEvidence.run(archive, cert, projection, model, output);
}
