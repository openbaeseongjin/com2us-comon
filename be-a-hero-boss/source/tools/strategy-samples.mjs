import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';
import { Options } from './strategy-options.mjs';
import { StrategyFeatures } from './strategy-controller.mjs';
import { collectNaturalCheckpoints, measures, readOutcome } from './evaluate-policy-skills.mjs';

const [path, output, ...files] = process.argv.slice(2);
const bytes = readFileSync(path);
const base = JSON.parse(bytes);
const examples = [];
function record(actor, tick, view, state, memory, space, option, previous) {
    const trace = actor.trace(tick, view, state, memory);
    const features = StrategyFeatures.encode(space, trace, previous);
    const index = option.delegate ? space.actions.length : space.actions.indexOf(Options.match(space, option));
    const span = Options.spans.indexOf(option.span);
    assert.ok(index >= 0 && span >= 0 && span < features.valid[index]);
    examples.push({ ...features, index, span });
}
function replay(episode) {
    const { seed, seat, path, randomSeed } = episode;
    const id = 'abcd'[seat];
    const actor = new ContentPolicyController(base, { seed: randomSeed });
    let memory = actor.initial(),
        remaining = 0,
        option,
        cursor = 0;
    const game = createSessionHost({
        matchId: seed,
        seats: [...'abcd'].map((id) => ({ id, source: 'ai' })),
        decide(t, i, read, state) {
            if (i !== seat) {
                return defaultDecisions(t, i, read, state);
            }
            const v = read(),
                space = Options.read(v, state);
            if (!remaining || !Options.match(space, option)) {
                const entry = path[cursor++];
                assert.equal(t, entry.at, 'Search boundary drift');
                record(actor, t, v, state, memory, space, entry.option, option);
                option = entry.option;
                remaining = option.span;
            }
            remaining--;
            if (!option.delegate) {
                return Options.match(space, option).command;
            }
            const r = actor.decide(t, v, state, memory);
            memory = r.memory;
            return r.command;
        },
    });
    try {
        const m = measures(),
            encounter = { id: null, startHp: 0 };
        for (let i = 0; i < episode.tick; i++) {
            game.step();
            readOutcome(game.snapshot(id).snapshot, id, m, encounter);
        }
        assert.deepEqual(m, episode.m);
        assert.equal(cursor, path.length);
    } finally {
        game.close();
    }
}

// Rehearse only options that produced a hit with the frozen policy on
// training checkpoints. No incumbent action is used as a target.
function rehearse() {
    const { captures } = collectNaturalCheckpoints({
        seeds: ['rehearsal-training'],
        skills: ['encounter'],
        captureTicks: 160,
    });
    for (const capture of captures) {
        const { matchId, id, seat, seats, checkpoint } = capture;
        for (let seed = 100; seed < 116; seed++) {
            const actor = new ContentPolicyController(base, { seed });
            let memory = actor.initial(),
                first;
            const game = createSessionHost({
                matchId,
                seats,
                decide(t, i, read, state) {
                    if (i !== seat) {
                        return defaultDecisions(t, i, read, state);
                    }
                    const v = read();
                    first ??= [actor, t, v, state, memory, Options.read(v, state)];
                    const result = actor.decide(t, v, state, memory);
                    memory = result.memory;
                    return result.command;
                },
            });
            const m = measures();
            try {
                game.load(checkpoint);
                for (let t = 0; t < 24; t++) {
                    game.step();
                    readOutcome(game.snapshot(id).snapshot, id, m, {});
                    if (m.huntHits) {
                        break;
                    }
                }
                if (m.huntHits) {
                    record(...first, Options.make(first[5], null, 24));
                }
            } finally {
                game.close();
            }
            if (m.huntHits) {
                break;
            }
        }
    }
}
for (const file of files) {
    replay(JSON.parse(readFileSync(file)));
}
const strategic = examples.length;
rehearse();
console.log({ strategic, rehearsal: examples.length - strategic });
writeFileSync(
    output,
    JSON.stringify({
        version: StrategyFeatures.version,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        spans: Options.spans,
        examples,
    }),
);
