import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { STEP_MS } from '../src/sim/frame.js';
import { createRoute } from './growth/route.mjs';
import { UNARMED, gearStats } from '../src/sim/gear.js';

const ids = ['a', 'b', 'c', 'd'];
const attack = { type: 'input', value: { aimBoss: true, attackPressed: true } };
const choose = { type: 'world', intent: 'choose', option: 'shortcut' };
const frames = [{}, { c: attack }, { a: choose }];
const host = (source, decide) =>
    createSessionHost({
        matchId: 'death-material',
        seats: ids.map((id) => ({ id, source })),
        decide,
    });
const game = host('local');
const world = () => game.summary().world;
const views = (session) => ids.map((id) => session.snapshot(id).snapshot);
const unlocks = (view) => view.events.filter((e) => e.type === 'world-unlock' && e.option === 'soul');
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

// Play a whole life and the next one using movement and actions alone.
function restartAndForge() {
    const north = createRoute('bare');
    const hunt = createRoute('wolfStone');
    const session = host('local');
    let collected = false;
    try {
        while (session.tick < 1200) {
            const view = session.snapshot('a').snapshot;
            const { open, players } = view.content.world;
            const player = players[0];
            if (view.events.some((e) => e.type === 'hunt-pickup' && e.item === 'soul' && e.id === 'a')) {
                collected = true;
            }
            if (player.gear.worn.soul === 'wolfStone') {
                assert.ok(collected && open.shortcut);
                assert.equal(player.bag.soul, 0);
                assert.equal(gearStats(player).guard, 3);
                return;
            }
            if (player.place !== 'castle') {
                const act = open.soul ? hunt : north;
                assert.ok(session.send('local', 'a', act(view, player)));
            }
            session.step();
        }
        assert.fail('New hero did not forge the wolf stone after dying in the castle');
    } finally {
        session.close();
    }
}

try {
    restartAndForge();
    assert.equal(world().open.soul, false);
    assert.equal(game.send('local', 'a', { ...choose, option: 'soul' }), false);
    for (let t = 0; t < 16; t++) {
        const move = { type: 'move', x: 0, y: t < 10 ? 1 : 0 };
        frame({ a: move, b: move, c: move, d: move });
    }
    const start = game.save();
    const { players, hunt } = start.match.content.world;
    assert.ok(players.every((p) => p.place === 'field'));
    const wolf = hunt.monsters.find((m) => m.kind === 'wolf');
    wolf.hp = 1;
    Object.assign(players[2].battle.hero, { x: wolf.x, y: wolf.y + 72 });
    const locked = structuredClone(start);
    locked.match.content.world.hunt.regions.forest.level = 6;
    locked.match.content.world.hunt.monsters.find((m) => m.kind === 'wolf').level = 6;
    game.load(locked);
    frame({ c: attack });
    assert.ok(world().hunt.drops.length >= 2);
    assert.ok(
        world().hunt.drops.every((d) => d.item === 'fang'),
        'level alone cannot unlock souls',
    );

    // A kill resolved on the death tick still uses the previous drop table.
    players[0].battle.hero.hp = players[1].battle.hero.hp = 0;
    game.load(start);
    frame({ c: attack });
    assert.ok(world().open.soul);
    assert.deepEqual(
        world().hunt.drops.map((d) => d.item),
        ['fang', 'fang'],
    );

    game.load(start);
    assert.equal(world().open.soul, false);
    const trace = frames.map((actions) => {
        frame(actions);
        return views(game);
    });
    for (const view of trace[0]) {
        assert.equal(unlocks(view).length, 1, 'two deaths unlock once for all four seats');
        assert.equal(view.content.world.open.soul, true);
        assert.equal(view.content.world.players[0].pending, true);
    }
    assert.equal(world().open.shortcut, true);
    assert.equal(world().players[0].weapon, UNARMED);
    assert.equal(world().players[0].place, 'village');
    assert.deepEqual(
        world()
            .hunt.drops.map((d) => d.item)
            .sort(),
        ['fang', 'fang', 'soul'],
    );
    verifyInputs(start, trace);

    const scattered = game.save();
    const invalid = structuredClone(scattered);
    invalid.match.content.world.open.soul = false;
    assert.equal(game.validate(invalid), false);
    const [, , killer, rival] = scattered.match.content.world.players;
    const soul = scattered.match.content.world.hunt.drops.find((d) => d.item === 'soul');
    assert.equal(soul.owner, killer.id);
    Object.assign(killer.battle.hero, { x: wolf.x, y: wolf.y + 175 });
    Object.assign(rival.battle.hero, { x: soul.targetX, y: soul.targetY });
    game.load(scattered);
    while ((game.tick + 1 - soul.born) * STEP_MS < 500) {
        frame();
    }
    assert.equal(world().players[3].bag.soul, 0);
    const beforeClaim = game.save();
    frame();
    assert.equal(world().players[3].bag.soul, 1);
    assert.equal(world().players[2].bag.soul, 0);
    const claimed = views(game);
    verifyInputs(beforeClaim, [claimed], [{}]);
    game.load(beforeClaim);
    assert.equal(world().players[3].bag.soul, 0);
    frame();
    assert.deepEqual(views(game), claimed);
    const second = game.save();
    second.match.content.world.players[3].battle.hero.hp = 0;
    const lockedBag = structuredClone(second);
    lockedBag.match.content.world.open.soul = false;
    assert.equal(game.validate(lockedBag), false);
    game.load(second);
    frame();
    assert.equal(world().players[3].bag.soul, 0);
    assert.equal(world().open.soul, true);
    assert.equal(unlocks(views(game)[0]).length, 0);

    game.load(start);
    frame();
    frame();
    frame({ a: choose });
    assert.equal(world().hunt.drops.length, 0, 'rewinding without the killing blow removes the drop');
    console.log(
        'Death material: field deaths, shared unlock, wolf drops, pickup, restart, parity and rollback passed.',
    );
} finally {
    game.close();
}
