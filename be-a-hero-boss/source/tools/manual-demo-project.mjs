/** Offline-only projection of actual authority-applied manual UI commands. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { createGzip } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { ContentSpace } from '../src/sim/policy/content-space.js';
import { ContentPolicy } from '../src/sim/policy/content-policy.js';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';
import { SemanticRaster, SemanticRasterCache } from '../src/sim/policy/semantic-raster.js';
import { regionAt } from '../src/sim/world-map.js';
import { INTENT } from '../src/sim/policy/world-space.js';

const BUTTONS = ['attackPressed', 'heavyPressed', 'heavyHeld', 'parryPressed', 'dodge', 'jump', 'aimBoss'];
const key = (x) => JSON.stringify(x);

// Raw packet labels are a separate control space, not inferred macro factors.
// Preserve packet ordering; do not turn no-command ticks into idle or collapse
// conflicting button edges. A first single-packet control head can train only
// on eligible rows; the multi-packet rows stay available for future work.
export class ManualControlTargets {
    static encode(actions, phase) {
        const exactPackets = structuredClone(actions);
        const eligible =
            (phase === 'field' || phase === 'castle') && actions.length === 1 && actions[0].type === 'input';
        if (!eligible) {
            return { exactPackets, singleInput: null };
        }
        const value = actions[0].value;
        assert.ok(value && typeof value === 'object');
        const headingPresent = Number.isFinite(value.heading);
        return {
            exactPackets,
            singleInput: {
                move: [value.moveX ?? 0, value.moveY ?? 0],
                heading: headingPresent ? value.heading : null,
                headingVector: headingPresent ? [Math.sin(value.heading), Math.cos(value.heading)] : [0, 0],
                headingPresent,
                buttons: BUTTONS.map((button) => value[button] === true),
            },
        };
    }
}

const ordered = (x) =>
    x && typeof x === 'object' && !Array.isArray(x)
        ? Object.fromEntries(
              Object.keys(x)
                  .sort()
                  .map((k) => [k, ordered(x[k])]),
          )
        : x;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Retrospective goal labels are not raw-action equivalences. At each new
 * observed segment, remember only initially legal and visible choices.
 * A confirmed own milestone can label its matching goal; other events reset
 * the segment, and absence/unknown target is explicitly left unlabeled. */
export class StrategicGoals {
    static horizon = 400;
    phase = null;
    anchor = null;
    expired = false;
    labels = [];
    missed = [];

    static activity(actions) {
        return actions.some((action) => {
            if (action.type === 'move') {
                return Boolean(action.x || action.y);
            }
            if (action.type === 'input' || (action.type === 'shadow' && action.intent === 'control')) {
                return Boolean(
                    action.value.moveX ||
                    action.value.moveY ||
                    BUTTONS.filter((name) => name !== 'aimBoss').some((name) => action.value[name]),
                );
            }
            return true;
        });
    }

    observe(tick, phase, observation, rows, actions) {
        if (phase !== this.phase) {
            this.phase = phase;
            this.anchor = null;
            this.expired = false;
        } else if (this.anchor && tick - this.anchor.tick >= StrategicGoals.horizon) {
            this.anchor = null;
            this.expired = true;
        }
        if (!this.anchor && !this.expired && StrategicGoals.activity(actions)) {
            const col = ContentSpace.featureIds.indexOf('spatial:visible');
            const visible = new Set(
                observation.keys.filter((_, i) => observation.tokens[i * ContentSpace.tokenWidth + col] === 1),
            );
            const tuples = rows.map(ContentPolicy.factors);
            this.anchor = { tick, tuples, visible };
        }
    }

    static goal(event) {
        switch (event.type) {
            case 'world-enter':
                return [INTENT.travel, 'village:' + event.region];
            case 'world-boss':
                return [INTENT.travel, 'village:boss'];
            case 'hunt-kill':
                return [INTENT.hunt, 'monster:' + event.monster];
            case 'hunt-pickup':
                return [INTENT.pickup, 'drop:' + event.drop];
            case 'world-gear':
                return ['forge', 'equip'].includes(event.intent) && [INTENT[event.intent], 'item:' + event.item];
            default:
                return null;
        }
    }

    commit(tick, events, id) {
        const own = events
            .flatMap((e) => (e.type === 'content' && Array.isArray(e.events) ? e.events : [e]))
            .filter((e) => e.id === id);
        const outcomes = own.map((e) => [e, StrategicGoals.goal(e)]).filter(([, goal]) => goal);
        for (const [event, goal] of outcomes) {
            const anchor = this.anchor;
            const selected = anchor?.tuples.find((tuple) => tuple[0] === goal[0] && tuple[1] === goal[1]);
            const visible = !['hunt-kill', 'hunt-pickup'].includes(event.type) || anchor?.visible.has(goal[1]);
            if (selected && visible) {
                this.labels.push({
                    startTick: anchor.tick,
                    outcomeTick: tick,
                    event: event.type,
                    goal,
                    legal: [
                        [...new Set(anchor.tuples.map((x) => x[0]))],
                        [...new Set(anchor.tuples.filter((x) => x[0] === goal[0]).map((x) => x[1]))],
                    ],
                });
            } else {
                this.missed.push({
                    startTick: anchor?.tick ?? null,
                    outcomeTick: tick,
                    event: event.type,
                    goal,
                    reason: this.expired
                        ? 'segment-horizon-expired'
                        : selected
                          ? 'not-visible-at-boundary'
                          : 'not-legal-at-boundary',
                });
            }
        }
        if (outcomes.length || own.some((e) => ['world-fall', 'world-return'].includes(e.type))) {
            this.anchor = null;
            this.expired = false;
        }
    }
}

export class ManualProjection {
    static normalize(action) {
        if (!action) {
            return null;
        }
        const result = structuredClone(action);
        if (result.type === 'input' || (result.type === 'shadow' && result.intent === 'control')) {
            const value = result.value;
            // These are consumed as boolean edges / zero-default axes, not patches.
            // An absent heading remains absent (the actual angle is meaningful).
            for (const name of BUTTONS) {
                if (value[name] === false) {
                    delete value[name];
                }
            }
            for (const name of ['moveX', 'moveY']) {
                if (value[name] === 0) {
                    delete value[name];
                }
            }
        }
        if (result.type === 'move') {
            for (const name of ['blockTravel', 'lockBoss']) {
                if (result[name] === false) {
                    delete result[name];
                }
            }
        }
        return ordered(result);
    }

    static shape(action) {
        // Only diagnostic: same input kind and buttons, axes/heading differ.
        // Never use this heuristic as an actor label.
        if (!action) {
            return null;
        }
        const copy = structuredClone(action);
        if (copy.type === 'input' || (copy.type === 'shadow' && copy.intent === 'control')) {
            delete copy.value.moveX;
            delete copy.value.moveY;
            delete copy.value.heading;
        } else if (copy.type === 'move') {
            delete copy.x;
            delete copy.y;
        } else {
            return null;
        }
        return key(ordered(copy));
    }

    static classify(actions, rows) {
        const available = rows.map((row) => ({
            factors: ContentPolicy.factors(row),
            command: this.normalize(row.command),
        }));
        const fallback = available[0]?.factors ?? [0, null, 0, null, 0, 0];
        assert.equal(new Set(available.map((x) => key(x.factors))).size, available.length, 'Duplicate legal tuple');
        const action = actions.length === 1 ? this.normalize(actions[0]) : null;
        const exact = action ? available.filter((x) => key(x.command) === key(action)).map((x) => x.factors) : [];
        const factors = exact[0] ?? fallback;
        let prefix = available;
        const legal = factors.map((f, i) => {
            const support = prefix.length ? [...new Set(prefix.map((x) => x.factors[i]))] : [f];
            prefix = prefix.filter((x) => x.factors[i] === f);
            return support;
        });
        const common = [];
        for (let i = 0; i < 6; i++) {
            common.push(exact.length > 0 && (i === 0 || common[i - 1]) && exact.every((x) => x[i] === factors[i]));
        }
        const status = !actions.length
            ? 'no-command'
            : actions.length > 1
              ? 'multi-command'
              : exact.length === 1
                ? 'exact'
                : exact.length
                  ? 'equivalent'
                  : this.shape(action) && available.some((x) => this.shape(x.command) === this.shape(action))
                    ? 'lossy'
                    : 'unsupported';
        return { status, factors, legal, labelMask: common, equivalents: exact };
    }

    static observe(view, memory, manifest, cache) {
        const world = view.content.world;
        const player = world.players.find((p) => p.id === view.id);
        assert.ok(player);
        const phase = player.place;
        if (memory.phase !== phase) {
            memory.lastFactors = null;
        }
        memory.phase = phase;
        if (phase === 'field' && player.battle?.hero) {
            const h = player.battle.hero;
            const region = regionAt(h.x, h.y);
            memory.regionMemoryById[region] = { level: world.hunt.regions[region].level, lastSeenTick: world.tick };
        }
        const { observation, rows } = ContentSpace.prepare(
            view,
            view.state,
            memory,
            manifest.itemStats,
            manifest.combatOptions,
        );
        const { self, tokens, mask, keys, links } = observation;
        const result = {
            observation: { self: [...self], tokens: [...tokens], mask: [...mask], keys, links: [...links] },
        };
        if (manifest.global) {
            const rasters = SemanticRaster.observe(view, cache);
            for (const name of ['global', 'local']) {
                const { data, mask } = rasters[name];
                const quarters = Uint8Array.from(data, (x) => x * 4);
                assert.ok(
                    quarters.every((v, i) => v / 4 === data[i]),
                    'Non-quarter raster',
                );
                result[name] = { quarters: Buffer.from(quarters).toString('base64'), mask: [...mask] };
            }
        }
        return { result, rows, phase };
    }

    static milestones(events, id) {
        const own = events
            .flatMap((e) => (e.type === 'content' && Array.isArray(e.events) ? e.events : [e]))
            .filter((e) => e.id === id);
        return ['hunt-kill', 'hunt-pickup', 'world-gear', 'world-boss'].map((type) =>
            own.some((e) => e.type === type && (type !== 'world-gear' || e.intent === 'forge')),
        );
    }

    static async project(input, output, modelPath) {
        const modelBytes = readFileSync(modelPath);
        const manifest = JSON.parse(modelBytes);
        assert.ok(manifest.longTravel && manifest.itemStats && manifest.combatOptions && !manifest.quantized);
        // Validate actual model/feature contracts rather than trusting header text.
        new ContentPolicyController(manifest);
        const memory = { phase: null, lastFactors: null, duration: 1, remaining: 0, regionMemoryById: {} };
        const cache = manifest.global ? new SemanticRasterCache() : undefined;
        const goals = new StrategicGoals();
        const hash = createHash('sha256');
        const source = createReadStream(input);
        source.on('data', (chunk) => hash.update(chunk));
        const lines = createInterface({ input: source, crlfDelay: Infinity });
        const file = createWriteStream(output, { flags: 'wx' });
        const gzip = createGzip();
        gzip.pipe(file);
        const write = async (obj) => {
            if (!gzip.write(JSON.stringify(obj) + '\n')) {
                await once(gzip, 'drain');
            }
        };
        const counts = {},
            phases = {},
            totals = [0, 0, 0, 0],
            heads = Array(6).fill(0),
            rawControl = { field: 0, castle: 0, fieldEdges: 0, castleEdges: 0 };
        let header,
            footer,
            tick = 0,
            winner = null;
        try {
            for await (const line of lines) {
                if (!line.trim()) {
                    continue;
                }
                const row = JSON.parse(line);
                assert.ok(!footer, 'Rows after footer');
                if (!header) {
                    assert.equal(row.type, 'header');
                    assert.equal(row.schema, 'bearo-human-demo-v1');
                    assert.equal(row.source, 'manual-local-ui');
                    assert.equal(row.tickRate, 20);
                    assert.equal(row.ids[row.seat], row.localId);
                    assert.equal(row.seat, 0);
                    assert.ok(
                        Number.isSafeInteger(row.seed) && row.product?.sourceBase && row.product?.build && row.runId,
                    );
                    header = row;
                    await write({
                        type: 'header',
                        schema: 'bearo-manual-projection-v1',
                        demonstration: header,
                        modelSha256: digest(modelBytes),
                        actorPolicy: 'exact-common-prefix-only',
                    });
                    continue;
                }
                if (row.type === 'footer') {
                    assert.equal(row.ticks, tick);
                    assert.equal(row.lastTick, tick);
                    assert.deepEqual(row.winner, winner);
                    assert.equal(typeof row.truncated, 'boolean');
                    footer = row;
                    continue;
                }
                assert.equal(row.type, 'tick');
                assert.equal(row.matchId, header.matchId);
                for (const name of ['matchId', 'seed', 'localId', 'seat', 'ids', 'tickRate', 'source']) {
                    assert.deepEqual(row.identity[name], header[name], 'Tick identity drift: ' + name);
                }
                assert.equal(row.preTick, tick);
                assert.equal(row.tick, ++tick);
                assert.equal(row.observation.id, header.localId);
                assert.equal(row.observation.content.world.tick, row.preTick);
                assert.ok(Array.isArray(row.rawEvents));
                const actions = row.accepted[header.localId];
                assert.ok(Array.isArray(actions));
                const { result, rows, phase } = this.observe(row.observation, memory, manifest, cache);
                const projection = this.classify(actions, rows);
                const controls = ManualControlTargets.encode(actions, phase);
                if (controls.singleInput) {
                    rawControl[phase]++;
                    if (
                        controls.singleInput.buttons.some(
                            (value, index) => value && BUTTONS[index] !== 'aimBoss' && BUTTONS[index] !== 'heavyHeld',
                        )
                    ) {
                        rawControl[phase + 'Edges']++;
                    }
                }
                goals.observe(tick, phase, result.observation, rows, actions);
                goals.commit(tick, row.rawEvents, header.localId);
                const milestones = this.milestones(row.rawEvents, header.localId);
                milestones.forEach((v, i) => {
                    if (v) {
                        totals[i]++;
                    }
                });
                counts[projection.status] = (counts[projection.status] ?? 0) + 1;
                phases[phase] ??= {};
                phases[phase][projection.status] = (phases[phase][projection.status] ?? 0) + 1;
                projection.labelMask.forEach((v, i) => {
                    if (v && projection.legal[i].length > 1) {
                        heads[i]++;
                    }
                });
                await write({ type: 'tick', tick, phase, ...result, ...projection, controls, milestones });
                // Never infer a macro duration or intent from future ticks.
                memory.lastFactors = projection.status === 'exact' ? projection.factors : null;
                winner = row.winner ?? null;
            }
            assert.ok(header && footer && tick > 0, 'Incomplete demonstration');
            const summary = {
                type: 'footer',
                ticks: tick,
                winner,
                truncated: footer.truncated,
                counts,
                phases,
                heads,
                rawControl,
                milestones: totals,
                strategicGoals: { labels: goals.labels, missed: goals.missed },
                rawSha256: hash.digest('hex'),
            };
            await write(summary);
            gzip.end();
            await once(file, 'finish');
            return summary;
        } catch (error) {
            gzip.destroy();
            file.destroy();
            throw error;
        }
    }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const [, , input, output, model] = process.argv;
    if (!input || !output || !model) {
        throw new Error('Usage: node tools/manual-demo-project.mjs raw.jsonl projected.jsonl.gz model.json');
    }
    console.log(JSON.stringify(await ManualProjection.project(input, output, model), null, 2));
}
