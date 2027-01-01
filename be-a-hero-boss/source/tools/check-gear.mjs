import { villageStep } from '../src/sim/field-route.js';
import { northGate } from '../src/sim/village-ai.js';
import { atCastleGate } from './fixtures/castle.mjs';
import { BOSS_ATTACKS } from '../src/sim/core.js';
import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { ITEMS, isEquipped, levelOf, gearStats, UNARMED } from '../src/sim/gear.js';

const ids = ['a', 'b', 'c', 'd'];
const { helm, sword, greatsword, ring, seal, mail, boots, eye, stone } = Object.fromEntries(
    ITEMS.map((item) => [item.id, item]),
);
const weapons = ITEMS.filter((item) => item.slot === 'weapon');
const gear = (intent, item, level) => ({ type: 'world', intent, item: item.id, level });
const craft = gear('forge', helm, -1);
const forgeSword = gear('forge', sword, -1);
const forgeGreatsword = gear('forge', greatsword, -1);
const upgrade = gear('forge', sword, 0);
const remove = gear('remove', helm, 0);
const equip = gear('equip', helm, 0);
const orders = [craft, craft, forgeSword, forgeSword, upgrade, upgrade, remove, equip, forgeGreatsword];
const stop = { type: 'move', x: 0, y: 0 };

function session(source, decide) {
    return createSessionHost({
        matchId: 'forge',
        seats: ids.map((id) => ({ id, source })),
        decide,
    });
}

// Start at the same smith checkpoint with four different input providers.
function replay(source, checkpoint) {
    const game = session(source, (tick, seat) => (seat === 0 ? orders[tick - checkpoint.match.tick] : null));
    try {
        game.load({ ...checkpoint, streams: checkpoint.streams.map((stream) => ({ ...stream, source })) });
        return orders.map((action) => {
            // Raw legacy weapon requests must be rejected before queueing for every provider.
            assert.equal(game.send(source, 'a', { type: 'weapon', weapon: greatsword.weapon }), false);
            if (source !== 'ai') {
                assert.ok(game.send(source, 'a', action));
            }
            game.step();
            return ids.map((id) => game.snapshot(id).snapshot);
        });
    } finally {
        game.close();
    }
}

const game = session('local');
const view = () => game.snapshot('a').snapshot;
const player = () => game.summary().world.players[0];
function step(action, count = 1) {
    for (let i = 0; i < count; i++) {
        assert.ok(game.send('local', 'a', action));
        game.step();
    }
}
const walk = (x, y, count) => step({ type: 'move', x, y }, count);
function walkToField() {
    for (let tick = 0; tick < 80 && player().place === 'village'; tick++) {
        step(northGate(view().walk));
    }
    assert.equal(player().place, 'field');
}
function returnToVillage() {
    for (let t = 0; t < 35 && player().place === 'field'; t++) {
        step({ type: 'input', value: villageStep(player().battle.hero, game.summary().world.hunt.seed) });
    }
    assert.equal(player().place, 'village');
}
function checkStats(smith) {
    const setup = structuredClone(smith);
    const hero = setup.match.content.world.players[0];
    hero.bag = { fang: 4, shard: 8, heart: 2 };
    hero.hp = 70;
    game.load(setup);
    for (const item of [mail, boots, seal, eye, stone]) {
        step(gear('forge', item, -1));
    }
    const expected = {
        power: 0,
        guard: 0,
        maxHp: 200,
        regen: 0,
        crit: 0,
        helm: 0,
        block: 100 / 3,
        speed: 50,
        revive: 1,
    };
    assert.deepEqual(gearStats(player()), expected);
    assert.equal(player().hp, 170, 'seal preserves missing health');
    assert.deepEqual(player().bag, { fang: 0, shard: 0, heart: 0 });
    assert.equal(stone.values.length, 1);
    assert.equal(stone.costs.length, 0);
    const worn = game.save();
    const wounded = structuredClone(worn);
    wounded.match.content.world.players[0].hp = 1;
    game.load(wounded);
    step(gear('remove', seal, 0));
    assert.equal(player().hp, 1);
    step(gear('equip', seal, 0));
    assert.equal(player().hp, 1, 're-equipping seal cannot heal lethal overflow');
    game.load(worn);
    walkToField();
    const assertStats = (actor) => {
        for (const [stat, value] of Object.entries(expected)) {
            assert.equal(actor[stat], value, stat);
        }
        assert.equal(actor.hp, 170);
    };
    assertStats(player().battle.hero);
    step(gear('equip', eye, 0));
    assert.equal(player().battle.hero.crit, 50);
    assert.equal(player().battle.hero.maxHp, 100);
    assert.equal(player().battle.hero.hp, 70);
    step(gear('remove', eye, 0));
    assert.equal(player().battle.hero.crit, 0);
    step(gear('remove', stone, 0));
    assert.equal(player().battle.hero.revive, 0);
    step(gear('remove', boots, 0));
    assert.equal(player().battle.hero.speed, 0);
    step(gear('remove', mail, 0));
    assert.equal(player().battle.hero.block, 0);
    for (const item of [mail, boots, seal, stone]) {
        step(gear('equip', item, 0));
    }
    assertStats(player().battle.hero);
    returnToVillage();
    atCastleGate(game, ['a']);
    game.step();
    assertStats(view().battle.hero);
}
try {
    const start = game.save();
    // Supply enough for forging two weapons, a helmet and a further upgrade, so stale retries would matter.
    const bag = { fang: 28, shard: 12, heart: 0 };
    start.match.content.world.players[0].bag = bag;
    game.load(start);
    assert.equal(player().weapon, UNARMED);
    for (const item of weapons) {
        assert.equal(levelOf(player(), item), -1);
        assert.equal(game.send('local', 'a', { type: 'weapon', weapon: item.weapon }), false);
        step(gear('equip', item, 0));
        assert.equal(player().weapon, UNARMED, 'cannot select unowned ' + item.id);
        const invalid = game.save();
        invalid.match.content.world.players[0].weapon = item.weapon;
        assert.equal(game.validate(invalid), false, 'cannot restore an unowned weapon');
    }
    step(craft);
    step(forgeSword);
    step(upgrade);
    assert.deepEqual(player().bag, bag);
    assert.equal(levelOf(player(), helm), -1);
    assert.equal(levelOf(player(), sword), -1);

    walk(0, -1, 31);
    walk(-1, 0, 10);
    step(stop);
    assert.equal(view().walk.nearby, 'smith');
    const smith = game.save();
    const early = structuredClone(smith);
    early.match.content.world.players[0].bag = { fang: 4, shard: 0, heart: 0 };
    game.load(early);
    step(forgeSword);
    assert.equal(player().weapon, UNARMED);
    assert.equal(player().bag.fang, 4);
    step(craft);
    assert.equal(player().bag.fang, 2);
    step(gear('forge', boots, -1));
    assert.equal(player().bag.fang, 0);
    assert.ok(isEquipped(player(), helm) && isEquipped(player(), boots));
    checkStats(smith);
    assert.equal(game.send('local', 'a', { type: 'world', intent: 'forge', item: 'wolfStone', level: -1 }), false);
    for (const item of weapons) {
        const materials = structuredClone(smith);
        const supply = materials.match.content.world.players[0].bag;
        Object.assign(supply, { fang: 0, shard: 0, heart: 0 }, item.craft);
        game.load(materials);
        step(gear('forge', item, -1));
        assert.equal(player().weapon, item.weapon);
        assert.equal(levelOf(player(), item), 0);
        assert.deepEqual(player().bag, { fang: 0, shard: 0, heart: 0 });
    }
    game.load(smith);
    step(gear('forge', ring, -1));
    step(gear('forge', seal, -1));
    assert.ok(isEquipped(player(), ring), 'crafting must not displace worn jewelry');
    assert.equal(gearStats(player()).power, 50);
    assert.equal(levelOf(player(), seal), 0);
    step(gear('equip', seal, 0));
    assert.ok(isEquipped(player(), seal));
    assert.ok(!isEquipped(player(), ring));
    game.load(smith);
    const expected = replay('local', smith);
    for (const source of ['remote', 'ai', 'replay']) {
        const trace = replay(source, smith);
        trace.forEach((snapshots, i) => {
            assert.deepEqual(snapshots, expected[i], source + ' diverged at tick ' + snapshots[0].tick);
        });
    }
    for (const [i, action] of orders.entries()) {
        step(action);
        assert.deepEqual(view(), expected[i][0]);
        const events = view().events.filter((event) => event.type === 'world-gear');
        assert.equal(events.length, action === orders[i - 1] ? 0 : 1);
        assert.equal(isEquipped(player(), helm), action !== remove);
        if (action === forgeSword || action === forgeGreatsword) {
            assert.equal(player().weapon, sword.weapon, 'only fill empty hands when forging a weapon');
        }
    }
    assert.deepEqual(player().bag, { fang: 2, shard: 4, heart: 0 });
    assert.equal(levelOf(player(), sword), 1);
    assert.equal(levelOf(player(), greatsword), 0);
    const equipped = player().gear;
    step(gear('forge', sword, 1));
    assert.equal(levelOf(player(), sword), 2);
    assert.deepEqual(player().bag, { fang: 0, shard: 0, heart: 0 });
    step(gear('forge', sword, 2));
    assert.equal(levelOf(player(), sword), 2, 'insufficient materials');
    assert.deepEqual(player().bag, { fang: 0, shard: 0, heart: 0 });
    game.load(smith);
    assert.equal(levelOf(player(), helm), -1);
    assert.equal(levelOf(player(), sword), -1);
    assert.equal(player().weapon, UNARMED);
    assert.deepEqual(player().bag, bag);
    step(craft);
    step(forgeSword);
    step(upgrade);
    step(forgeGreatsword);
    assert.deepEqual(player().gear, equipped);
    step(gear('remove', sword, 1));
    assert.equal(player().weapon, UNARMED);
    step(gear('equip', sword, 1));
    assert.equal(player().weapon, sword.weapon);

    walkToField();
    assert.equal(player().battle.hero.power, 10);
    assert.equal(player().battle.hero.helm, 1);
    assert.equal(game.send('local', 'a', { type: 'weapon', weapon: 2 }), false);
    assert.equal(player().battle.hero.weapon, sword.weapon, 'field rejects unowned spear');
    assert.equal(game.send('local', 'a', { type: 'weapon', weapon: greatsword.weapon }), false);
    step(gear('equip', greatsword, 0));
    assert.equal(player().battle.hero.weapon, greatsword.weapon);
    step(gear('equip', sword, 1));
    assert.equal(player().battle.hero.weapon, sword.weapon);
    // A genuine attack is in progress: a valid gear intent must not interrupt it.
    const idle = game.save();
    step({ type: 'input', value: { attackPressed: true } });
    assert.ok(player().battle.hero.attack);
    step(gear('equip', greatsword, 0));
    assert.equal(player().weapon, sword.weapon, 'active hunt attack cannot change equipment');
    game.load(idle);
    step(gear('forge', sword, 1));
    assert.deepEqual(player().bag, { fang: 2, shard: 4, heart: 0 });
    step(remove);
    assert.equal(player().battle.hero.helm, 0);
    step(equip);
    assert.equal(player().battle.hero.helm, 1);
    returnToVillage();
    assert.deepEqual(player().gear, equipped);

    atCastleGate(game, ['a']);
    game.step();
    assert.equal(view().battle.hero.power, 10);
    assert.equal(view().battle.hero.helm, 1);
    step(remove);
    assert.deepEqual(player().gear, equipped);
    assert.equal(game.send('local', 'a', { type: 'weapon', weapon: 2 }), false);
    assert.equal(view().battle.hero.weapon, sword.weapon, 'castle rejects unowned spear');
    assert.equal(game.send('local', 'a', { type: 'weapon', weapon: 1 }), false);
    assert.equal(game.send('local', 'a', { type: 'weapon', weapon: UNARMED }), false);
    step(gear('equip', greatsword, 0));
    step(gear('remove', sword, 1));
    assert.equal(view().battle.hero.weapon, sword.weapon);
    assert.equal(player().weapon, sword.weapon);
    assert.equal(view().battle.hero.power, 10);
    const cleave = {
        type: 'arrange',
        hero: { x: 560, y: 450, hp: 100 },
        boss: {
            x: 560,
            y: 360,
            angle: Math.PI / 2,
            state: 'active',
            pattern: 'cleave',
            timerMs: 900,
            durationMs: 1000,
        },
    };
    const beforeCleave = game.save();
    game.control('a', cleave);
    game.step();
    assert.equal(BOSS_ATTACKS.cleave.damage, 100);
    assert.equal(view().battle.hero.hp, 100, 'helmet blocks lethal cleave');
    assert.equal(view().battle.hero.helm, 0);
    const spent = game.save();
    assert.ok(game.validate(spent));
    game.load(beforeCleave);
    game.control('a', { ...cleave, hero: { ...cleave.hero, hp: 1 } });
    game.step();
    assert.equal(view().battle.hero.hp, 1);
    assert.equal(view().battle.hero.helm, 0);
    game.load(spent);
    assert.equal(view().battle.hero.helm, 0, 'restoring must not refill a spent helmet');
    game.control('a', {
        ...cleave,
        hero: { ...cleave.hero, invulnerableMs: 0, reaction: 0 },
        boss: { ...cleave.boss, attackHit: false },
    });
    game.step();
    assert.equal(player().place, 'dead');
    assert.ok(!view().events.some((e) => e.type === 'world-unlock'));
    assert.equal(levelOf(player(), helm), -1);
    assert.equal(levelOf(player(), sword), -1);
    assert.equal(levelOf(player(), greatsword), -1);
    assert.equal(player().weapon, UNARMED);
    step({ type: 'respawn' });
    assert.equal(player().place, 'village');
    assert.equal(player().weapon, UNARMED, 'new life must stay unarmed');
    assert.deepEqual(player().bag, { fang: 0, shard: 0, heart: 0 });
    console.log('Gear: smith access, costs, replay, field swaps, castle stats and death passed.');
} finally {
    game.close();
}
