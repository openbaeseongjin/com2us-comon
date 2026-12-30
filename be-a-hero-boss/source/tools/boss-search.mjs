/** Offline policy improvement only. Every alternative runs the whole world
 * from a natural snapshot, including the three independent opponents. */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { hashBytes } from '../vendor/gamekit/deterministic.js';
import { PolicyRandom } from '../src/sim/policy/network.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { StrategyController } from './strategy-controller.mjs';
import { ArenaPolicy } from './arena-policy.mjs';
import { Options } from './strategy-options.mjs';

const { values: a } = parseArgs({
    options: Object.fromEntries(
        ['model', 'output', 'match', 'seat', 'seed', 'budget', 'resume', 'width', 'span', 'samples'].map((k) => [
            k,
            { type: 'string' },
        ]),
    ),
});
const bytes = readFileSync(a.model),
    model = JSON.parse(bytes);
const seat = Number(a.seat ?? 0),
    matchId = a.match ?? 'arena-train-a',
    id = 'abcd'[seat];
const seed = Number(a.seed ?? 11),
    rng = new PolicyRandom(seed);
const width = Number(a.width ?? 9),
    span = Number(a.span ?? 20),
    budget = Number(a.budget ?? 45000);
if (
    !Number.isSafeInteger(seed) ||
    !id ||
    !Number.isInteger(seat) ||
    ![width, span, budget].every((n) => Number.isSafeInteger(n) && n > 0) ||
    span < 2 ||
    (a.samples ? !a.resume : !a.output) ||
    model.arena
) {
    throw new Error('Expected frozen strategy, seat, positive search budget and output');
}
const rand = (n) => Math.floor(rng.next() * n);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const actor = new StrategyController(model, { seed: hashBytes(new TextEncoder().encode(matchId)) });
const samples = [];
let previous;
let memory = actor.initial(),
    current = null,
    consumed = 0;
function locate(rows, code) {
    return rows.find((r) => r.factors.every((v, i) => v === code[i]));
}
const game = createSessionHost({
    matchId,
    seats: [...'abcd'].map((id) => ({ id, source: 'ai' })),
    decide(t, i, read, state) {
        if (i !== seat) {
            return defaultDecisions(t, i, read, state);
        }
        const view = read();
        if (current) {
            const space = Options.read(view, state);
            const row = locate(space.actions, current);
            if (a.samples && row) {
                const features = ArenaPolicy.features(view, space, previous);
                samples.push(ArenaPolicy.label(features, row, previous));
                previous = ArenaPolicy.memory(space, row, previous);
            }
            if (!row) {
                throw new Error('Unavailable counterfactual');
            }
            return row.command;
        }
        const r = actor.decide(t, view, state, memory);
        memory = r.memory;
        return r.command;
    },
    onInputs(t, applied) {
        if (current && !applied.get(id).length) {
            throw new Error('Action not received at ' + t);
        }
    },
});
const view = () => game.snapshot(id).snapshot;
function observe() {
    const v = view(),
        h = v.battle.hero,
        b = v.battle.boss;
    return { hp: h.hp, boss: b.hp, stamina: h.stamina, dist: Math.hypot(h.x - b.x, h.y - b.y), tick: game.tick };
}
function advance(start, steps) {
    game.load(start.checkpoint);
    const path = [];
    for (const [code, n] of steps) {
        current = code;
        let count = 0;
        while (count < n) {
            const observation = view();
            if (!locate(Options.read(observation, observation.state).actions, current)) {
                break;
            }
            game.step();
            consumed++;
            count++;
            if (game.ended || game.summary(false).challenge?.playerId !== id) {
                if (game.summary(false).winner?.playerId !== id) {
                    return null;
                }
                path.push([code, count]);
                return { steps: path, tick: game.tick, boss: 0, hp: view().battle.hero.hp, win: true, score: 1e6 };
            }
        }
        if (count) {
            path.push([code, count]);
        }
        if (count < n) {
            break;
        }
    }
    if (!path.length) {
        return null;
    }
    const result = observe();
    if (result.hp <= 0) {
        return null;
    }
    // Value is based on reached states, not a prescribed input or timing.
    result.score =
        start.boss -
        result.boss +
        15 * (result.hp - start.hp) +
        0.34 * (result.stamina - start.stamina) +
        0.32 * (start.dist - result.dist);
    return { ...result, steps: path, checkpoint: game.save() };
}
function propose(start) {
    const rows = start.rows;
    const code = () => rows[rand(rows.length)].factors;
    const actions = [];
    for (const prev of start.elite) {
        if (locate(rows, prev)) {
            actions.push([[prev, span]]);
        }
    }
    for (let i = 0; i < width; i++) {
        const c = code();
        if (rng.next() < 0.55) {
            actions.push([[c, span]]);
        } else {
            const n = 1 + rand(span - 1);
            actions.push([
                [c, n],
                [code(), span - n],
            ]);
        }
    }
    return actions;
}
function prepare(s) {
    game.load(s.checkpoint);
    s.rows = Options.read(view(), 'playing').actions;
    return s;
}
const started = performance.now();
try {
    while (!game.ended && game.tick < 2400 && game.summary(false).challenge?.playerId !== id) {
        game.step();
    }
    if (game.summary(false).challenge?.playerId !== id) {
        throw new Error('No natural admission');
    }
    if (a.samples) {
        const path = JSON.parse(readFileSync(a.resume));
        if (path.sha256 !== sha256 || path.seat !== seat || path.matchId !== matchId || path.entry.tick !== game.tick) {
            throw new Error('Mismatched source');
        }
        for (const steps of path.path) {
            for (const [code, n] of steps) {
                current = code;
                if (!Number.isSafeInteger(n) || n <= 0) {
                    throw new Error('Invalid trajectory length');
                }
                for (let i = 0; i < n; i++) {
                    if (game.ended) {
                        throw new Error('Trajectory passed terminal state');
                    }
                    game.step();
                }
            }
        }
        if (
            game.tick !== path.tick ||
            (path.win ? game.summary(false).winner?.playerId !== id : observe().boss !== path.boss)
        ) {
            throw new Error('Discovery replay mismatch at ' + game.tick);
        }
        writeFileSync(a.samples, JSON.stringify({ schema: ArenaPolicy.schema, sha256, samples }));
        console.log('Verified replay', game.tick, samples.length, path.win);
    } else {
        const entry = observe(),
            weapon = view().battle.hero.weapon;
        const initial = prepare({ ...entry, checkpoint: game.save(), elite: [], path: [], attempts: 0 });
        const stack = [initial];
        if (a.resume) {
            const saved = JSON.parse(readFileSync(a.resume));
            if (
                saved.win ||
                saved.entry.tick !== entry.tick ||
                saved.matchId !== matchId ||
                saved.seat !== seat ||
                saved.sha256 !== sha256
            ) {
                throw new Error('Mismatched training match');
            }
            for (const steps of saved.path) {
                const parent = stack.at(-1);
                const child = advance(parent, steps);
                if (!child || child.win) {
                    throw new Error('Partial search replay failed');
                }
                stack.push(prepare({ ...child, path: [...parent.path, steps], elite: [steps.at(-1)[0]], attempts: 0 }));
            }
            if (saved.tick !== game.tick || saved.boss !== stack.at(-1).boss) {
                throw new Error('Resume state mismatch');
            }
        }
        let best = stack.at(-1).boss;
        const save = (s) => {
            const data = {
                sha256,
                seed,
                seat,
                matchId,
                entry,
                weapon,
                width,
                span,
                consumed,
                path: s.path,
                boss: s.boss,
                hp: s.hp,
                tick: s.tick,
                win: s.win ?? false,
            };
            writeFileSync(a.output, JSON.stringify(data));
            console.log(
                consumed,
                s.tick,
                s.hp,
                s.boss,
                Math.round((1000 * consumed) / (performance.now() - started)),
                s.win ? 'WIN' : '',
            );
        };
        console.log({ entry, weapon });
        while (consumed < budget) {
            const s = stack.at(-1);
            const results = [];
            for (const steps of propose(s)) {
                const child = advance(s, steps);
                if (child) {
                    results.push(child);
                }
                if (child?.win) {
                    break;
                }
            }
            results.sort((x, y) => y.score - x.score);
            // Reject health regressions only in the offline search. If every
            // branch fails, undo earlier choices and explore a different prefix.
            const top = results[0];
            s.attempts++;
            if (!top || (!top.win && (top.hp < s.hp || s.attempts > 3))) {
                if (s.attempts >= 2 && stack.length > 1) {
                    const depth = Math.min(stack.length - 1, 1 + rand(3));
                    stack.splice(-depth);
                    stack.at(-1).attempts = 0;
                }
                continue;
            }
            const child = {
                ...top,
                path: [...s.path, top.steps],
                attempts: 0,
                elite: results.slice(0, 3).map((r) => r.steps.at(-1)[0]),
            };
            if (child.boss < best || child.win) {
                best = child.boss;
                save(child);
            }
            if (child.win) {
                break;
            }
            stack.push(prepare(child));
            if (stack.length > 12) {
                stack.shift();
            }
        }
    }
} finally {
    game.close();
}
