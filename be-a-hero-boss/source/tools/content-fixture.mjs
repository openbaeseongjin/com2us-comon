import { readFileSync, writeFileSync } from 'node:fs';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { ContentPolicyController as Controller } from '../src/sim/policy/content-controller.js';
import { ContentPolicy } from '../src/sim/policy/content-policy.js';
import { recordStep } from './content-record.mjs';

const [output, source] = process.argv.slice(2);
const manifest = source ? JSON.parse(readFileSync(source, 'utf8')) : Controller.createModel({ seed: 78, hybrid: true });
const model = ContentPolicy.from(manifest.policy);
let controller = new Controller(manifest, { seed: 613 });
const sequences = [];
const game = createSessionHost({
    matchId: 'content-natural-bench',
    seats: ['a', 'b', 'c', 'd'].map((id) => ({ id, source: 'ai' })),
    decide(tick, seat, read, state) {
        const view = read();
        const phase = view.content.world.players[seat].place;
        if (seat === 0 && ['village', 'field'].includes(phase)) {
            let seq = sequences.find((s) => s.phase === phase);
            if (!seq) {
                seq = { phase, steps: [], inputs: [], memory: controller.initial() };
                sequences.push(seq);
            }
            if (seq.steps.length < 6) {
                let result = controller.trace(tick, view, state, seq.memory);
                // Exercise the ability pointer with a genuine sampled conditional prefix.
                if (phase === 'field' && !seq.steps.length) {
                    for (let seed = 1; !result.selection.factors[3] && seed <= 64; seed++) {
                        controller = new Controller(manifest, { seed });
                        result = controller.trace(tick, view, state, seq.memory);
                    }
                    if (!result.selection.factors[3]) {
                        throw new Error('Ability coverage missing');
                    }
                }
                const row = recordStep({ result, memory: seq.memory });
                row.logits = result.selection?.scores.map((s) => [...s.logits]);
                seq.steps.push(row);
                seq.inputs.push({
                    observation: result.observation,
                    candidates: result.rows,
                    factors: result.memory.lastFactors,
                    logProbGradient: row.actor ? 0.37 : 0,
                    entropyGradient: row.actor ? -0.021 : 0,
                    valueGradient: 0.41,
                });
                seq.memory = result.memory;
            }
        }
        return defaultDecisions(tick, seat, () => view, state);
    },
});
try {
    while (game.tick < 300 && (sequences.length < 2 || sequences.some((s) => s.steps.length < 6))) {
        game.step();
    }
} finally {
    game.close();
}
if (sequences.length !== 2 || sequences.some((s) => s.steps.length !== 6)) {
    throw new Error('Missing parity case');
}
const gradient = new Float64Array(model.parameterCount);
for (const seq of sequences) {
    const g = model.gradientSequence(seq.inputs);
    for (let i = 0; i < gradient.length; i++) {
        gradient[i] += g.gradient[i];
    }
    seq.initialGradient = [...g.initialHiddenGradient];
    delete seq.memory;
    delete seq.inputs;
}
writeFileSync(output, JSON.stringify({ manifest, sequences, gradient: [...gradient] }));
