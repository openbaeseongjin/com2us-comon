import assert from 'node:assert/strict';
import { createBattle, equip, stepBattle } from '../src/sim/core.js';
import { STEP_MS } from '../src/sim/frame.js';
import { createPhysics } from '../src/sim/physics.js';

// Start from the same committed charge and vary the player's response.
// Real contact, dodge duration and movement decide the next opening.
function clash({ hp = 1800, turn = 1, guard = false, dodge = true, side = 0, offerings = {} } = {}) {
    const battle = createBattle();
    const { boss, hero } = battle;
    const physics = createPhysics();
    Object.assign(boss, { hp, turn, plan: { pattern: 'rush', forward: 0, side: 0 }, x: 560, y: 230, timerMs: 0 });
    Object.assign(hero, { x: 560, y: 430 });
    if (guard) {
        equip(hero, 0);
    }
    battle.offerings = offerings;
    const sequence = [];
    let marker, restored, replica;
    try {
        for (let tick = 0; tick < 140; tick++) {
            const input = {
                aimX: boss.x,
                aimY: boss.y,
                parryPressed: guard && tick === 21,
                dodge: !guard && dodge && (tick === 21 || tick === 35),
                moveY: dodge && !guard && tick === 21 ? -1 : 0,
                moveX: tick === 35 ? side : 0,
            };
            stepBattle(battle, input, STEP_MS, physics);
            if (replica) {
                stepBattle(restored, input, STEP_MS, replica);
                assert.deepEqual(restored, battle, 'rollback during a linked attack at tick ' + tick);
            }
            if (battle.events.some((e) => e.type === 'warning')) {
                assert.equal(boss.state, 'windup');
                assert.equal(boss.turn, turn + 1, 'one decision per opening');
                if (!boss.second) {
                    assert.ok(boss.durationMs >= 650, 'each link has its own reaction window');
                }
                sequence.push(boss.pattern);
                marker = [boss.originX, boss.originY, boss.targetX, boss.targetY, boss.angle];
                if (sequence.length === 2) {
                    restored = structuredClone(battle);
                    replica = createPhysics(physics.save());
                }
            }
            if (boss.state === 'windup') {
                assert.deepEqual([boss.originX, boss.originY, boss.targetX, boss.targetY, boss.angle], marker);
            }
            if (boss.state === 'recovery') {
                assert.equal(boss.combo, 0);
                assert.ok(boss.timerMs >= 650, 'counterattack window');
                return { sequence, hp: hero.hp, parried: boss.parried };
            }
        }
        assert.fail('endless boss combo');
    } finally {
        replica?.free();
        physics.free();
    }
}

assert.deepEqual(clash({ dodge: false }), { sequence: ['rush'], hp: 60, parried: false });
assert.deepEqual(clash({ guard: true }), { sequence: ['rush'], hp: 100, parried: true });
assert.deepEqual(clash({ hp: 6500, turn: 0 }).sequence, ['rush']);
assert.deepEqual(clash({ hp: 6500 }).sequence, ['rush', 'cleave']);
assert.deepEqual(clash({ hp: 4500 }).sequence, ['rush', 'cleave']);
assert.deepEqual(clash().sequence, ['rush', 'cleave', 'smash']);
assert.deepEqual(clash({ side: 1 }).sequence, ['rush', 'cleave', 'wave']);
assert.deepEqual(clash({ side: -1 }).sequence, ['rush', 'cleave', 'wave']);
assert.deepEqual(clash({ offerings: { normal: 'greatsword' } }).sequence, ['rush', 'cleave', 'cleave']);
assert.deepEqual(clash({ hp: 4500, offerings: { normal: 'greatsword' } }).sequence, ['rush']);
console.log(
    'Warden: counter windows, interruption, direction-sensitive finishers, offerings and mid-chain replay passed.',
);
