import assert from 'node:assert/strict';
import { defaultDecisions } from '../src/session/inputs.js';
import { createBattle } from '../src/sim/core.js';
import { UNARMED, createGear } from '../src/sim/gear.js';
import { createShadow } from '../src/sim/shadow-combat.js';
import { shadowDecision } from '../src/sim/shadow-ai.js';
import { bossDecision } from '../src/sim/boss-ai.js';

const players = ['a', 'b', 'c', 'd'].map((id) => ({
    id,
    place: 'village',
    hp: 100,
    weapon: 0,
    gear: createGear(),
    lastShadowId: 0,
    shadowReadyTick: 0,
    combatUntil: 0,
}));
for (const p of players) {
    p.gear.levels.sword = 0;
}
const world = { players, tick: 600, hunt: { monsters: [], drops: [] } };
const arena = createBattle();
const view = { arena, challenge: { id: 3, playerId: 'a' }, content: { world }, walk: { x: 560, y: 576 } };
const decide = (seat) => defaultDecisions(world.tick, seat, () => view, 'title');
const join = { type: 'shadow', intent: 'join', challengeId: 3 };
players[0].place = 'castle';
for (const [hp, seat] of [
    [100, -1],
    [75, 1],
    [50, 2],
    [20, 3],
]) {
    arena.boss.hp = Math.round((arena.boss.maxHp * hp) / 100);
    for (let i = 1; i < 4; i++) {
        if (i === seat) {
            assert.deepEqual(decide(i), join);
        } else {
            assert.equal(shadowDecision(i, view), null);
        }
    }
}
// A transferred controller resumes the same decisions, with no private state.
const p = players[3];
p.place = 'field';
p.battle = createBattle();
p.weapon = UNARMED;
p.combatUntil = world.tick + 1;
assert.equal(shadowDecision(3, view), null);
world.tick++;
assert.deepEqual(decide(3), join);
const s = createShadow(arena, p.id, 3, world.tick);
arena.shadows.push(s);
p.place = 'shadow';
p.lastShadowId = view.challenge.id;
const command = () => decide(3);
assert.equal(command().intent, 'control');
world.tick = 603;
Object.assign(s, { x: arena.hero.x, y: arena.hero.y - 180, spawning: false, angle: Math.PI / 2 });
assert.equal(command().value.heavyPressed, true, 'close the gap with the same heavy input');
s.y = arena.hero.y - 50;
assert.equal(command().value.attackPressed, true);
arena.hero.charging = 1;
assert.equal(command().value.heavyPressed, true);
s.pattern = 'smash';
assert.equal(command().value.attackPressed, true, 'do not chain heavy attacks');
arena.hero.charging = 0;
Object.assign(s, { state: 'windup', timerMs: 50, pattern: 'cleave' });
assert.ok(bossDecision(0, { battle: arena, hitStopMs: 0 }).dodge);
arena.boss.hp = arena.boss.maxHp / 2;
assert.equal(shadowDecision(2, view), null, 'wait for the existing defender');
arena.shadows.length = 0;
assert.equal(shadowDecision(2, view), null, 'the previous defence still counts for this challenge');
p.lastShadowId = 0;
p.place = 'field';
assert.deepEqual(decide(2), join);
players[2].lastShadowId = view.challenge.id;
arena.boss.hp = arena.boss.maxHp * 0.12;
assert.deepEqual(decide(3), join, 'defend again against a healthy challenger near victory');
arena.hero.hp = 20;
assert.equal(shadowDecision(3, view), null, 'leave a weakened challenger to the earlier defender');
p.lastShadowId = view.challenge.id;
arena.boss.hp = arena.boss.maxHp / 5;
p.place = 'village';
assert.notEqual(decide(3)?.type, 'shadow', 'resume farming after returning');
assert.equal(shadowDecision(3, view), null, 'do not repeatedly invade the same fight');
console.log('Shadow AI: staggered intervention, farming, control handoff, attack, defence and return passed.');
