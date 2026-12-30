import { readFileSync, writeFileSync } from 'node:fs';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { PolicyRandom } from '../src/sim/policy/network.js';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';
import { ITEMS, levelOf, price, ready, UNARMED } from '../src/sim/gear.js';
import { measures, readOutcome } from './evaluate-policy-skills.mjs';
import { Options } from './strategy-options.mjs';

const [base, output, seed = 'train-1', slot = '0', limit = '180', randomSeed = '1783', resume] = process.argv.slice(2);
if (
    !base ||
    !output ||
    !Number.isInteger(Number(slot)) ||
    Number(slot) < 0 ||
    Number(slot) > 3 ||
    !Number.isSafeInteger(Number(limit)) ||
    Number(limit) < 1
) {
    throw new Error('Expected BASE OUTPUT [MATCH SEAT EXPANSIONS RNG RESUME]');
}
const rng = new PolicyRandom(Number(randomSeed)),
    random = () => rng.next();
const seat = Number(slot),
    id = 'abcd'[seat];
const actor = new ContentPolicyController(JSON.parse(readFileSync(base, 'utf8')), { seed: Number(randomSeed) });
let cached,
    option,
    memory,
    rejected,
    sent,
    ticks = 0;
const game = createSessionHost({
    matchId: seed,
    seats: [...'abcd'].map((id) => ({ id, source: 'ai' })),
    decide(t, i, read, state) {
        if (i !== seat) {
            return defaultDecisions(t, i, read, state);
        }
        const view = read();
        if (option.delegate) {
            const result = actor.decide(t, view, state, memory);
            memory = result.memory;
            sent = !!result.command;
            return result.command;
        }
        const row = Options.match(cached, option);
        if (!row) {
            throw new Error('stale option');
        }
        sent = !!row.command;
        return row.command;
    },
    onInputs(_t, applied) {
        if (sent && !applied.get(id).length) {
            rejected = true;
        }
    },
});
const player = (view) => view.content.world.players.find((p) => p.id === id);
const snapshot = () => game.snapshot(id).snapshot;
function spaceAt(view) {
    return Options.read(view, view.state);
}

// Capped bonuses score actual outcomes and newly available crafting.
// Only the offline explorer sees this objective. No input is forced.
function utility(m, v, space) {
    const p = player(v);
    const affordable = ITEMS.some((a) => a.slot === 'weapon' && ready(p, price(a, levelOf(p, a))));
    const near = Math.max(
        0,
        ...space.spatial.keys.map((_, i) => {
            const r = space.spatial.entities.subarray(i * 40, i * 40 + 40);
            return r[3] || r[5] ? 1 / (1 + Math.hypot(r[9] * 2240, r[10] * 1600) / 100) : 0;
        }),
    );
    return (
        2 * Number(m.enteredField) +
        Math.min(1, m.huntDamage / 200) +
        3 * Math.min(1, m.kills) +
        Math.min(4, m.pickups) * 0.55 +
        3 * Number(affordable || m.weaponForges > 0) +
        5 * Number(p.place === 'village' && affordable) +
        4 * Number(space.actions.some((a) => a.command?.intent === 'forge')) +
        11 * Number(m.weaponForges > 0) +
        Number(p.weapon !== UNARMED) +
        2 * Number(m.enteredCastle) +
        10 * Number(m.enteredCastle && m.weaponForges > 0) +
        Math.min(2, m.bossDamage / 500) +
        30 * Number(m.won) -
        5 * m.falls +
        (0.65 * near) / (1 + Number(affordable) * 8) -
        game.tick * 0.0009
    );
}
function proposals(space) {
    const groups = new Map();
    for (const row of space.actions) {
        const [intent, , , button] = row.factors;
        const key = intent + ':' + button;
        if (!groups.has(key)) {
            groups.set(key, []);
        }
        const r = row.entityIndex;
        const a = space.spatial.entities;
        const distance = r === undefined ? 350 : Math.hypot(a[r * 40 + 9] * 2240, a[r * 40 + 10] * 1600);
        groups.get(key).push({ row, distance });
    }
    const result = [];
    for (const group of [...groups.values(), [{ row: null, distance: 0 }]]) {
        for (const span of Options.spansFor(group[0].row)) {
            // Diversify by action family. Sample a mixture of uniform and
            // local pointers, without excluding remote or null targets.
            const locality = random() < 0.8;
            const pick = group
                .map(({ row, distance }) => ({ row, k: random() ** (locality ? 1 + distance / 60 : 1) }))
                .sort((a, b) => b.k - a.k)[0].row;
            result.push({ option: Options.make(space, pick, span), priority: random() + Math.log(span) / 6 });
        }
    }
    // Guarantee that branching also covers every concrete target of a
    // direction-independent action (including simultaneous recipes).
    for (const group of groups.values()) {
        const simple = group.every((x) => x.row.factors[2] === 0);
        if (!simple) {
            continue;
        }
        for (const { row } of group) {
            const spans = Options.spansFor(row);
            result.push({
                option: Options.make(space, row, spans.at(-1)),
                priority: random() * 0.9 + 1.65 - Math.log(group.length) * 0.25,
            });
        }
    }
    const unique = new Map();
    for (const x of result.sort((a, b) => b.priority - a.priority)) {
        unique.set(JSON.stringify(x.option), x.option);
    }
    return [...unique.values()];
}
function expand(parent, choice) {
    game.load(parent.checkpoint);
    option = choice;
    cached = parent.space;
    memory = parent.memory;
    rejected = false;
    const m = { ...parent.m },
        encounter = { ...parent.encounter };
    let v, space;
    for (let n = 0; n < option.span && !game.ended; n++) {
        game.step();
        ticks++;
        if (rejected) {
            return null;
        }
        v = snapshot();
        readOutcome(v, id, m, encounter);
        space = spaceAt(v);
        cached = space;
        if (!Options.match(space, option)) {
            break;
        }
    }
    if (!v) {
        return null;
    }
    const score = utility(m, v, space);
    return {
        m,
        score,
        encounter,
        memory,
        space,
        tick: game.tick,
        path: [...parent.path, { at: parent.tick, option }],
        checkpoint: game.save(),
        ended: game.ended,
    };
}
function root() {
    const v = snapshot(),
        space = spaceAt(v);
    return {
        space,
        checkpoint: game.save(),
        tick: 0,
        m: measures(),
        encounter: { id: null, startHp: 0 },
        score: 0,
        memory: actor.initial(),
        path: [],
    };
}
try {
    const archive = [root()];
    let best = archive[0];
    if (resume) {
        const record = JSON.parse(readFileSync(resume, 'utf8'));
        const start = record.races?.find((r) => r.seat === seat && r.seed === seed);
        if (start && (record.kind !== 'strategy' || !start.trace?.length || record.opponentSha256)) {
            throw new Error('Expected an option trace versus three incumbents');
        }
        const prefix = start ? start.trace.map((x) => ({ at: x.tick, option: x.option })) : record.path;
        if (!start && (record.seat !== seat || record.seed !== seed || record.randomSeed !== Number(randomSeed))) {
            throw new Error('Search provenance mismatch');
        }
        if (start && start.rng !== Number(randomSeed)) {
            throw new Error('Roll-in RNG mismatch');
        }
        for (const entry of prefix) {
            if (entry.at !== best.tick) {
                throw new Error('replay divergence');
            }
            best = expand(best, entry.option);
            if (!best) {
                throw new Error('Invalid archived input');
            }
            archive.push(best);
            if (best.ended) {
                break;
            }
        }
        best = archive.reduce((a, b) => (a.score > b.score ? a : b));
        const { path, tick, m, score } = best;
        writeFileSync(
            output,
            JSON.stringify({ seed, seat, randomSeed: Number(randomSeed), path, tick, m, score, ticks }),
        );
    }
    for (let i = archive.length - 1; i >= 0; i--) {
        if (archive[i].ended) {
            archive.splice(i, 1);
        }
    }
    for (let n = 0; archive.length && n < Number(limit); n++) {
        archive.sort((a, b) => b.score - a.score + 0.24 * ((a.visits ?? 0) - (b.visits ?? 0)));
        const index = Math.floor(random() ** 3 * Math.min(6, archive.length));
        const parent = archive[index];
        parent.choices ??= proposals(parent.space);
        parent.visits = (parent.visits ?? 0) + 1;
        const child = expand(parent, parent.choices.shift());
        if (!parent.choices.length) {
            archive.splice(index, 1);
        }
        if (!child) {
            continue;
        }
        if (process.env.OPTION_LOG) {
            console.log(
                'sample',
                n,
                parent.tick,
                child.tick,
                child.score.toFixed(2),
                JSON.stringify(child.path.at(-1).option),
            );
        }
        if (
            !child.ended &&
            !archive.some(
                (x) =>
                    Math.abs(x.score - child.score) < 0.035 &&
                    x.space.phase === child.space.phase &&
                    x.score >= child.score,
            )
        ) {
            archive.push(child);
        }
        if (child.score > best.score) {
            best = child;
            const { path, tick, m, score } = best;
            console.log(
                n,
                ticks,
                tick,
                score.toFixed(2),
                child.space.phase,
                JSON.stringify(child.path.at(-1).option),
                m.kills,
                m.pickups,
                m.weaponForges,
                m.enteredCastle,
                m.bossDamage,
            );
            writeFileSync(
                output,
                JSON.stringify({ seed, seat, randomSeed: Number(randomSeed), path, tick, m, score, ticks }),
            );
        }
        if (best.m.enteredCastle && best.m.weaponForges && best.m.kills && best.m.bossDamage > 0) {
            break;
        }
        if (!archive.length) {
            break;
        }
        archive.sort((a, b) => b.score - a.score);
        archive.length = Math.min(archive.length, 24);
    }
} finally {
    game.close();
}
