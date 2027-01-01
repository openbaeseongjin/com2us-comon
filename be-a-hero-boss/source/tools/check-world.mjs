import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';
import { VillagePeers } from '../src/view/village-peers.js';
import { EXITS } from '../src/sim/village.js';
import { createMatch } from '../src/sim/match.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { soloSeats } from '../src/session/roster.js';
import { CHEST, GATES, WALLS, SPAWNS, clampField, hasLine } from '../src/sim/world-map.js';
const ids = ['a', 'b', 'c', 'd'];
const match = createMatch({ matchId: 'world-walk', ids });
const frame = (actions) => match.stepInputs(new Map(Object.entries(actions).map(([id, value]) => [id, [value]])));
const view = () => match.summary().world;
const me = () => view().players[0];
const act = (intent, params = {}) => ({ type: 'world', intent, ...params });
const gate = act('enter', { region: 'forest' });
const go = (x, y) => ({ type: 'move', x, y });
function checkNorthGate() {
    const game = createMatch({ matchId: 'draw', ids });
    const walk = (n, x, y) => {
        for (let i = 0; i < n; i++) {
            game.stepInputs(new Map(['a', 'b'].map((id) => [id, [go(x, y)]])));
        }
    };
    try {
        walk(10, 1, 0);
        walk(40, 0, -1);
        walk(10, -1, 0);
        walk(5, 0, 0);
        assert.equal(game.summary().challenge, null);
        const before = game.save();
        const request = { type: 'challenge' };
        for (const extra of [[], [request, request]]) {
            game.load(before);
            game.stepInputs(
                new Map([
                    ['a', [go(0, 0), ...extra]],
                    ['b', [go(0, 0)]],
                ]),
            );
            assert.equal(game.summary().challenge.playerId, 'b');
            for (const id of ['a', 'b']) {
                const view = game.snapshot(id).snapshot;
                assert.equal(view.state, id === 'b' ? 'playing' : 'title');
                assert.deepEqual(
                    view.events.filter((event) => event.id === id),
                    [{ type: id === 'b' ? 'world-boss' : 'world-busy', id }],
                );
            }
        }
        game.host('b', { type: 'leave' });
        walk(7, 0, 0);
        assert.equal(game.summary().challenge, null);
        walk(1, 1, 0);
        walk(6, 0, 0);
        assert.equal(game.summary().challenge.playerId, 'a');
        game.load(before);
        game.stepInputs(
            new Map([
                ['a', [go(0, 0)]],
                ['b', [go(1, 0)]],
            ]),
        );
        game.stepInputs(new Map([['b', [request]]]));
        assert.equal(game.summary().challenge.playerId, 'a');
        assert.deepEqual(game.snapshot('b').snapshot.events, [{ type: 'world-busy', id: 'b' }]);
    } finally {
        game.close();
    }
}
checkNorthGate();
const input = (moveX, moveY) => ({ type: 'input', value: { moveX, moveY } });
function walkToGate() {
    for (let i = 0; i < 16; i++) {
        frame({ a: go(0, -1) });
    }
    for (let i = 0; i < 37; i++) {
        frame({ a: go(1, 0) });
    }
    assert.equal(match.snapshot('a').snapshot.walk.nearby, 'hunt');
    for (let i = 0; i < 5; i++) {
        frame({ a: go(0, 0) });
    }
    assert.equal(me().place, 'village');
    assert.equal(me().waitMs, 250);
    const partial = match.save();
    frame({ a: go(1, 0) });
    assert.equal(me().waitMs, 0);
    for (let i = 0; i < 5; i++) {
        frame({ a: go(0, 0) });
    }
    assert.equal(me().place, 'village');
    match.load(partial);
    frame({ a: go(0, 0) });
    assert.equal(me().place, 'field');
    for (let i = 0; i < 10; i++) {
        frame({ a: input(0, 0) });
    }
    assert.equal(me().place, 'field', 'arrival must not bounce back');
}
const fixture = (change) => {
    const state = match.save();
    change(state.content.world, state.slots);
    match.load(state);
};
function warp(x, y) {
    fixture((world) => Object.assign(world.players[0].battle.hero, { x, y }));
}
try {
    assert.equal(
        match.receive('a', { matchId: 'world-walk', lifeId: 1, seq: 1, action: gate }),
        false,
        'no menu travel',
    );
    for (let i = 0; i < 10; i++) {
        frame({ d: go(0, 1) });
    }
    for (let i = 0; i < 7; i++) {
        frame({ d: { ...go(0, 0), blockTravel: true } });
    }
    assert.equal(view().players[3].place, 'village');
    for (let i = 0; i < 6; i++) {
        frame({ d: go(0, 0) });
    }
    assert.equal(view().players[3].region, 'ruins');
    assert.equal(me().place, 'village', 'must reach a real gate');
    walkToGate();
    assert.equal(me().region, 'forest');
    assert.equal(view().hunt.monsters.length, SPAWNS.length);
    // Walk from one exit to the other, no portal or map reload.
    for (let i = 0; i < 140 && me().battle.hero.x < 1660; i++) {
        frame({ a: input(1, 0) });
    }
    assert.equal(me().region, 'ruins');
    assert.ok(me().battle.hero.x > 1650);
    for (let i = 0; i < 12; i++) {
        frame({ a: input(0, 1) });
    }
    assert.equal(me().place, 'field');
    for (let i = 0; i < 5; i++) {
        frame({ a: input(0, 0) });
    }
    assert.equal(me().place, 'field');
    frame({ a: input(0, 0) });
    assert.equal(me().place, 'village');
    walkToGate();
    // The same central wall is used for collision, vision and opening the route.
    const from = { x: 1010, y: 800 },
        to = { x: 1220, y: 800 };
    assert.equal(hasLine(from, to, view().open), false);
    warp(from.x, from.y);
    for (let i = 0; i < 10; i++) {
        frame({ a: input(1, 0) });
    }
    assert.ok(me().battle.hero.x < 1060);
    for (const x of [...GATES, ...SPAWNS, CHEST]) {
        const body = { ...x, radius: 20 };
        clampField(body, view().open);
        assert.equal(body.x, x.x, x.id);
        assert.equal(body.y, x.y, x.id);
    }
    assert.ok(WALLS.some((w) => w.kind === 'seal'));
    // B loses a real boss attempt while A remains in the forest.
    frame({ b: { type: 'challenge' } });
    match.host('b', {
        type: 'arrange',
        hero: { x: 560, y: 450, hp: 1 },
        boss: {
            x: 560,
            y: 360,
            angle: Math.PI / 2,
            state: 'active',
            pattern: 'cleave',
            // Begin inside the live sweep, where the physical blade reaches the fixture.
            timerMs: 900,
            durationMs: 1000,
        },
    });
    frame({});
    assert.equal(view().players[1].pending, true);
    frame({ b: { type: 'respawn' } });
    frame({ b: act('choose', { option: 'shortcut' }) });
    assert.ok(view().open.shortcut);
    assert.equal(hasLine(from, to, view().open), true);
    for (let i = 0; i < 20; i++) {
        frame({ a: input(1, 0) });
    }
    assert.equal(me().region, 'ruins');
    const before = match.life('a');
    fixture((w) => {
        w.players[0].battle.hero.hp = 0;
        w.players[0].bag.fang = 4;
    });
    frame({});
    assert.ok(me().pending);
    assert.equal(me().bag.fang, 0);
    frame({ a: act('choose', { option: 'treasure' }) });
    assert.equal(match.life('a'), before + 1);
    assert.equal(me().place, 'village');
    assert.ok(view().open.treasure);
    walkToGate();
    warp(CHEST.x, CHEST.y);
    frame({ a: act('interact') });
    assert.ok(view().open.claimed);
    assert.equal(me().blessing, 14);
    fixture((w) => {
        w.players[0].battle.hero.hp = 76;
        w.players[0].bag.fang = 2;
    });
    warp(GATES[0].x, GATES[0].y);
    for (let i = 0; i < 6; i++) {
        frame({ a: input(0, 0) });
    }
    frame({ a: { type: 'challenge' } });
    const { hero } = match.snapshot('a').snapshot.battle;
    assert.equal(hero.hp, 76);
    assert.equal(hero.power, 14, 'unspent materials do not add to the treasure bonus');
    assert.equal(view().hunt.monsters.length, SPAWNS.length);
} finally {
    match.close();
}
// Render one skinned point per cloak to check the real actor pool without a GPU.
function villageRenderer() {
    const source = JSON.parse(gunzipSync(readFileSync(new URL('../assets/models.json.gz', import.meta.url)))).rigs.hero;
    const cloakMaterials = ids.map(() => new THREE.MeshBasicMaterial());
    const geometry = new THREE.BufferGeometry()
        .setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3))
        .setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0], 4))
        .setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0], 4));
    const group = new THREE.SkinnedMesh(geometry, cloakMaterials[0]);
    const root = new THREE.Group();
    const peers = new VillagePeers({ hero: { source, rig: { sole: 0.05 }, group, cloakMaterials } }, root);
    return (players, reenter = false) => {
        if (reenter) {
            peers.sleep();
        }
        const [local, ...others] = players;
        peers.update(0.05, others, local, local.seat);
        const visible = [];
        root.traverseVisible((node) => {
            if (node.isSkinnedMesh) {
                visible.push(cloakMaterials.indexOf(node.material));
            }
        });
        return visible;
    };
}
// This renderer fixture deliberately leaves two seats in the village to test
// a partial roster and stable colors. The real all-AI opening is checked
// separately in check-competition.mjs.
let waitingPeersDepart = false;
const trip = createSessionHost({
    matchId: 'separate-travel',
    seats: soloSeats('local'),
    decide(tick, seat, read, state) {
        return seat > 1 && !waitingPeersDepart ? null : defaultDecisions(tick, seat, read, state);
    },
});
try {
    const render = villageRenderer();
    const advance = (action, n) => {
        for (let i = 0; i < n; i++) {
            assert.ok(trip.send('local', 'local', action));
            trip.step();
        }
    };
    assert.deepEqual(render(trip.summary().players), [1, 2, 3]);
    advance(go(0, -1), 16);
    advance(go(1, 0), 37);
    advance(go(0, 0), 6);
    advance(input(0, 0), 69);
    advance(input(0, 1), 10);
    const before = trip.save();
    const otherPlayers = () => trip.summary().world.players.slice(1);
    advance(input(0, -1), 6);
    assert.equal(trip.summary().world.players[0].place, 'field');
    const expected = otherPlayers();
    trip.load(before);
    advance(input(0, 0), 6);
    const arrived = trip.summary();
    assert.deepEqual(otherPlayers(), expected, 'returning must not move or reset another hunter');
    assert.equal(expected[0].place, 'field');
    assert.deepEqual(
        arrived.players.map((p) => p.seat),
        [1, 3, 4],
    );
    const event = trip.snapshot('local').snapshot.events.find((e) => e.type === 'world-return');
    assert.equal(event.region, 'forest');
    assert.equal(arrived.players[0].x, EXITS.find((exit) => exit.region === event.region).arrival.x);
    assert.deepEqual(render(arrived.players, true), [2, 3], 'the absent hunter keeps their cloak');
    waitingPeersDepart = true;
    // A faster hunter may already be back at the forge by a fixed tick.
    for (let i = 0; i < 180 && trip.summary().players.length > 1; i++) {
        advance(go(0, 0), 1);
    }
    assert.equal(trip.summary().players.length, 1);
    assert.deepEqual(render(trip.summary().players), [], 'no stale actors after the last peer leaves');
} finally {
    trip.close();
}
const demo = createSessionHost({ matchId: 'solo', seats: soloSeats('local') });
try {
    demo.send('local', 'local', { type: 'challenge' });
    for (let i = 0; i < 390; i++) {
        demo.step();
    }
    const w = demo.summary().world;
    assert.ok(w.players.slice(1).some((p) => p.bag.fang + p.bag.shard + p.bag.heart > 0));
    assert.ok(Object.values(w.hunt.regions).some((r) => r.level > 1));
} finally {
    demo.close();
}
console.log('World: loop, gates, shared seals, new life, treasure, stat carry and background hunts passed.');
