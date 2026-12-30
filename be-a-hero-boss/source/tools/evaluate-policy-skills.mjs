import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createValueCodec, hashBytes } from '../vendor/gamekit/deterministic.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ITEMS, UNARMED, isEquipped, levelOf, price, ready } from '../src/sim/gear.js';
import { POWERS } from '../src/sim/offerings.js';
import { shadowBlock } from '../src/sim/shadows.js';
import { WorldPolicyController } from '../src/sim/policy/world-controller.js';
import { WorldPolicySpace } from '../src/sim/policy/world-space.js';

const codec = createValueCodec({ omitUndefined: true });
const idList = ['skill-a', 'skill-b', 'skill-c', 'skill-d'];
const weapons = ITEMS.filter((i) => i.slot === 'weapon');
const skillLimits = Object.freeze({
    travel: 180,
    hunt: 600,
    craft: 400,
    offering: 500,
    'castle-entry': 600,
    defense: 100,
    shadow: 900,
    'boss-fight': 2000,
});
const diagnosticLimits = Object.freeze({ ...skillLimits, encounter: 100, loot: 100 });
const countOf = (bag) => Object.values(bag).reduce((sum, n) => sum + n, 0);
const hash = (checkpoint) => hashBytes(codec.encode(checkpoint)).toString(16);

function naturalOpportunities(summary, p, skills) {
    const { world, tick, challenge, arena, players } = summary;
    const walk = players.find((row) => row.id === p.id);
    const opportunities = [];
    if (tick === 0 && p.place === 'village') {
        opportunities.push('travel');
    }
    if (p.place === 'field' && p.battle?.hero?.hp > 0 && countOf(p.bag) === 0) {
        opportunities.push('hunt');
    }
    const hero = p.battle?.hero;
    if (p.place === 'field' && hero?.hp > 0) {
        const distance = (target) => Math.hypot(target.x - hero.x, target.y - hero.y);
        // Exclude an incumbent strike in flight and already collectible drops.
        if (
            skills.includes('encounter') &&
            !hero.attack &&
            !hero.charging &&
            !p.battle.queued &&
            world.hunt.monsters.some((m) => m.hp > 0 && distance(m) <= 85)
        ) {
            opportunities.push('encounter');
        }
        if (
            skills.includes('loot') &&
            world.hunt.drops.some((d) => d.owner === p.id && d.z === 0 && distance(d) > 60 && distance(d) <= 150)
        ) {
            opportunities.push('loot');
        }
    }
    if (
        p.place === 'village' &&
        walk?.nearby === 'smith' &&
        !walk.walk &&
        weapons.some((i) => ready(p, price(i, levelOf(p, i))))
    ) {
        opportunities.push('craft');
    }
    // A naturally acquired spare weapon only. This tests whether the controller
    // CAN complete the ritual; it does not claim that offering is always good.
    if (
        p.place === 'village' &&
        weapons.some((i) => levelOf(p, i) >= 0 && !isEquipped(p, i) && !world.offerings[POWERS[i.id].slot])
    ) {
        opportunities.push('offering');
    }
    if (p.place === 'village' && p.weapon !== UNARMED && !challenge) {
        opportunities.push('castle-entry');
    }
    if (challenge && arena && challenge.playerId !== p.id && !shadowBlock(world, p)) {
        opportunities.push('shadow');
    }
    if (p.place === 'castle' && challenge?.playerId === p.id && arena) {
        if (arena.hero.hp > 0 && arena.boss.hp === arena.boss.maxHp) {
            opportunities.push('boss-fight');
        }
        if (
            arena.boss.state === 'windup' &&
            arena.boss.timerMs > 0 &&
            arena.boss.timerMs <= 250 &&
            Math.hypot(arena.hero.x - arena.boss.x, arena.hero.y - arena.boss.y) <= 250
        ) {
            opportunities.push('defense');
        }
    }
    return opportunities;
}

function roster(order) {
    return idList.map((_, i) => ({ id: idList[(i + order) % idList.length], source: 'ai' }));
}

/** Read actual authority states only; never call host arrange, edit save, or inject loot. */
export function collectNaturalCheckpoints({ seeds, skills, captureTicks = 7200, perSeat = 1 }) {
    const captures = [];
    const races = [];
    for (const [order, seed] of seeds.entries()) {
        const seats = roster(order);
        const matchId = 'policy-skills:' + seed;
        const game = createSessionHost({ matchId, seats });
        const counts = new Map();
        function capture() {
            const summary = game.summary();
            const selected = [];
            for (const p of summary.world.players) {
                for (const skill of naturalOpportunities(summary, p, skills)) {
                    const key = p.id + ':' + skill;
                    if (skills.includes(skill) && (counts.get(key) ?? 0) < perSeat) {
                        counts.set(key, (counts.get(key) ?? 0) + 1);
                        selected.push({ skill, id: p.id, seat: seats.findIndex((s) => s.id === p.id) });
                    }
                }
            }
            if (!selected.length) {
                return;
            }
            const checkpoint = game.save();
            const digest = hash(checkpoint);
            for (const row of selected) {
                captures.push({ ...row, seed, matchId, seats, checkpoint, digest, tick: summary.tick });
            }
        }
        try {
            capture();
            while (!game.ended && game.tick < captureTicks) {
                game.step();
                capture();
            }
            races.push({ seed, roster: seats.map((s) => s.id), ticks: game.tick, winner: game.summary(false).winner });
        } finally {
            game.close();
        }
    }
    return { captures, races };
}

function measures() {
    return {
        enteredField: false,
        kills: 0,
        pickups: 0,
        huntHits: 0,
        huntDamage: 0,
        forges: 0,
        weaponForges: 0,
        offerings: 0,
        enteredCastle: false,
        enteredShadow: false,
        shadowDamage: 0,
        bossDamage: 0,
        parries: 0,
        evades: 0,
        airClears: 0,
        guarded: 0,
        damageTaken: 0,
        falls: 0,
        won: false,
    };
}

function readOutcome(v, id, metric, encounter) {
    const p = v.content.world.players.find((a) => a.id === id);
    for (const e of v.events) {
        if (e.id === id) {
            if (e.type === 'world-enter') {
                metric.enteredField = true;
            } else if (e.type === 'hunt-kill') {
                metric.kills++;
            } else if (e.type === 'hunt-hit') {
                metric.huntHits++;
                metric.huntDamage += e.damage ?? 0;
            } else if (e.type === 'hunt-pickup') {
                metric.pickups++;
            } else if (e.type === 'world-gear' && e.intent === 'forge') {
                metric.forges++;
                metric.weaponForges += Number(weapons.some((i) => i.id === e.item));
            } else if (e.type === 'world-offer') {
                metric.offerings++;
            } else if (e.type === 'world-boss') {
                metric.enteredCastle = true;
            } else if (e.type === 'world-fall') {
                metric.falls++;
            } else if (e.type === 'hunt-hurt') {
                metric.damageTaken += e.damage ?? 0;
            } else if (e.type === 'hunt-parry') {
                metric.parries++;
            }
        }
        // Arena battle event IDs are numeric and published only for this actor.
        if (Number.isInteger(e.id)) {
            if (e.type === 'parrySuccess') {
                metric.parries++;
            } else if (e.type === 'evade') {
                metric.evades++;
            } else if (e.type === 'airClear') {
                metric.airClears++;
            } else if (e.type === 'hurt') {
                metric.damageTaken += e.damage ?? 0;
                metric.guarded += Number(!!e.guarded);
            }
        }
    }
    if (p.place === 'shadow') {
        metric.enteredShadow = true;
        const s = v.arena?.shadows.find((a) => a.id === id);
        metric.shadowDamage = Math.max(metric.shadowDamage, s?.damageDealt ?? 0);
    }
    if (metric.enteredShadow && p.shadowResult) {
        metric.shadowDamage = Math.max(metric.shadowDamage, p.shadowResult.damage ?? 0);
    }
    if (p.place === 'castle' && v.challenge?.playerId === id && v.battle?.boss) {
        metric.enteredCastle = true;
        if (encounter.id !== v.challenge.id) {
            encounter.id = v.challenge.id;
            encounter.startHp = v.battle.boss.hp;
        }
        metric.bossDamage = Math.max(metric.bossDamage, encounter.startHp - v.battle.boss.hp);
    }
    metric.won = v.winner?.playerId === id;
    if (metric.won && v.battle?.boss?.hp === 0) {
        metric.bossDamage = Math.max(metric.bossDamage, encounter.startHp ?? 0);
    }
}

function ownHealth(v, p) {
    if (p.place === 'castle') {
        return v.battle?.hero?.hp ?? p.hp;
    }
    if (p.place === 'shadow') {
        return v.arena?.shadows.find((a) => a.id === p.id)?.hp ?? p.hp;
    }
    if (p.place === 'field') {
        return p.battle?.hero?.hp ?? p.hp;
    }
    return p.hp;
}

function passed(skill, m) {
    switch (skill) {
        case 'travel':
            return m.enteredField;
        case 'hunt':
            return m.kills > 0 && m.pickups > 0;
        case 'encounter':
            return m.huntHits > 0;
        case 'loot':
            return m.pickups > 0;
        case 'craft':
            return m.weaponForges > 0;
        case 'offering':
            return m.offerings > 0;
        case 'castle-entry':
            return m.enteredCastle;
        case 'defense':
            return m.parries + m.evades + m.airClears + m.guarded > 0;
        case 'shadow':
            return m.enteredShadow && m.shadowDamage > 0;
        case 'boss-fight':
            return m.won;
        default:
            throw new Error('Unknown skill ' + skill);
    }
}

function controllerAction(controller, tick, view, state, memory) {
    const observation = WorldPolicySpace.observe(view, state, memory);
    const legal = WorldPolicySpace.choices(view, state, observation);
    const next =
        controller instanceof WorldPolicyController
            ? controller.decide(tick, view, state, memory)
            : controller.decideObservation?.(tick, structuredClone(observation), structuredClone(legal), memory);
    if (!next || !legal.some((row) => isDeepStrictEqual(row.command, next.command))) {
        throw new Error('Controller returned a command outside the V3.1 candidate set');
    }
    if (controller.validate && !controller.validate(next.memory, tick)) {
        throw new Error('Controller returned invalid recurrent or temporal memory');
    }
    return next;
}

/** Fresh controller memory models a controller takeover, not resumed hidden weights/state. */
export function evaluateNaturalCheckpoint(entry, { name, createController = null, runTicks = Infinity }) {
    const controller = createController?.(entry);
    let memory = controller?.initial();
    const metric = measures();
    const encounter = { id: null, startHp: 0 };
    const game = createSessionHost({
        matchId: entry.matchId,
        seats: entry.seats,
        decide(tick, seat, read, state) {
            const view = read();
            if (controller && view.id === entry.id) {
                const next = controllerAction(controller, tick, view, state, memory);
                memory = next.memory;
                return next.command;
            }
            return defaultDecisions(tick, seat, () => view, state);
        },
    });
    try {
        // Untouched original session snapshot from the natural race.
        if (hash(entry.checkpoint) !== entry.digest) {
            throw new Error('Natural checkpoint changed');
        }
        game.load(entry.checkpoint);
        if (hash(game.save()) !== entry.digest) {
            throw new Error('Natural checkpoint restore mismatch');
        }
        const initial = game.snapshot(entry.id).snapshot;
        const p0 = initial.content.world.players.find((p) => p.id === entry.id);
        if (p0.place === 'castle' && initial.challenge?.playerId === entry.id) {
            encounter.id = initial.challenge.id;
            encounter.startHp = initial.battle.boss.hp;
        }
        const limit = Math.min(diagnosticLimits[entry.skill], runTicks);
        let successAt = null;
        for (let elapsed = 0; elapsed < limit && !game.ended; elapsed++) {
            game.step();
            const v = game.snapshot(entry.id).snapshot;
            readOutcome(v, entry.id, metric, encounter);
            // For defense, keep measuring incoming damage across the full
            // short window; a successful parry is not a free survival label.
            if (passed(entry.skill, metric) && successAt === null) {
                successAt = elapsed + 1;
                if (entry.skill !== 'defense') {
                    break;
                }
            }
        }
        const end = game.snapshot(entry.id).snapshot;
        const p = end.content.world.players.find((a) => a.id === entry.id);
        return {
            model: name,
            seed: entry.seed,
            seat: entry.seat,
            id: entry.id,
            skill: entry.skill,
            checkpointTick: entry.tick,
            checkpointDigest: entry.digest,
            horizonTicks: limit,
            elapsedTicks: game.tick - entry.tick,
            success: passed(entry.skill, metric),
            successAt,
            startPlace: p0.place,
            endPlace: p.place,
            initialHp: ownHealth(initial, p0),
            finalHp: ownHealth(end, p),
            initialWeapon: p0.weapon,
            finalWeapon: p.weapon,
            survivor: metric.falls === 0 && end.state !== 'dead',
            ...metric,
        };
    } finally {
        game.close();
    }
}

function summarize(results, skills) {
    const names = [...new Set(results.map((row) => row.model))];
    return names.flatMap((model) =>
        skills.map((skill) => {
            const rows = results.filter((row) => row.model === model && row.skill === skill);
            const successful = rows.filter((row) => row.success);
            return {
                model,
                skill,
                n: rows.length,
                success: successful.length,
                meanSuccessTicks: successful.length
                    ? successful.reduce((sum, row) => sum + row.successAt, 0) / successful.length
                    : null,
                meanDamageTaken: rows.length ? rows.reduce((sum, row) => sum + row.damageTaken, 0) / rows.length : null,
                meanBossDamage: rows.length ? rows.reduce((sum, row) => sum + row.bossDamage, 0) / rows.length : null,
                meanShadowDamage: rows.length
                    ? rows.reduce((sum, row) => sum + row.shadowDamage, 0) / rows.length
                    : null,
                falls: rows.reduce((sum, row) => sum + row.falls, 0),
            };
        }),
    );
}

// Interleave skills (then seed/seat order within each) so a bounded smoke does
// not silently evaluate only the first chronological phase.
export function selectCases(captures, skills, maxCases = Infinity) {
    const seeds = [...new Set(captures.map((row) => row.seed))];
    const buckets = skills.map((skill) => {
        const bySeed = seeds.map((seed, index) =>
            captures
                .filter((row) => row.skill === skill && row.seed === seed)
                .sort(
                    (a, b) =>
                        ((a.seat - index + idList.length) % idList.length) -
                            ((b.seat - index + idList.length) % idList.length) || a.tick - b.tick,
                ),
        );
        const interleaved = [];
        for (let i = 0; bySeed.some((bucket) => i < bucket.length); i++) {
            for (const bucket of bySeed) {
                if (bucket[i]) {
                    interleaved.push(bucket[i]);
                }
            }
        }
        return interleaved;
    });
    const selected = [];
    for (let i = 0; selected.length < maxCases && buckets.some((bucket) => i < bucket.length); i++) {
        for (const bucket of buckets) {
            if (bucket[i] && selected.length < maxCases) {
                selected.push(bucket[i]);
            }
        }
    }
    return selected;
}

async function main() {
    const { values } = parseArgs({
        options: {
            smoke: { type: 'boolean' },
            seeds: { type: 'string' },
            skills: { type: 'string' },
            'capture-ticks': { type: 'string' },
            'run-ticks': { type: 'string' },
            'per-seat': { type: 'string' },
            'max-cases': { type: 'string' },
            model: { type: 'string' },
            adapter: { type: 'string' },
            greedy: { type: 'boolean' },
            output: { type: 'string' },
        },
    });
    const smoke = values.smoke ?? false;
    const seeds = (values.seeds ?? (smoke ? 'smoke' : 'eval-a,eval-b,eval-c')).split(',').filter(Boolean);
    const skills = (values.skills ?? (smoke ? 'travel,hunt' : Object.keys(skillLimits).join(','))).split(',');
    const captureTicks = Number(values['capture-ticks'] ?? (smoke ? 125 : 7200));
    const runTicks = Number(values['run-ticks'] ?? (smoke ? 10 : 2000));
    const perSeat = Number(values['per-seat'] ?? 1);
    const maxCases = Number(values['max-cases'] ?? (smoke ? 4 : Infinity));
    if (
        !seeds.length ||
        !skills.length ||
        skills.some((s) => !Object.hasOwn(diagnosticLimits, s)) ||
        ![captureTicks, runTicks, perSeat].every((n) => Number.isSafeInteger(n) && n > 0) ||
        !(maxCases > 0)
    ) {
        throw new Error('Invalid evaluation bounds/skills');
    }
    const input = collectNaturalCheckpoints({ seeds, skills, captureTicks, perSeat });
    const captures = selectCases(input.captures, skills, maxCases);
    const modelConfigs = [{ name: 'incumbent-rules', createController: null }];
    if (values.adapter || values.model) {
        const model = values.model ? JSON.parse(await readFile(values.model, 'utf8')) : null;
        if (values.adapter) {
            const module = await import(pathToFileURL(resolve(values.adapter)).href);
            if (typeof module.createPolicyController !== 'function') {
                throw new Error('Adapter must export createPolicyController');
            }
            modelConfigs.push({
                name: 'model-adapter',
                createController: (entry) =>
                    module.createPolicyController(model, {
                        seed: hashBytes(new TextEncoder().encode(entry.seed)),
                        greedy: !!values.greedy,
                    }),
            });
        } else {
            modelConfigs.push({
                name: 'recurrent-v3.1',
                createController: (entry) =>
                    new WorldPolicyController(model, {
                        seed: hashBytes(new TextEncoder().encode(entry.seed)),
                        greedy: !!values.greedy,
                    }),
            });
        }
    }
    const results = [];
    for (const config of modelConfigs) {
        for (const entry of captures) {
            results.push(evaluateNaturalCheckpoint(entry, { ...config, runTicks }));
        }
    }
    const summary = summarize(results, skills);
    const coverage = skills.map((skill) => ({
        skill,
        collected: input.captures.filter((row) => row.skill === skill).length,
        evaluated: captures.filter((row) => row.skill === skill).length,
    }));
    const artifact = {
        schema: WorldPolicySpace.version,
        mode: smoke ? 'smoke' : 'evaluation',
        seeds,
        captureTicks,
        runTicks,
        perSeat,
        races: input.races,
        coverage,
        summary,
        results,
    };
    if (values.output) {
        await writeFile(values.output, JSON.stringify(artifact, null, 2) + '\n');
    }
    console.log(JSON.stringify(artifact, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    await main();
}

export { hash, measures, ownHealth, passed, readOutcome, diagnosticLimits };
