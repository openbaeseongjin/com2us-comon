import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { ContentPolicyController as Controller } from '../src/sim/policy/content-controller.js';
import { ContentSpace } from '../src/sim/policy/content-space.js';
import { INTENT } from '../src/sim/policy/world-space.js';

const base = Controller.createModel({ seed: 78 });
const seats = [...'abcd'].map((id) => ({ id, source: 'ai' }));
const seed = 613;
const short = new Controller(base, { seed });
const long = new Controller({ ...base, longTravel: true }, { seed });
const fields = ContentSpace.selfFeatureIds;
function run(actor) {
    const memories = seats.map(() => actor.initial());
    const spans = new Set();
    const entered = new Map();
    let held = 0;
    const game = createSessionHost({
        matchId: 'travel-duration',
        seats,
        decide(tick, seat, read, state) {
            const view = read();
            const previous = memories[seat];
            const { selection, command, memory, observation } = actor.trace(tick, view, state, previous);
            assert.ok(actor.validate(memory, tick));
            memories[seat] = memory;
            if (memory.phase !== 'village' && !entered.has(seat)) {
                entered.set(seat, { phase: memory.phase, tick });
            }
            if (selection) {
                const travel = memory.phase === 'village' && selection.factors[0] === INTENT.travel;
                const expected = actor === long && travel ? [1, 32, 96] : [1, 4, 8];
                assert.equal(memory.duration, expected[selection.factors[4]]);
                assert.equal(selection.candidate.durationTicks, [1, 4, 8][selection.factors[4]]);
                if (memory.duration > 8) {
                    spans.add(memory.duration);
                    assert.equal(short.validate(memory), false);
                    assert.equal(long.validate({ ...memory, phase: 'field' }), false);
                    assert.equal(long.validate({ ...memory, remaining: memory.duration }), false);
                }
            } else if (memory.duration > 8) {
                held++;
                assert.equal(memory.remaining, previous.remaining - 1);
                assert.equal(observation.self[fields.indexOf('macroRemaining')], Math.fround(previous.remaining / 96));
                assert.equal(observation.self[fields.indexOf('macroDuration')], Math.fround(previous.duration / 96));
                if (held === 1 && !view.challenge) {
                    const changed = { ...previous, challengeActive: true };
                    assert.ok(actor.trace(tick, view, state, changed).selection);
                }
            }
            return command;
        },
    });
    try {
        while (game.tick < 160 && !game.ended) {
            game.step();
        }
    } finally {
        game.close();
    }
    console.log(JSON.stringify({ longTravel: actor === long, held, spans: [...spans], entered: [...entered] }));
    return { spans, entered, held };
}
assert.equal(run(short).held, 0);
const result = run(long);
assert.deepEqual(result.spans, new Set([32, 96]));
assert.ok(result.held > 0 && result.entered.size > 0);
