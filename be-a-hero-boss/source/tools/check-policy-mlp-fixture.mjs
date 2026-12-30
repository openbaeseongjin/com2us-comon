import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { MLPPolicy } from '../src/sim/policy/mlp.js';
import { PolicyRandom } from '../src/sim/policy/network.js';

// V3.1 exact-size synthetic fixture. Python checks the independent vectorized
// backend against genuine JS forward and complete recurrent gradients.
const output = resolve(process.argv[2] || 'artifacts/policy-mlp-fixture.json');
const model = new MLPPolicy({
    selfDim: 142,
    entityDim: 40,
    maxEntities: 24,
    factorSizes: [16, 48, 9, 7, 3, 4],
    seed: 767,
});
const random = new PolicyRandom(371);
const randomArray = (length, scale = 1) => Float32Array.from({ length }, () => (random.next() * 2 - 1) * scale);
function observation(count) {
    const self = randomArray(model.schema.selfDim);
    const entities = randomArray(model.schema.maxEntities * model.schema.entityDim);
    const mask = Uint8Array.from({ length: model.schema.maxEntities }, (_, i) => Number(i < count));
    return { self, entities, mask };
}
function choices(count) {
    const list = [];
    for (const intent of [2, 14]) {
        for (const target of [...Array.from({ length: count }, (_, i) => i), 47]) {
            for (const move of [0, 3, 7]) {
                for (const button of [0, 4]) {
                    list.push({
                        factors: [intent, target, move, button, move === 0 ? 0 : 1, button === 4 ? 2 : 0],
                        entity: target < count ? target : -1,
                        command: null,
                    });
                }
            }
        }
    }
    return list;
}
const serialize = ({ self, entities, mask }) => ({
    self: Array.from(self),
    entities: Array.from(entities),
    mask: Array.from(mask),
});
const gradient = new Float64Array(model.parameterCount);
const sequences = [];
for (const [b, counts] of [
    [0, [24, 3, 0]],
    [1, [0, 2]],
]) {
    // Consume the same 128 initial-state draws as the recurrent fixture so all
    // observations and sampling uniforms are otherwise identical.
    randomArray(128, 0.1);
    const initial = model.initialHidden();
    let hidden = initial;
    const steps = [],
        expected = [];
    for (const [t, count] of counts.entries()) {
        const obs = observation(count),
            candidates = choices(count),
            context = model.forward(obs, hidden),
            selected = model.select(
                context,
                candidates,
                Array.from({ length: 6 }, () => random.next()),
            );
        hidden = context.nextHidden;
        const logProbGradient = ((b % 2 ? -0.3 : 0.4) * (t + 1)) / 3;
        const entropyGradient = 0.08 * (t % 2 ? -1 : 1);
        const valueGradient = (b ? 0.2 : -0.5) / (t + 1);
        steps.push({
            observation: obs,
            candidates,
            factors: selected.factors,
            logProbGradient,
            entropyGradient,
            valueGradient,
        });
        expected.push({
            logProb: selected.logProb,
            entropy: selected.entropy,
            value: selected.value,
            hidden: Array.from(hidden),
        });
    }
    const result = model.gradientSequence(steps, initial);
    for (let i = 0; i < gradient.length; i++) {
        gradient[i] += result.gradient[i];
    }
    sequences.push({
        initial: Array.from(initial),
        steps: steps.map((s) => ({ ...s, observation: serialize(s.observation) })),
        expected,
        initialGradient: Array.from(result.initialHiddenGradient),
    });
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify({ model: model.export(), sequences, gradient: Array.from(gradient) }));
console.log(
    'V3.1 MLP parity fixture generated',
    model.parameterCount,
    'parameters,',
    sequences.length,
    'sequences:',
    output,
);
