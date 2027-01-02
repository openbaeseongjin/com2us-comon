import assert from 'node:assert/strict';
import { BOSS_ATTACKS, createBattle, equip, stepBattle, updateHero, hurtHero } from '../src/sim/core.js';
import { attackSpec, SHADOW_ATTACKS } from '../src/sim/shadow-combat.js';
import { createGear, gearStats, ITEMS, UNARMED } from '../src/sim/gear.js';
import { createPhysics } from '../src/sim/physics.js';
import { STEP_MS } from '../src/sim/frame.js';

function arena(items = {}, seed = 7) {
    const p = { weapon: UNARMED, gear: createGear() };
    for (const [id, level] of Object.entries(items)) {
        const item = ITEMS.find((i) => i.id === id);
        p.gear.levels[id] = level;
        if (item.slot === 'weapon') {
            p.weapon = item.weapon;
        } else {
            p.gear.worn[item.slot] = id;
        }
    }
    const battle = createBattle();
    const stats = gearStats(p);
    equip(battle.hero, p.weapon);
    Object.assign(battle.hero, stats, { critSeed: seed, hp: stats.maxHp, y: battle.boss.y + 130 });
    return battle;
}

function attack(battle, pattern = 'jab') {
    const { boss, hero } = battle;
    const durationMs = BOSS_ATTACKS[pattern].activeMs;
    Object.assign(boss, {
        state: 'active',
        pattern,
        durationMs,
        timerMs: durationMs,
        angle: Math.PI / 2,
        attackHit: false,
        patternHitMask: 0,
        originX: boss.x,
        originY: boss.y,
        targetX: hero.x,
        targetY: hero.y,
    });
}

function strike(items, input = {}, seed = 7) {
    const battle = arena(items, seed);
    const physics = createPhysics();
    try {
        attack(battle);
        stepBattle(battle, input, STEP_MS, physics);
        return battle;
    } finally {
        physics.free();
    }
}

assert.equal(strike({}).status, 'dead');
assert.equal(strike({ sword: 0 }).status, 'dead');
const guard = strike({ helm: 0 }, { parryPressed: true });
assert.equal(guard.hero.hp, 100);
assert.equal(guard.hitsTaken, 0);
assert.equal(guard.hero.helm, 1);
const parry = strike({ sword: 0, mail: 0 }, { parryPressed: true });
assert.equal(parry.hero.hp, 100);
assert.equal(parry.hero.blockRoll, 0);
assert.equal(parry.boss.timerMs, 1350);
const roll = strike({ helm: 0, mail: 0 }, { dodge: true });
assert.equal(roll.hero.hp, 100);
assert.equal(roll.hero.blockRoll, 0);
assert.equal(roll.hero.helm, 1);

for (const level of [0, 1, 2]) {
    const b = strike({ helm: level });
    assert.equal(b.hero.helm, level);
    assert.equal(b.hero.hp, 100);
    assert.equal(b.hero.procItem, 'helm');
    assert.equal(b.hero.procMs, 1200);
    const seal = strike({ helm: level, seal: level });
    assert.equal(seal.hero.hp, 100 + 50 * level);
    assert.equal(seal.hero.helm, level + 1);
    const movement = (input, items = { boots: level }) => {
        const battle = arena(items);
        const motor = { x: 0, y: 0 };
        updateHero(battle, { moveX: 1, ...input }, STEP_MS, motor, true);
        return motor.x;
    };
    assert.equal(movement({}), 205 * [1.5, 1.75, 2][level]);
    for (const input of [{ jump: true }, { dodge: true }, { jump: true, leapPower: 1 }]) {
        assert.equal(movement(input), movement(input, {}));
    }
}

// Real two-frame contact. Blocking once consumes the attack, not another roll on tick two.
const results = new Set();
for (let seed = 1; seed <= 32 && results.size < 2; seed++) {
    const b = arena({ mail: 0, helm: 0, stone: 0 }, seed);
    const physics = createPhysics();
    try {
        attack(b);
        stepBattle(b, {}, STEP_MS, physics);
        const { hero } = b;
        results.add(hero.procItem);
        assert.equal(hero.helm, hero.procItem === 'mail' ? 1 : 0);
        assert.equal(hero.revive, 1);
        stepBattle(b, {}, STEP_MS, physics);
        assert.equal(hero.blockRoll, 1);
        assert.equal(hero.hp, 100);
        assert.equal(hero.critRoll, 0);
        const checkpoint = { battle: structuredClone(b), physics: physics.save() };
        const restored = createPhysics(checkpoint.physics);
        try {
            attack(b);
            attack(checkpoint.battle);
            stepBattle(b, {}, STEP_MS, physics);
            stepBattle(checkpoint.battle, {}, STEP_MS, restored);
            assert.deepEqual(checkpoint.battle, b);
        } finally {
            restored.free();
        }
    } finally {
        physics.free();
    }
}
assert.deepEqual(results, new Set(['mail', 'helm']));
// This first draw lies between 50% and 60%, so only +2 prevents spending the helm.
for (const level of [0, 1, 2]) {
    const { hero } = strike({ helm: 0, mail: level }, {}, 2);
    assert.equal(hero.procItem, level === 2 ? 'mail' : 'helm');
    assert.equal(hero.blockRoll, 1);
}

// Stand between the first and second marks. Both explosions hit, each once.
{
    const b = arena({ helm: 1 });
    const physics = createPhysics();
    try {
        attack(b, 'marks');
        b.boss.targetX -= BOSS_ATTACKS.marks.separation / 2;
        const activations = [];
        for (let i = 0; i < BOSS_ATTACKS.marks.activeMs; i += STEP_MS) {
            stepBattle(b, {}, STEP_MS, physics);
            if (b.events.some((e) => e.type === 'gearProc')) {
                activations.push(b.timeMs);
            }
        }
        assert.deepEqual(activations, [50, 600]);
        assert.equal(b.hero.helm, 0);
        assert.equal(b.hero.hp, 100);
    } finally {
        physics.free();
    }
}

{
    const b = arena({ helm: 0, stone: 0 });
    const physics = createPhysics();
    try {
        attack(b);
        stepBattle(b, {}, STEP_MS, physics);
        assert.equal(b.hero.helm, 0);
        assert.equal(b.hero.revive, 1);
        attack(b);
        stepBattle(b, {}, STEP_MS, physics);
        assert.equal(b.status, 'fighting');
        assert.equal(b.hero.hp, b.hero.maxHp);
        assert.equal(b.hero.revive, 0);
        assert.equal(b.hero.procItem, 'stone');
        assert(!b.events.some((e) => e.type === 'death'));
        assert.equal(hurtHero(b, 150, 'slam'), false);
        b.boss.state = 'idle';
        b.boss.timerMs = 10000;
        for (let i = 0; i < 80; i++) {
            stepBattle(b, {}, STEP_MS, physics);
        }
        assert.equal(hurtHero(b, 150, 'slam'), true);
        assert.equal(b.status, 'dead');
    } finally {
        physics.free();
    }
}

// Hunters reuse hurtHero but their monster isn't a guardian or an intervening shadow.
{
    const b = arena({ helm: 0, mail: 0, stone: 0 });
    const physics = createPhysics();
    try {
        const monster = b.boss;
        physics.begin(b);
        b.boss = null;
        b.hero.hp = 22;
        hurtHero(b, 22, 'rush', monster);
        assert.equal(b.status, 'dead');
        assert.equal(b.hero.blockRoll, 0);
        assert.equal(b.hero.helm, 1);
        assert.equal(b.hero.revive, 1);
    } finally {
        physics.free();
    }
}
for (const [keys, damage] of [
    [['jab', 'cleave', 'rush', 'double', 'marks', 'beam', 'donut', 'cross'], 100],
    [['smash', 'slam'], 150],
    [['volley', 'wave', 'wall'], 50],
]) {
    for (const key of keys) {
        assert.equal(BOSS_ATTACKS[key].damage, damage);
    }
}
const follow = { pattern: 'wave', variantId: 3, second: 1 };
assert.equal(attackSpec(follow, BOSS_ATTACKS).damage, 50);
assert.equal(attackSpec({ ...follow, shadow: true }, SHADOW_ATTACKS).damage, 12);
console.log('Forge combat verified: mitigation, guard, parry, evasion, boots, revival, replay and field isolation.');
