import assert from 'node:assert/strict';
import { ManualProjection, StrategicGoals, ManualControlTargets } from './manual-demo-project.mjs';
import { ContentSpace } from '../src/sim/policy/content-space.js';

const row = (intent, targetKey, direction, durationTicks, command, abilityKey = null) => ({
    intent,
    targetKey,
    direction,
    durationTicks,
    command,
    abilityKey,
    variant: 0,
});
const move = { type: 'move', x: 0, y: 1, blockTravel: true };
const travel = [
    row(1, 'village:forest', 0, 1, move),
    row(1, 'village:forest', 0, 4, move),
    row(1, 'village:ruins', 0, 1, { ...move, y: -1 }),
];
let result = ManualProjection.classify([{ ...move, lockBoss: false }], travel);
assert.equal(result.status, 'equivalent');
assert.deepEqual(result.labelMask, [true, true, true, true, false, false]);
assert.equal(result.equivalents.length, 2);
result = ManualProjection.classify([{ ...move, blockTravel: false }], travel);
assert.equal(result.status, 'unsupported');
assert.ok(result.labelMask.every((x) => !x));
result = ManualProjection.classify([{ ...move, x: 0.1 }], travel);
assert.equal(result.status, 'lossy');
assert.ok(result.labelMask.every((x) => !x));
assert.equal(ManualProjection.classify([], travel).status, 'no-command');
assert.equal(ManualProjection.classify([move, move], travel).status, 'multi-command');
const input = { type: 'input', value: { moveX: 0, moveY: 0, attackPressed: true, heading: 0.25 } };
const combat = [row(14, 'monster:spawn-1', 0, 1, input, 'ability:light')];
assert.equal(
    ManualProjection.classify([{ type: 'input', value: { attackPressed: true, heading: 0.25, dodge: false } }], combat)
        .status,
    'exact',
);
assert.equal(
    ManualProjection.classify([{ type: 'input', value: { attackPressed: true, heading: 0.26 } }], combat).status,
    'lossy',
);
assert.deepEqual(
    ManualProjection.milestones(
        [
            {
                type: 'content',
                events: [
                    { type: 'hunt-kill', id: 'other' },
                    { type: 'hunt-pickup', id: 'self' },
                ],
            },
        ],
        'self',
    ),
    [false, true, false, false],
);
const raw = ManualControlTargets.encode([input], 'field');
assert.deepEqual(raw.exactPackets, [input]);
assert.deepEqual(raw.singleInput.move, [0, 0]);
assert.equal(raw.singleInput.heading, 0.25);
assert.equal(raw.singleInput.headingPresent, true);
assert.equal(raw.singleInput.buttons[0], true);
assert.equal(ManualControlTargets.encode([], 'field').singleInput, null);
assert.equal(ManualControlTargets.encode([input, input], 'field').singleInput, null);
assert.deepEqual(ManualControlTargets.encode([input, input], 'field').exactPackets, [input, input]);
assert.equal(ManualControlTargets.encode([input], 'village').singleInput, null);
assert.equal(
    ManualControlTargets.encode([{ type: 'input', value: { attackPressed: true } }], 'field').singleInput
        .headingPresent,
    false,
);
const goals = new StrategicGoals();
const observation = { keys: [], tokens: [] };
goals.observe(1, 'village', observation, travel, []);
assert.equal(goals.anchor, null);
goals.observe(2, 'village', observation, travel, [move]);
goals.commit(10, [{ type: 'world-enter', id: 'other', region: 'forest' }], 'self');
assert.equal(goals.labels.length, 0);
goals.commit(11, [{ type: 'world-enter', id: 'self', region: 'forest' }], 'self');
assert.deepEqual(goals.labels[0].goal, [1, 'village:forest']);
assert.equal(goals.labels[0].startTick, 2);
const hunt = [row(2, 'monster:spawn-1', 0, 1, input)];
const tokens = Array(ContentSpace.tokenWidth).fill(0);
goals.observe(12, 'field', { keys: ['monster:spawn-1'], tokens }, hunt, [input]);
goals.commit(20, [{ type: 'hunt-kill', id: 'self', monster: 'spawn-1' }], 'self');
assert.equal(goals.missed.at(-1).reason, 'not-visible-at-boundary');
tokens[ContentSpace.featureIds.indexOf('spatial:visible')] = 1;
goals.observe(21, 'field', { keys: ['monster:spawn-1'], tokens }, hunt, [input]);
goals.commit(25, [{ type: 'hunt-kill', id: 'self', monster: 'spawn-1' }], 'self');
assert.deepEqual(goals.labels.at(-1).goal, [2, 'monster:spawn-1']);
goals.observe(30, 'field', { keys: ['monster:spawn-1'], tokens }, hunt, [input]);
goals.observe(430, 'field', { keys: ['monster:spawn-1'], tokens }, hunt, [input]);
goals.commit(431, [{ type: 'hunt-kill', id: 'self', monster: 'spawn-1' }], 'self');
assert.equal(goals.missed.at(-1).reason, 'segment-horizon-expired');
console.log(
    'Manual projection: exact/equivalent/lossy/unsupported, no fake idle, actor masks, own-visible strategic labels PASS.',
);
