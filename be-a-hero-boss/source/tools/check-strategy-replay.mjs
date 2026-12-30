import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';
import { createSessionHost } from '../src/session/inputs.js';
import { StrategyController } from './strategy-controller.mjs';

const [file, batch] = process.argv.slice(2);
const model = JSON.parse(readFileSync(file));
const data = JSON.parse(readFileSync(batch));
for (const example of data.examples) {
    assert.deepEqual(StrategyController.predict(model, example), [example.index, example.span]);
}
console.log('Matched search and rehearsal choices', data.examples.length);
const host = (seed) =>
    createSessionHost({
        matchId: 'learned-strategy-replay',
        seats: [...'abcd'].map((id) => ({ id, source: 'ai' })),
        policyController: new StrategyController(model, { seed }),
    });
const game = host(190),
    replay = host(190),
    mismatch = host(191);
const codec = createValueCodec();
try {
    for (let tick = 1; tick <= 132; tick++) {
        game.step();
        const checkpoint = game.save(),
            bytes = codec.encode(checkpoint);
        if (tick === 31 || tick === 83) {
            assert.ok(checkpoint.streams.some((s) => s.policyMemory.remaining > 0));
            assert.equal(mismatch.validate(checkpoint), false);
            const invalid = codec.decode(bytes);
            invalid.streams[0].policyMemory.remaining = 999;
            assert.equal(replay.validate(invalid), false);
            replay.load(codec.decode(bytes));
        } else if (tick > 31) {
            replay.step();
            assert.deepEqual(codec.encode(replay.save()), bytes);
        }
    }
    console.log('Same authority state after village and field restores through tick 132');
} finally {
    for (const g of [game, replay, mismatch]) {
        g.close();
    }
}
