import assert from 'node:assert/strict';
import { createBattle, equip } from '../src/sim/core.js';
import { createHunt, HUNT_TYPES, stepHunt, loadHunt, saveHunt, disposeHunt } from '../src/sim/hunt.js';
import { fieldLayout, groundHeight, SCALE } from '../src/sim/world-map.js';
import { STEP_MS } from '../src/sim/frame.js';
import { UNARMED } from '../src/sim/gear.js';

function actor(id, m, weapon = 0) {
    const battle = createBattle();
    equip(battle.hero, weapon);
    Object.assign(battle.hero, { x: m.x, y: m.y + 72 });
    return { id, battle, bag: { fang: 0, shard: 0, heart: 0 }, input: {} };
}
function setup(kind, weapon = 0) {
    // Keep the weapon comparison on gentle terrain, using the real valley spawns.
    const hunt = createHunt(),
        m = hunt.monsters[{ wolf: 12, challenger: 4, ember: 8 }[kind]];
    assert.equal(m.kind, kind);
    const player = actor('A', m, weapon),
        hero = player.battle.hero,
        events = [];
    let tick = 0;
    function step(input = {}, hunters = [player]) {
        player.input = input;
        stepHunt(hunt, hunters, ++tick, (e) => events.push(e));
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
            const dodge = kind === 'ember' && m.timerMs === STEP_MS;
            const parryPressed = kind !== 'ember' && m.timerMs === STEP_MS;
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
// Seed 1: the third hunter used to swing above the same wolf for 35 attempts.
for (const distance of [58.22, 150]) {
    const hunt = createHunt(1),
        m = hunt.monsters[1],
        p = actor('A', m, UNARMED),
        h = p.battle.hero;
    const yaw = -1.948;
    Object.assign(h, { x: m.x - Math.cos(yaw) * distance, y: m.y - Math.sin(yaw) * distance, angle: yaw });
    m.angle = yaw + Math.PI;
    const delta = groundHeight(h.x, h.y, 1) - groundHeight(m.x, m.y, 1);
    const events = [];
    for (let tick = 1; tick <= 4; tick++) {
        p.input = { heading: yaw + Math.PI / 2, attackPressed: tick === 1 };
        stepHunt(hunt, [p], tick, (e) => events.push(e));
    }
    console.log('Downhill strike', distance, delta, h.guardDrop, m.maxHp - m.hp);
    assert.ok(delta > 0.3);
    assert.equal(events.filter((e) => e.type === 'hunt-hit').length, distance < 60 ? 1 : 0);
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
    for (let i = 0; i < 50 && bare.hero.hp === 100 && !bare.events.some((e) => e.type === 'hunt-guard'); i++) {
        bare.step({ aimBoss: true, parryPressed: bare.m.state === 'windup' && bare.m.timerMs === STEP_MS });
    }
    const hurt = bare.events.find((e) => e.type === 'hunt-hurt');
    if (kind === 'ember') {
        assert.equal(hurt.damage, 36);
        assert.ok(!hurt.guarded);
    } else {
        assert.ok(!hurt, kind + ' must not hurt a guarding hero');
        assert.equal(bare.events.filter((e) => e.type === 'hunt-guard').length, 1);
        assert.equal(bare.m.state, 'recovery');
        assert.equal(bare.hero.hp, 100);
    }
    assert.equal(bare.hero.counterMs, 0);
    assert.ok(!bare.events.some((e) => e.type === 'hunt-parry'));
    const { step, hero, m, events } = setup(kind);
    for (let i = 0; i < 50 && hero.hp === 100; i++) {
        step({ aimBoss: true, parryPressed: m.state === 'windup' && m.timerMs === STEP_MS });
    }
    const canParry = kind !== 'ember';
    assert.equal(
        events.some((e) => e.type === 'hunt-parry'),
        canParry,
    );
    assert.equal(hero.hp, canParry ? 100 : 64);
}
// F is accepted on exactly three ticks against prey as well, and both defences end the attack unharmed.
for (const kind of ['wolf', 'challenger']) {
    for (const weapon of [0, UNARMED]) {
        const accepted = [];
        for (let press = 1; press < 30; press++) {
            const { hunt, step, hero, m, events } = setup(kind, weapon);
            for (let i = 0; i < 30 && m.state !== 'recovery'; i++) {
                step({ aimBoss: true, parryPressed: i === press });
            }
            if (events.some((e) => e.type === (weapon ? 'hunt-guard' : 'hunt-parry'))) {
                accepted.push(press);
                assert.equal(hero.hp, 100);
                assert.equal(m.state, 'recovery');
                assert.equal(m.timerMs, weapon ? HUNT_TYPES[kind].recoveryMs : 1350);
            }
            disposeHunt(hunt);
        }
        console.log(kind, weapon ? 'guard' : 'parry', 'ticks', accepted);
        assert.equal(accepted.length, 3);
    }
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

{
    const { step, hero } = setup('wolf');
    for (let i = 0; i < 60 && hero.hp === 100; i++) {
        step({ jump: !i, jumpHeld: true, moveY: -1 });
    }
    assert.ok(hero.hp < 100);
    assert.equal(hero.leapMs, 0);
    step({});
    assert.ok(!hero.leapPower);
}

{
    const seed = 4721;
    const { gate, terrain } = fieldLayout(seed);
    const { yaw } = terrain.journey;
    const forward = { moveX: Math.sin(yaw), moveY: -Math.cos(yaw) };
    function jump(ticks, direction = forward, { cancel = false, steer = 0 } = {}) {
        const hunt = createHunt(seed);
        hunt.monsters = [];
        const p = actor('A', gate, UNARMED);
        const h = p.battle.hero;
        const x = (h.x = gate.x + 2 * SCALE);
        const y = (h.y = gate.y - 5 * SCALE);
        const distance = () => Math.hypot(h.x - x, h.y - y) / SCALE;
        const events = [];
        let tick = 0;
        const step = (input) => {
            p.input = input;
            stepHunt(hunt, [p], ++tick, (e) => events.push(e.type));
        };
        for (let i = 0; i < ticks; i++) {
            step({ ...forward, jump: !i, jumpHeld: true, dodge: i === 12, attackPressed: i === 15 });
            assert.ok(distance() < 0.001 && !h.air && !h.attack);
            assert.equal(h.leapMs, Math.min(3000, tick * STEP_MS));
        }
        step({ ...direction, jumpCancel: cancel });
        let peak = 0;
        let replica;
        while (h.air && tick < ticks + 100) {
            if (ticks === 60 && tick === ticks + 15) {
                replica = structuredClone({ hunt, p });
                loadHunt(replica.hunt, saveHunt(hunt));
            }
            peak = Math.max(peak, h.z + groundHeight(h.x, h.y, seed) - groundHeight(x, y, seed));
            // Use the same movement samples as a player or AI. Turn only after the apex.
            const turning = steer && h.moveTimeMs >= 1500;
            const input = turning
                ? { moveX: -forward.moveY * steer, moveY: forward.moveX * steer }
                : ticks <= 3
                  ? direction
                  : {};
            step(input);
            if (turning && h.air) {
                const speed = Math.hypot(h.vx, h.vy) / SCALE;
                if (direction.moveX || direction.moveY) {
                    assert.ok(Math.abs(speed - 100) < 0.01, 'turning preserves launch speed');
                } else {
                    assert.ok(speed > 0 && speed <= 12.001, 'vertical takeoff allows limited drift');
                    if (h.moveTimeMs === 1500 + STEP_MS) {
                        assert.ok(speed < 3, 'drift builds gradually');
                    } else if (h.moveTimeMs >= 1900) {
                        assert.ok(speed >= 11.99, 'full drift after 400 ms');
                    }
                }
            }
            if (replica) {
                replica.p.input = { ...input };
                stepHunt(replica.hunt, [replica.p], tick, () => {});
                assert.deepEqual(replica.p.battle.hero, h);
            }
        }
        if (replica) {
            disposeHunt(replica.hunt);
        }
        disposeHunt(hunt);
        assert.ok(!h.air && !h.leapPower && !h.leapMs && h.z === 0);
        assert.deepEqual(events, cancel || ticks <= 3 ? [] : ['leap', 'leapLand']);
        const lateral = ((h.y - y) * forward.moveX - (h.x - x) * forward.moveY) / SCALE;
        return { distance: distance(), peak, lateral };
    }
    const downhill = jump(60);
    assert.ok(downhill.distance > 300 && downhill.distance < 350);
    const ground = terrain.ground;
    try {
        terrain.ground = () => 100;
        const distances = [2, 20, 40, 60, 75].map((n) => jump(n));
        const [tap, short, mid, full, extra] = distances.map((v) => v.distance);
        console.log('Field leap (m)', distances, 'downhill', downhill);
        assert.ok(tap > 4 && tap < 7 && short > 10 && short < 16 && mid > 80 && mid < 90);
        assert.ok(Math.abs(full - 300) < 0.5 && Math.abs(distances[3].peak - 150) < 0.1);
        assert.equal(extra, full);
        assert.ok(jump(60, {}).distance < 0.01);
        assert.ok(jump(60, {}, { cancel: true }).peak === 0);
        const left = jump(60, forward, { steer: -1 }).lateral;
        const right = jump(60, forward, { steer: 1 }).lateral;
        const drift = jump(60, {}, { steer: 1 }).lateral;
        console.log('Steering from apex (m)', { left, right, drift });
        assert.ok(Math.abs(distances[3].lateral) < 0.1, 'no input preserves heading');
        assert.ok(right > 55 && right < 85 && Math.abs(left + right) < 2, 'mirrored steering');
        assert.ok(drift > 5 && drift <= 18, 'vertical drift cannot match a directional launch');
    } finally {
        terrain.ground = ground;
    }
}
