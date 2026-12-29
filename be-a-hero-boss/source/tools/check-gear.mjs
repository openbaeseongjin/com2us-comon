import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { ITEMS, isEquipped, levelOf } from '../src/sim/gear.js';

const ids = ['a', 'b', 'c', 'd'];
const helm = ITEMS.find((item) => item.id === 'helm');
const sword = ITEMS.find((item) => item.id === 'sword');
const gear = (intent, item, level) => ({ type: 'world', intent, item: item.id, level });
const craft = gear('forge', helm, -1);
const upgrade = gear('forge', sword, 0);
const remove = gear('remove', helm, 0);
const equip = gear('equip', helm, 0);
const orders = [craft, craft, upgrade, upgrade, remove, equip];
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
try {
    const start = game.save();
    // Supply enough for both transactions and a further upgrade, so stale retries would matter.
    const bag = { fang: 20, shard: 4, heart: 0 };
    start.match.content.world.players[0].bag = bag;
    game.load(start);
    step(craft);
    step(upgrade);
    assert.deepEqual(player().bag, bag);
    assert.equal(levelOf(player(), helm), -1);
    assert.equal(levelOf(player(), sword), 0);

    walk(-1, 0, 11);
    walk(0, -1, 28);
    walk(-1, 0, 16);
    step(stop);
    assert.equal(view().walk.nearby, 'smith');
    const smith = game.save();
    const ring = ITEMS.find((item) => item.id === 'ring');
    const seal = ITEMS.find((item) => item.id === 'seal');
    step(gear('forge', ring, -1));
    step(gear('forge', seal, -1));
    assert.ok(isEquipped(player(), ring), 'crafting must not displace worn jewelry');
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
        assert.equal(events.length, i === 1 || i === 3 ? 0 : 1);
        assert.equal(isEquipped(player(), helm), i !== 4);
    }
    assert.deepEqual(player().bag, { fang: 2, shard: 4, heart: 0 });
    assert.equal(levelOf(player(), sword), 1);
    const equipped = player().gear;
    step(gear('forge', sword, 1));
    assert.equal(levelOf(player(), sword), 2);
    assert.deepEqual(player().bag, { fang: 0, shard: 0, heart: 0 });
    step(gear('forge', sword, 2));
    assert.equal(levelOf(player(), sword), 2, 'insufficient materials');
    assert.deepEqual(player().bag, { fang: 0, shard: 0, heart: 0 });
    game.load(smith);
    assert.equal(levelOf(player(), helm), -1);
    assert.deepEqual(player().bag, bag);
    step(craft);
    step(upgrade);
    assert.deepEqual(player().gear, equipped);

    walk(1, 0, 16);
    walk(0, 1, 28);
    walk(1, 0, 11);
    walk(0, 1, 10);
    step(stop, 6);
    assert.equal(player().place, 'field');
    assert.equal(player().battle.hero.power, 10);
    assert.equal(player().battle.hero.guard, 3);
    step(gear('forge', sword, 1));
    assert.deepEqual(player().bag, { fang: 2, shard: 4, heart: 0 });
    step(remove);
    assert.equal(player().battle.hero.guard, 0);
    step(equip);
    assert.equal(player().battle.hero.guard, 3);
    step({ type: 'input', value: { moveY: 1 } }, 10);
    step({ type: 'input', value: { moveY: 0 } }, 6);
    assert.equal(player().place, 'village');
    assert.deepEqual(player().gear, equipped);

    step({ type: 'challenge' });
    assert.equal(view().battle.hero.power, 10);
    assert.equal(view().battle.hero.guard, 3);
    step(remove);
    assert.deepEqual(player().gear, equipped);
    step({ type: 'weapon', weapon: 1 });
    assert.equal(view().battle.hero.power, 0);
    step({ type: 'weapon', weapon: 0 });
    assert.equal(view().battle.hero.power, 10);
    const cleave = {
        type: 'arrange',
        hero: { x: 560, y: 450, hp: 100 },
        boss: {
            x: 560,
            y: 380,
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
    assert.equal(view().battle.hero.hp, 81, 'the helmet reduces a 20 HP cleave to 19 HP');
    game.load(beforeCleave);
    game.control('a', { ...cleave, hero: { ...cleave.hero, hp: 1 } });
    game.step();
    assert.equal(player().place, 'dead');
    assert.equal(player().loss, 24, 'spent and unspent materials count once');
    assert.equal(levelOf(player(), helm), -1);
    assert.equal(levelOf(player(), sword), 0);
    assert.deepEqual(player().bag, { fang: 0, shard: 0, heart: 0 });
    console.log('Gear: smith access, costs, replay, field swaps, castle stats and death passed.');
} finally {
    game.close();
}
