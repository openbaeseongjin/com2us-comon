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
for (const kind of Object.keys(HUNT_TYPES)) {
    for (let weapon = 0; weapon <= UNARMED; weapon++) {
        const { hero, m, step, events, player, hunt } = setup(kind, weapon);
        for (let i = 0; i < 240 && m.hp && hero.hp; i++) {
            const dx = m.x - hero.x,
                dy = m.y - hero.y,
                d = Math.hypot(dx, dy);
            step({
                aimBoss: true,
                moveX: d > 48 ? dx / d : 0,
                moveY: d > 48 ? dy / d : 0,
                attackPressed: i % 4 === 1,
                heavyPressed: i % 23 === 5,
            });
        }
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
    for (let i = 0; i < 50; i++) {
        const timing = bare.m.pattern === 'rush' ? 50 : 100;
        bare.step({ aimBoss: true, parryPressed: bare.m.state === 'windup' && bare.m.timerMs === timing });
    }
    const guarded = bare.events.find((e) => e.type === 'hunt-hurt');
    assert.equal(!!guarded.guarded, kind !== 'ember');
    assert.equal(guarded.damage, kind === 'ember' ? 16 : Math.round(bare.m.damage / 4));
    assert.equal(bare.hero.counterMs, 0);
    assert.ok(!bare.events.some((e) => e.type === 'hunt-parry'));
    const { step, hero, m, events } = setup(kind);
    for (let i = 0; i < 50; i++) {
        const timing = m.pattern === 'rush' ? 50 : 100;
        step({ aimBoss: true, parryPressed: m.state === 'windup' && m.timerMs === timing });
    }
    const canParry = kind !== 'ember';
    assert.equal(
        events.some((e) => e.type === 'hunt-parry'),
        canParry,
    );
    assert.equal(hero.hp, canParry ? 100 : 84);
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
    for (let i = 0; i < 40; i++) {
        step({}, [bystander, player]);
    }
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
