import assert from 'node:assert/strict';
import { createBattle, equip } from '../src/sim/core.js';
import { createHunt, HUNT_TYPES, stepHunt } from '../src/sim/hunt.js';
import { STEP_MS } from '../src/sim/frame.js';
import { UNARMED } from '../src/sim/gear.js';

function actor(id, m, weapon = 0) {
    const battle = createBattle();
    equip(battle.hero, weapon);
    Object.assign(battle.hero, { x: m.x, y: m.y + 72 });
    return { id, battle, bag: { fang: 0, shard: 0, heart: 0 }, input: {} };
}
function setup(kind, weapon = 0) {
    const hunt = createHunt(),
        m = hunt.monsters.find((monster) => monster.kind === kind);
    const player = actor('A', m, weapon),
        hero = player.battle.hero,
        events = [];
    let tick = 0;
    function step(input = {}, hunters = [player]) {
        player.input = input;
        stepHunt(hunt, hunters, ++tick, (e) => events.push(e), { shortcut: false });
    }
    return { hunt, m, hero, events, player, step };
}
function duel(kind, weapon, defend, level = 1) {
    const scene = setup(kind, weapon);
    const { hunt, hero, m, step } = scene;
    hunt.regions[m.region].level = level;
    let ticks = 0;
    for (; ticks < 240 && m.hp && hero.hp; ticks++) {
        const dx = m.x - hero.x,
            dy = m.y - hero.y,
            d = Math.hypot(dx, dy);
        if (defend && m.state === 'windup' && m.timerMs <= 350) {
            const dodge = kind === 'ember' && m.timerMs === 100;
            const parryPressed = kind !== 'ember' && m.timerMs === (kind === 'wolf' ? 50 : 100);
            step({ aimBoss: true, parryPressed, dodge, moveX: dodge ? 1 : 0 });
            continue;
        }
        step({
            aimBoss: true,
            moveX: d > 48 ? dx / d : 0,
            moveY: d > 48 ? dy / d : 0,
            attackPressed: ticks % 4 === 1,
            heavyPressed: ticks % 23 === 5,
        });
    }
    return { ...scene, ticks };
}
for (const kind of Object.keys(HUNT_TYPES)) {
    // Same sword, range and attack cadence. Only respond to the telegraph in the second run.
    for (let level = 1; level <= 6; level++) {
        const rush = duel(kind, 0, false, level);
        const counter = duel(kind, 0, true, level);
        assert.equal(counter.m.level, level);
        assert.equal(counter.m.hp, 0);
        assert.equal(counter.hero.hp, 100);
        assert.ok(rush.hero.hp < counter.hero.hp);
        assert.ok(!rush.hero.hp || counter.ticks < rush.ticks);
        if (level === 1 || level === 6) {
            console.log(kind, level, 'counter ms', counter.ticks * STEP_MS, 'rush HP', rush.hero.hp);
        }
    }
    for (let weapon = 0; weapon <= UNARMED; weapon++) {
        const { hero, m, events, player, hunt } = duel(kind, weapon, kind === 'ember');
        assert.equal(m.hp, 0, kind + ' weapon ' + weapon);
        assert.ok(hero.hp > 0);
        assert.equal(player.battle.status, 'fighting');
        assert.equal(events.filter((e) => e.type === 'hunt-kill').length, 1);
        const spec = HUNT_TYPES[kind];
        assert.equal(player.bag[spec.item], 0, 'items are still scattering');
        assert.equal(hunt.drops.length, spec.amount);
        assert.ok(hunt.drops.every((drop) => drop.item === spec.item && drop.owner === player.id));
    }
    const bare = setup(kind, UNARMED);
    for (let i = 0; i < 50 && bare.hero.hp === 100; i++) {
        const timing = bare.m.pattern === 'rush' ? 50 : 100;
        bare.step({ aimBoss: true, parryPressed: bare.m.state === 'windup' && bare.m.timerMs === timing });
    }
    const guarded = bare.events.find((e) => e.type === 'hunt-hurt');
    assert.equal(!!guarded.guarded, kind !== 'ember');
    assert.equal(guarded.damage, kind === 'ember' ? 36 : Math.round(bare.m.damage / 4));
    assert.equal(bare.hero.counterMs, 0);
    assert.ok(!bare.events.some((e) => e.type === 'hunt-parry'));
    const { step, hero, m, events } = setup(kind);
    for (let i = 0; i < 50 && hero.hp === 100; i++) {
        const timing = m.pattern === 'rush' ? 50 : 100;
        step({ aimBoss: true, parryPressed: m.state === 'windup' && m.timerMs === timing });
    }
    const canParry = kind !== 'ember';
    assert.equal(
        events.some((e) => e.type === 'hunt-parry'),
        canParry,
    );
    assert.equal(hero.hp, canParry ? 100 : 64);
}
{
    // Give the competing picker priority in slot order and stand it on the drop.
    const { hunt, m, player, hero, step, events } = setup('wolf');
    m.hp = 1;
    step({ aimBoss: true, attackPressed: true });
    assert.equal(hunt.drops.length, 2);
    assert.ok(hunt.drops.every((d) => d.owner === 'A' && d.item === 'fang'));
    const thief = actor('B', m);
    const [first, second] = hunt.drops;
    Object.assign(thief.battle.hero, { x: first.targetX, y: first.targetY });
    Object.assign(hero, { x: second.targetX, y: second.targetY });
    for (let t = STEP_MS; t < 500; t += STEP_MS) {
        step({}, [thief, player]);
    }
    assert.equal(thief.bag.fang, 0);
    assert.equal(player.bag.fang, 1);
    step({}, [thief, player]);
    assert.equal(thief.bag.fang, 1);
    assert.equal(hunt.drops.length, 0);
    assert.equal(events.filter((e) => e.type === 'hunt-pickup').length, 2);
    assert.equal(hunt.regions.forest.level, 2);
    assert.equal(hunt.regions.ruins.level, 1);
    for (let t = 0; t < 16000; t += STEP_MS) {
        step({}, []);
    }
    const fresh = hunt.monsters.find((monster) => monster.id === m.id);
    assert.ok(fresh.hp > m.maxHp);
    for (let t = 0; t < 15000; t += STEP_MS) {
        step({}, []);
    }
    assert.equal(hunt.regions.forest.level, 1);
    assert.equal(fresh.hp, m.maxHp);
}
{
    const { hero, m, step, events } = setup('ember');
    for (let i = 0; i < 50; i++) {
        step({
            dodge: m.state === 'windup' && m.timerMs === 100,
            moveX: m.state === 'windup' && m.timerMs === 100 ? 1 : 0,
        });
    }
    assert.equal(hero.hp, 100);
    assert.ok(!events.some((e) => e.type === 'hunt-hurt'));
}
{
    const { hero, m, step } = setup('wolf');
    hero.power = 25;
    step({ aimBoss: true, attackPressed: true });
    assert.equal(m.maxHp - m.hp, 20);
    step({ jump: true });
    assert.ok(hero.z > 0);
    for (let i = 0; i < 30; i++) {
        step();
    }
    assert.equal(hero.z, 0);
}
{
    // A's telegraph cannot be turned into damage against a bystander.
    const { m, step, hero, player } = setup('wolf');
    step();
    const bystander = actor('B', m);
    assert.equal(m.victim, player.id);
    hero.x += 140;
    // Only the first rush targets A. A new attack can legitimately target B.
    for (let i = 0; i < 40 && m.state !== 'recovery'; i++) {
        step({}, [bystander, player]);
    }
    assert.equal(m.state, 'recovery');
    assert.equal(bystander.battle.hero.hp, 100);
    assert.equal(hero.hp, 100);
}
{
    const { m, step, hero } = setup('wolf');
    const press = { attackPressed: true, aimBoss: true };
    step(press);
    step(press);
    step({ moveX: 1 });
    for (let i = 0; i < 5; i++) {
        step();
    }
    assert.equal(hero.chain, 1, 'changing direction clears the queued swing');
    assert.equal(m.hp, m.maxHp - 16);
}
console.log('Hunt: 18 weapon/species duels, parry, dodge, jump, power, loot priority, growth and rest passed.');
