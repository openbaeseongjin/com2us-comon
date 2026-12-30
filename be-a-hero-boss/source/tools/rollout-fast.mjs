import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { hashBytes } from '../vendor/gamekit/deterministic.js';
import { Options } from './strategy-options.mjs';
import { ArenaPolicy } from './arena-policy.mjs';
import { FastMemory } from './fast-memory.mjs';
import { StrategyController } from './strategy-controller.mjs';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';

const [base, population, output, matchId, slot, horizon = '150', after = '1'] = process.argv.slice(2);
const read = (p) => JSON.parse(readFileSync(p));
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const model = read(base),
    bank = read(population);
assert.equal(hash(model), bank.base);
assert.ok(matchId && Number.isInteger(Number(slot)) && Number(slot) >= 0 && Number(slot) < 4);
assert.ok([horizon, after].every((v) => Number.isSafeInteger(Number(v)) && Number(v) > 0));
assert.ok(!bank.field || bank.field === 'params');
const seat = Number(slot),
    id = 'abcd'[seat],
    seed = hashBytes(new TextEncoder().encode(matchId));
let actor = new StrategyController(model, { seed }),
    memory = actor.initial(),
    requested;
const game = createSessionHost({
    matchId,
    seats: [...'abcd'].map((id) => ({ id, source: 'ai' })),
    decide(t, i, get, state) {
        if (i !== seat) {
            return defaultDecisions(t, i, get, state);
        }
        const result = actor.decide(t, get(), state, memory);
        memory = result.memory;
        requested = !!result.command;
        return result.command;
    },
    onInputs(_tick, inputs) {
        if (requested) {
            assert.equal(inputs.get(id).length, 1);
        }
    },
});
const snapshot = () => game.snapshot(id).snapshot;
try {
    while (!game.ended && game.tick < 3600 && memory.plastic.count < Number(after)) {
        game.step();
    }
    if (game.summary(false).challenge?.playerId !== id || memory.plastic.count !== Number(after)) {
        throw new Error('No natural sample');
    }
    const checkpoint = game.save(),
        prior = structuredClone(memory),
        start = game.tick;
    const v = snapshot();
    const x = ArenaPolicy.features(v, Options.read(v, v.state), prior.option).x;
    const context = FastMemory.context(prior.plastic, x);
    const report = {
        context,
        matchId,
        seat,
        start,
        id: hash(bank),
        prior: prior.plastic,
        horizon: Number(horizon),
        metrics: [],
    };
    console.log(matchId, start, prior.plastic);
    for (const projection of bank.policies) {
        actor = new StrategyController(
            { ...model, plastic: { ...model.plastic, [bank.field ?? 'projection']: projection } },
            { seed },
        );
        game.load(checkpoint);
        memory = structuredClone(prior);
        let damage = 0,
            taken = 0;
        while (!game.ended && game.tick - start < Number(horizon) && game.summary(false).challenge?.playerId === id) {
            game.step();
            for (const e of snapshot().events) {
                if (e.type === 'hit' && e.shadowId === undefined) {
                    damage += e.damage;
                }
                if (e.type === 'hurt') {
                    taken += e.damage;
                }
            }
        }
        const won = game.summary(false).winner?.playerId === id;
        const died = !won && game.summary(false).challenge?.playerId !== id;
        const score = damage - 8 * taken - 400 * Number(died) + 7200 * Number(won);
        report.metrics.push({ damage, taken, won, died, ticks: game.tick - start, count: memory.plastic.count, score });
    }
    writeFileSync(output, JSON.stringify(report));
    console.log(report.metrics.map((x) => x.score));
} finally {
    game.close();
}
