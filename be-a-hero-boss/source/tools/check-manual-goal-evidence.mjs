// Logic-only fixtures: never used as demonstration training data.
import assert from 'node:assert/strict';
import { GoalEvidence } from './manual-goal-evidence.mjs';
import { INTENT } from '../src/sim/policy/world-space.js';

const row = (tick, attack, input, monsters = []) => ({
    tick,
    observation: { content: { world: { players: [{ id: 'me', place: 'field', battle: { hero: { attack } } }] } } },
    humanActions: input ? [{ type: 'input', value: input }] : [],
    rawEvents: [{ events: monsters.map((monster) => ({ id: 'me', type: 'hunt-hit', monster, damage: 1 })) }],
});
const attack = (timeMs, heavy = false) => ({ timeMs, heavy });
const extract = (...rows) => {
    const job = new GoalEvidence([{ localId: 'me' }, ...rows, {}], null, null, null);
    job.attacks();
    return job.suggestions;
};
const label = (tick, outcomeTick, target = 'wolf') => ({
    tick,
    intent: INTENT.combat,
    target: `monster:${target}`,
    event: 'successful-attack-onset',
    outcomeTick,
});
assert.deepEqual(
    extract(
        row(1, null, { attackPressed: true }),
        row(2, attack(50), null, ['wolf']),
        row(3, attack(100)),
        row(4, null),
    ),
    [label(1, 2)],
);
assert.deepEqual(
    extract(row(1, null, null), row(2, attack(50), null, ['wolf']), row(3, attack(100)), row(4, null)),
    [],
);
assert.deepEqual(
    extract(
        row(1, null, { attackPressed: true }),
        row(2, attack(50), null, ['wolf', 'rock']),
        row(3, attack(100)),
        row(4, null),
    ),
    [],
);
assert.deepEqual(
    extract(
        row(1, attack(200), { heavyPressed: true }, ['wolf']),
        row(2, attack(10, true)),
        row(3, null),
        row(4, null),
    ),
    [],
);
assert.deepEqual(
    extract(
        row(1, null, { attackPressed: true }),
        row(2, attack(50, true), null, ['wolf']),
        row(3, attack(100, true)),
        row(4, null),
    ),
    [],
);
console.log('manual goal evidence: 5 logic fixtures passed');

// Castle goal labels require local challenge identity, actual damage increase,
// raw hit and a direct onset edge. Admissions on their own are not successes.
const castleRow = (tick, attack, input, damage = 0, hit = false, owner = 'me') => ({
    tick,
    preTick: tick - 1,
    observation: {
        challenge: { id: 1, playerId: owner },
        arena: { hero: { attack }, damageDealt: damage },
        content: { world: { players: [{ id: 'me', place: 'castle' }] } },
    },
    humanActions: input ? [{ type: 'input', value: input }] : [],
    rawEvents: hit ? [{ type: 'battle', events: [{ type: 'hit', damage: 8 }] }] : [],
});
const extractCastle = (...rows) => {
    const job = new GoalEvidence([{ localId: 'me' }, ...rows, {}], null, null, null);
    job.castleAttacks();
    return job.suggestions;
};
assert.deepEqual(
    extractCastle(
        castleRow(1, null, { heavyPressed: true }),
        castleRow(2, attack(50, true), null, 0, true),
        castleRow(3, attack(100, true), null, 8),
        castleRow(4, null, null, 8),
    ),
    [{ tick: 1, intent: INTENT.combat, target: 'boss:1', event: 'successful-boss-attack-onset', outcomeTick: 2 }],
);
assert.deepEqual(
    extractCastle(
        castleRow(1, null, { heavyPressed: true }),
        castleRow(2, attack(50, true), null, 0, true),
        castleRow(3, attack(100, true), null, 0),
        castleRow(4, null, null, 0),
    ),
    [],
);
assert.deepEqual(
    extractCastle(
        castleRow(1, null, null),
        castleRow(2, attack(50, true), null, 0, true),
        castleRow(3, attack(100, true), null, 8),
        castleRow(4, null, null, 8),
    ),
    [],
);
assert.deepEqual(
    extractCastle(
        castleRow(1, null, { heavyPressed: true }, 0, false, 'rival'),
        castleRow(2, attack(50, true), null, 0, true, 'rival'),
        castleRow(3, attack(100, true), null, 8, false, 'rival'),
        castleRow(4, null, null, 8, false, 'rival'),
    ),
    [],
);
console.log('castle goal evidence: direct edge, damage, buffered, rival tests passed');
