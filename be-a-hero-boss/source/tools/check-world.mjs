import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';
import { VillagePeers } from '../src/view/village-peers.js';
import { EXITS } from '../src/sim/village.js';
import { createMatch } from '../src/sim/match.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { soloSeats } from '../src/session/roster.js';
import { GATES, fieldLayout, clampField, hasLine } from '../src/sim/world-map.js';
import { toward, waypoint } from '../src/sim/field-route.js';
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
    const { seed } = view().hunt;
    const { walls, spawns } = fieldLayout(seed);
    assert.equal(view().hunt.monsters.length, spawns.length);
    // Walk from one exit to the other, no portal or map reload.
    const destination = { x: GATES[1].x, y: GATES[1].y - 100 };
    for (let i = 0; i < 360; i++) {
        const hero = me().battle.hero;
        if (Math.hypot(hero.x - destination.x, hero.y - destination.y) < 15) {
            break;
        }
        frame({ a: { type: 'input', value: toward(hero, waypoint(hero, destination, seed)) } });
    }
    assert.equal(me().region, 'ruins');
    assert.ok(Math.abs(me().battle.hero.x - destination.x) < 15);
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
    // The same generated wall is used for collision and vision.
    const wall = walls.find((w) => w.kind === 'ridge');
    const from = { x: wall.x - 50, y: wall.y + wall.h / 2 },
        to = { x: wall.x + wall.w + 50, y: from.y };
    assert.equal(hasLine(from, to, seed), false);
    warp(from.x, from.y);
    for (let i = 0; i < 10; i++) {
        frame({ a: input(1, 0) });
    }
    assert.ok(me().battle.hero.x > from.x && me().battle.hero.x < wall.x);
    for (const x of [...GATES, ...spawns]) {
        const body = { ...x, radius: 20 };
        clampField(body, seed);
        assert.equal(body.x, x.x, x.id);
        assert.equal(body.y, x.y, x.id);
    }
    assert.ok(walls.every((w) => w.kind !== 'seal'));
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
    assert.equal(match.snapshot('b').snapshot.state, 'dead');
    frame({ b: { type: 'respawn' } });
    assert.equal(view().players[1].place, 'village');
    assert.equal(view().hunt.seed, seed);
    assert.equal(hasLine(from, to, seed), false);
    assert.equal(me().place, 'field');
    const before = match.life('a');
    fixture((w) => {
        w.players[0].battle.hero.hp = 0;
        w.players[0].bag.fang = 4;
    });
    frame({});
    assert.equal(me().bag.fang, 0);
    assert.equal(match.life('a'), before + 1);
    assert.equal(me().place, 'village');
    assert.equal(view().hunt.seed, seed);
    assert.ok(!('open' in view()));
    walkToGate();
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
    assert.equal(hero.power, 0, 'death and unspent materials do not grant attack power');
    assert.equal(view().hunt.monsters.length, spawns.length);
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
console.log('World: generated paths, gates, stable layout after death, stat carry and background hunts passed.');
