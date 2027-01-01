import { atCastleGate, atField } from './fixtures/castle.mjs';
import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { UNARMED } from '../src/sim/gear.js';

const ids = ['a', 'b', 'c', 'd'];
const blank = { normal: null, heavy: null, special: null };
const offer = (item, level = 0) => ({ type: 'world', intent: 'offer', item, level });
const move = (x, y) => ({ type: 'move', x, y });
const create = (source, decide) =>
    createSessionHost({
        matchId: 'offerings',
        seats: ids.map((id) => ({ id, source })),
        decide,
    });
const game = create('remote');
const view = (id = 'a') => game.snapshot(id).snapshot;
const world = () => game.summary().world;
const player = (id) => world().players[ids.indexOf(id)];
const offerings = (id) => view(id).events.filter((e) => e.type === 'world-offer');
function step(commands) {
    for (const [id, command] of Object.entries(commands)) {
        assert.ok(game.send('remote', id, command));
    }
    game.step();
}
function walk(seats, n, x, y) {
    for (let i = 0; i < n; i++) {
        step(Object.fromEntries(seats.map((id) => [id, move(x, y)])));
    }
}
function replay(checkpoint, tape, source) {
    const host = create(source, (tick, seat) => tape[tick - checkpoint.match.tick][ids[seat]]);
    try {
        host.load({ ...checkpoint, streams: checkpoint.streams.map((s) => ({ ...s, source })) });
        return tape.map((commands) => {
            if (source !== 'ai') {
                for (const [id, action] of Object.entries(commands).reverse()) {
                    assert.ok(host.send(source, id, action));
                }
            }
            host.step();
            return ids.map((id) => host.snapshot(id).snapshot);
        });
    } finally {
        host.close();
    }
}
try {
    assert.deepEqual(world().offerings, blank);
    const initial = game.save();
    const [a, b, c, d] = initial.match.content.world.players;
    Object.assign(a.gear.levels, { sword: 2, hammer: 0, helm: 0 });
    a.weapon = 0;
    a.bag.fang = 8;
    b.gear.levels.greatsword = 0;
    b.weapon = 1;
    c.gear.levels.axe = 1;
    c.weapon = 3;
    d.gear.levels.spear = 0;
    // Keep the challenger alive to observe the next windup after a 100-damage cleave.
    d.gear.levels.seal = 0;
    d.gear.worn.charm = 'seal';
    d.hp = 200;
    game.load(initial);
    step({ a: offer('sword', 2) });
    assert.deepEqual(world().offerings, blank, 'village spawn is not an altar');
    assert.equal(player('a').gear.levels.sword, 2);
    atField(game, ['d']);
    assert.equal(player('d').place, 'field');
    step({ d: offer('spear') });
    assert.deepEqual(world().offerings, blank);
    assert.equal(player('d').gear.levels.spear, 0);
    game.load(initial);

    walk(ids, 31, 0, -1);
    walk(ids, 10, 1, 0);
    walk(ids, 1, 0, 0);
    for (const id of ids) {
        assert.equal(view(id).walk.nearby, 'altar');
    }
    for (const invalid of [offer('helm'), offer('sword', -1), offer('sword', 6), offer('sword', 0.5)]) {
        assert.equal(game.send('remote', 'a', invalid), false);
    }
    step({ a: offer('sword', 1), c: offer('hammer') });
    assert.deepEqual(world().offerings, blank);
    assert.deepEqual(player('a').gear, a.gear);
    assert.deepEqual(offerings('a'), []);
    const ready = game.save();
    const invalid = structuredClone(ready);
    invalid.match.content.world.offerings.heavy = 'sword';
    assert.equal(game.validate(invalid), false, 'weapon in wrong offering slot');
    for (const [id, item, level, slot] of [
        ['a', 'sword', 2, 'special'],
        ['b', 'greatsword', 0, 'normal'],
        ['c', 'axe', 1, 'normal'],
        ['a', 'hammer', 0, 'heavy'],
        ['d', 'spear', 0, 'special'],
    ]) {
        game.load(ready);
        assert.ok(game.send('remote', id, offer(item, level)));
        step({ [id]: offer(item, level) });
        assert.deepEqual(world().offerings, { ...blank, [slot]: item });
        assert.equal(player(id).gear.levels[item], -1);
        assert.deepEqual(offerings(id), [{ type: 'world-offer', id, item, level, slot }]);
    }
    game.load(ready);
    step({ d: offer('spear') });
    step({ a: offer('sword', 2) });
    assert.equal(world().offerings.special, 'spear');
    assert.equal(player('a').gear.levels.sword, 2, 'occupied special slot cannot consume another item');
    atCastleGate(ready, ['d']);
    game.load(ready);
    const tape = [
        {},
        { d: offer('spear') },
        { c: offer('axe', 1), b: offer('greatsword') },
        { a: offer('hammer') },
        { a: offer('sword', 2) },
        { a: offer('sword', 2) },
    ];
    const history = replay(ready, tape, 'remote');
    for (const source of ['local', 'ai', 'replay']) {
        const other = replay(ready, tape, source);
        other.forEach((snapshots, i) => assert.deepEqual(snapshots, history[i], source + ' diverged at ' + i));
    }
    step(tape[0]);
    step(tape[1]);
    assert.equal(player('d').place, 'castle');
    assert.equal(player('d').gear.levels.spear, 0);
    assert.deepEqual(world().offerings, blank);
    const before = game.save();
    // Roll back a speculative single donor while the boss has already announced
    // a base cleave. A corrected same-tick batch must not change that warning.
    game.control('d', {
        type: 'arrange',
        boss: { state: 'idle', plan: { pattern: 'cleave', forward: 0, side: 0 }, timerMs: 0, x: 560, y: 330 },
        hero: { x: 560, y: 420 },
    });
    step({});
    const guardian = () => view('d').battle.boss;
    assert.equal(guardian().pattern, 'cleave');
    assert.equal(guardian().state, 'windup');
    const windup = game.save();
    step(tape[2]);
    const corrected = game.save(),
        expected = world().offerings.normal;
    game.load(windup);
    const loser = expected === 'axe' ? 'b' : 'c';
    step({ [loser]: tape[2][loser] });
    assert.notEqual(world().offerings.normal, expected);
    game.load(windup);
    step({ b: tape[2].b, c: tape[2].c });
    assert.deepEqual(game.save(), corrected);
    for (let i = 0; i < 75 && guardian().state === 'windup'; i++) {
        assert.equal(guardian().variantId, 0);
        step({});
    }
    assert.equal(guardian().state, 'active');
    assert.equal(guardian().variantId, 0);
    // Let that strike finish. Arrange only the next pattern choice and distance.
    for (let i = 0; i < 100 && guardian().state === 'active'; i++) {
        step({});
    }
    assert.equal(guardian().state, 'recovery');
    game.control('d', {
        type: 'arrange',
        boss: { state: 'idle', plan: { pattern: 'cleave', forward: 0, side: 0 }, timerMs: 0, x: 560, y: 330 },
        hero: { x: 560, y: 420 },
    });
    for (let i = 0; i < 15 && guardian().state !== 'windup'; i++) {
        step({});
    }
    assert.equal(guardian().state, 'windup');
    assert.equal(guardian().pattern, 'cleave');
    assert.equal(guardian().variantId, expected === 'axe' ? 2 : 1);
    game.load(before);
    step(tape[2]);
    const draws = offerings('d');
    assert.equal(draws.length, 1);
    const normal = draws[0].item;
    assert.equal(world().offerings.normal, normal);
    for (const [id, item, level] of [
        ['b', 'greatsword', 0],
        ['c', 'axe', 1],
    ]) {
        assert.equal(player(id).gear.levels[item], item === normal ? -1 : level);
        assert.equal(
            player(id).weapon,
            item === normal ? UNARMED : initial.match.content.world.players[ids.indexOf(id)].weapon,
        );
    }
    step(tape[3]);
    assert.equal(player('a').weapon, 0, 'a stored hammer must not unequip the sword');
    assert.equal(player('a').gear.levels.hammer, -1);
    step(tape[4]);
    const full = { normal, heavy: 'hammer', special: 'sword' };
    assert.deepEqual(world().offerings, full);
    assert.deepEqual(view('d').battle.offerings, full);
    for (const id of ids) {
        assert.deepEqual(view(id).arena.offerings, full);
        assert.deepEqual(offerings(id), [{ type: 'world-offer', id: 'a', item: 'sword', level: 2, slot: 'special' }]);
    }
    assert.equal(player('a').weapon, UNARMED);
    assert.equal(player('a').gear.levels.sword, -1);
    step(tape[5]);
    assert.deepEqual(offerings('a'), []);
    const after = game.save();
    assert.ok(game.validate(after));
    const stale = structuredClone(after);
    stale.match.slots[3].actor.battle.offerings.special = null;
    assert.equal(game.validate(stale), false, 'castle and world disagree about the altar');
    game.load(before);
    assert.deepEqual(view('d').battle.offerings, blank);
    for (const commands of tape.slice(2)) {
        step(commands);
    }
    assert.deepEqual(game.save(), after, 'rollback must not duplicate charges');
    assert.deepEqual(
        ids.map(view),
        history.at(-1),
        'different delivery order must preserve the winner of a contested slot',
    );

    game.control('d', { type: 'leave' });
    atCastleGate(game, ['a']);
    step({});
    assert.deepEqual(view().battle.offerings, full, 'the donor must face the same attacks');
    game.control('a', {
        type: 'arrange',
        hero: { x: 560, y: 450, hp: 1 },
        boss: {
            x: 560,
            y: 360,
            state: 'active',
            pattern: 'smash',
            targetX: 560,
            targetY: 450,
            timerMs: 900,
            durationMs: 1000,
        },
    });
    game.step();
    assert.equal(view().state, 'dead');
    step({ a: { type: 'respawn' } });
    assert.equal(view().lifeId, 2);
    assert.deepEqual(world().offerings, full);
    atCastleGate(game, ['a']);
    step({});
    assert.deepEqual(view().battle.offerings, full);

    game.load(after);
    walk(['a'], 20, -1, 0);
    walk(['a'], 1, 0, 0);
    assert.equal(view().walk.nearby, 'smith');
    step({ a: { type: 'world', intent: 'forge', item: 'sword', level: -1 } });
    assert.equal(player('a').gear.levels.sword, 0);
    assert.equal(player('a').bag.fang, 0);
    assert.deepEqual(world().offerings, full);
    const next = create('local');
    try {
        assert.deepEqual(next.summary().world.offerings, blank);
    } finally {
        next.close();
    }
    console.log(
        'Offerings: altar access, contested slots, inventory, active challenge, respawn, recrafting and replay passed.',
    );
} finally {
    game.close();
}
