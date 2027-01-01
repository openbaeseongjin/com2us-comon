import { atField } from './fixtures/castle.mjs';
import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { STEP_MS } from '../src/sim/frame.js';
import { UNARMED, createGear } from '../src/sim/gear.js';

const ids = ['a', 'b', 'c', 'd'];
const attack = { type: 'input', value: { aimBoss: true, attackPressed: true } };
const choose = { type: 'world', intent: 'choose', option: 'shortcut' };
const frames = [{}, { c: attack }, { a: { type: 'move', x: 0, y: 1 } }];
const host = (source, decide) =>
    createSessionHost({
        matchId: 'death-restart',
        seats: ids.map((id) => ({ id, source })),
        decide,
    });
const game = host('local');
const world = () => game.summary().world;
const views = (session) => ids.map((id) => session.snapshot(id).snapshot);
const frame = (actions = {}) => {
    for (const [id, action] of Object.entries(actions)) {
        assert.ok(game.send('local', id, action));
    }
    game.step();
};

function verifyInputs(start, trace, tape = frames) {
    for (const source of ['remote', 'ai', 'replay']) {
        const peer = host(source, (tick, seat) => tape[tick - start.match.tick]?.[ids[seat]]);
        try {
            peer.load({ ...start, streams: start.streams.map((stream) => ({ ...stream, source })) });
            for (const [i, actions] of tape.entries()) {
                if (source !== 'ai') {
                    for (const [id, action] of Object.entries(actions)) {
                        assert.ok(peer.send(source, id, action));
                    }
                }
                peer.step();
                assert.deepEqual(views(peer), trace[i], source + ' diverged at tick ' + peer.tick);
            }
        } finally {
            peer.close();
        }
    }
}

try {
    assert.equal(game.send('local', 'a', choose), false);
    assert.equal(game.send('local', 'a', { type: 'world', intent: 'interact' }), false);
    atField(game, ids);
    const start = game.save();
    const { players, hunt } = start.match.content.world;
    assert.ok(players.every((p) => p.place === 'field'));
    // A level clearing keeps this first-contact drop test independent of hillside reach.
    const wolf = hunt.monsters[12];
    assert.equal(wolf.kind, 'wolf');
    wolf.hp = 1;
    Object.assign(players[2].battle.hero, { x: wolf.x, y: wolf.y + 72 });
    players[0].bag.fang = 7;
    players[0].gear.levels.sword = 1;
    players[0].battle.hero.hp = players[1].battle.hero.hp = 0;
    game.load(start);
    frame({ c: attack });
    assert.deepEqual(
        world().hunt.drops.map((d) => d.item),
        ['fang', 'fang'],
    );

    game.load(start);
    const trace = frames.map((actions) => {
        frame(actions);
        return views(game);
    });
    for (const view of trace[0]) {
        const world = view.content.world;
        assert.equal(world.hunt.seed, hunt.seed);
        assert.equal('open' in world, false);
        assert.equal(view.events.filter((e) => e.type === 'world-fall').length, 2);
        assert.equal(view.events.filter((e) => e.type === 'world-return').length, 2);
        assert.ok(!view.events.some((e) => e.type === 'world-unlock'));
        for (const p of world.players.slice(0, 2)) {
            assert.equal(p.place, 'village');
            assert.equal(p.weapon, UNARMED);
            assert.equal(p.hp, 100);
            assert.deepEqual(p.gear, createGear());
            assert.deepEqual(p.bag, { fang: 0, shard: 0, heart: 0 });
            assert.equal('pending' in p, false);
        }
    }
    assert.equal(trace[0][0].lifeId, 2);
    assert.equal(trace[0][1].lifeId, 2);
    assert.equal(trace[0][2].lifeId, 1);
    assert.ok(trace[2][0].walk.walk > 0, 'new life can move without choosing a reward');
    assert.deepEqual(
        world().hunt.drops.map((d) => d.item),
        ['fang', 'fang'],
    );
    verifyInputs(start, trace);
    const scattered = game.save();
    const invalid = structuredClone(scattered);
    invalid.match.content.world.hunt.drops[0].item = 'soul';
    assert.equal(game.validate(invalid), false);
    const [, , killer, rival] = scattered.match.content.world.players;
    const [fang] = scattered.match.content.world.hunt.drops;
    assert.equal(fang.owner, killer.id);
    Object.assign(killer.battle.hero, { x: wolf.x, y: wolf.y + 175 });
    Object.assign(rival.battle.hero, { x: fang.targetX, y: fang.targetY });
    game.load(scattered);
    while ((game.tick + 1 - fang.born) * STEP_MS < 500) {
        frame();
    }
    assert.equal(world().players[3].bag.fang, 0);
    const beforeClaim = game.save();
    frame();
    assert.ok(world().players[3].bag.fang > 0);
    assert.equal(world().players[2].bag.fang, 0);
    const claimed = views(game);
    verifyInputs(beforeClaim, [claimed], [{}]);
    game.load(beforeClaim);
    assert.equal(world().players[3].bag.fang, 0);
    frame();
    assert.deepEqual(views(game), claimed);
    game.load(start);
    frame();
    frame();
    assert.equal(world().hunt.drops.length, 0, 'rewinding without the killing blow removes the drop');
    console.log(
        'Field restart: simultaneous deaths, immediate movement, ordinary loot, input parity and rollback passed.',
    );
} finally {
    game.close();
}
