import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicyController } from '../src/sim/policy/content-controller.js';
import { ContentPolicy } from '../src/sim/policy/content-policy.js';

const manifest = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const actor = new ContentPolicyController(manifest);
const reference = ContentPolicy.from(manifest.policy);
const expanded = reference.remapFeatures(
    {
        selfFeatureIds: [...reference.schema.selfFeatureIds, 'test-extra-stat'],
        descriptorFeatureIds: [...reference.schema.descriptorFeatureIds, 'test-extra-effect'],
    },
    { allowNew: true },
);
let maxError = 0,
    scores = 0;
const memories = new Map();
const counts = { field: 0, village: 0 };
const game = createSessionHost({
    matchId: 'content-natural-bench',
    seats: ['a', 'b', 'c', 'd'].map((id) => ({ id, source: 'ai' })),
    decide(tick, seat, read, state) {
        const view = read(),
            phase = view.content.world.players[seat].place;
        if (Object.hasOwn(counts, phase) && counts[phase] < 16) {
            const memory = memories.get(seat) ?? actor.initial();
            const result = actor.trace(tick, view, state, memory);
            memories.set(seat, result.memory);
            const obs = result.observation;
            const width = reference.schema.descriptorFeatureIds.length;
            const tokens = new Float32Array(obs.mask.length * (width + 1));
            for (let i = 0; i < obs.mask.length; i++) {
                tokens.set(obs.tokens.subarray(i * width, (i + 1) * width), i * (width + 1));
                tokens[(i + 1) * (width + 1) - 1] = 0.75;
            }
            const ctx = expanded.forward({ ...obs, self: Float32Array.of(...obs.self, 0.5), tokens }, memory.hidden);
            assert.deepEqual(ctx.nextHidden, result.ctx.nextHidden);
            assert.equal(ctx.value, result.ctx.value);
            if (result.selection) {
                const actual = expanded.evaluate(ctx, result.rows, result.selection.factors);
                for (const [i, head] of actual.scores.entries()) {
                    const expected = result.selection.scores[i];
                    assert.deepEqual(head.keys, expected.keys);
                    for (const [j, score] of head.logits.entries()) {
                        maxError = Math.max(maxError, Math.abs(score - expected.logits[j]));
                        scores++;
                    }
                }
            }
            counts[phase]++;
        }
        return defaultDecisions(tick, seat, () => view, state);
    },
});
try {
    while (game.tick < 200 && counts.field < 16) {
        game.step();
    }
} finally {
    game.close();
}
assert.deepEqual(counts, { field: 16, village: 16 });
assert.ok(scores > 0);
assert.equal(maxError, 0);
console.log({ counts, scores, maxError });
