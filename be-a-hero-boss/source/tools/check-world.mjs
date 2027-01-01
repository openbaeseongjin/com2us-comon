import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three';
import { VillagePeers } from '../src/view/village-peers.js';
import { isolatedObstacle } from './fixtures/obstacle.mjs';
import { createMatch } from '../src/sim/match.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { soloSeats } from '../src/session/roster.js';
import {
    villageToField,
    villageGate,
    castleGate,
    regionAt,
    fieldLayout,
    clampField,
    hasLine,
} from '../src/sim/world-map.js';
import { atCastleGate } from './fixtures/castle.mjs';
import { castleStep, villageStep } from '../src/sim/field-route.js';
const ids = ['a', 'b', 'c', 'd'];
const match = createMatch({ matchId: 'world-walk', ids });
const frame = (actions) => match.stepInputs(new Map(Object.entries(actions).map(([id, value]) => [id, [value]])));
const view = () => match.summary().world;
const me = () => view().players[0];
const act = (intent, params = {}) => ({ type: 'world', intent, ...params });
const gate = act('enter', { region: 'forest' });
const go = (x, y) => ({ type: 'move', x, y });
const input = (moveX, moveY) => ({ type: 'input', value: { moveX, moveY } });
function checkCastleGate() {
    const game = createMatch({ matchId: 'draw', ids });
    const step = (a = input(0, 0), b = input(0, 0)) =>
        game.stepInputs(
            new Map([
                ['a', [a]],
                ['b', [b]],
            ]),
        );
    try {
        assert.equal(game.accepts({ type: 'challenge' }), false, 'no direct village challenge');
        for (const type of ['start', 'confirm']) {
            game.host('a', { type });
            assert.equal(game.summary().challenge, null);
            assert.equal(game.snapshot('a').snapshot.state, 'title');
        }
        const village = game.save();
        for (const flag of ['blockTravel', 'attackPressed', 'dodge', 'jump']) {
            game.load(village);
            atCastleGate(game, ['a']);
            step({ type: 'input', value: { [flag]: true } });
            assert.equal(game.summary().challenge, null, flag + ' cannot complete a gate request');
            assert.equal(game.summary().world.players[0].waitMs, 0);
        }
        game.load(village);
        for (let i = 0; i < 12; i++) {
            game.stepInputs(new Map());
        }
        const stale = atCastleGate(game.save(), ['a']);
        stale.content.world.players[0].lastInput = 0;
        game.load(stale);
        game.stepInputs(new Map());
        assert.equal(game.summary().challenge, null, 'expired inputs cannot complete admission');
        game.load(village);
        atCastleGate(game, ['a', 'b'], 0);
        for (let i = 0; i < 5; i++) {
            step();
        }
        assert.equal(game.summary().challenge, null);
        const before = game.save();
        step();
        const first = game.summary().challenge.playerId;
        const loser = first === 'a' ? 'b' : 'a';
        const after = game.save();
        game.load(before);
        step();
        assert.deepEqual(game.save(), after, 'simultaneous gate draw must replay exactly');
        const others = game.summary().world.players;
        assert.equal(others.find((p) => p.id === loser).place, 'field');
        assert.equal(game.snapshot(first).snapshot.state, 'playing');
        assert.ok(game.snapshot(loser).snapshot.events.some((e) => e.type === 'world-busy' && e.id === loser));
        // Leaving the field as a shadow must not re-arm a spent gate request.
        const join = { type: 'shadow', intent: 'join', challengeId: game.summary().challenge.id };
        game.stepInputs(new Map([[loser, [join]]]));
        assert.equal(game.summary().world.players.find((p) => p.id === loser).place, 'shadow');
        game.host(first, { type: 'leave' });
        for (let i = 0; i < 8; i++) {
            step();
        }
        assert.equal(game.summary().world.players.find((p) => p.id === loser).place, 'field');
        assert.equal(game.summary().challenge, null, 'returning from a shadow does not request admission');
        game.load(after);
        game.host(first, { type: 'leave' });
        for (let i = 0; i < 7; i++) {
            step();
        }
        assert.equal(game.summary().challenge, null, 'no queued admission');
        game.stepInputs(new Map([[loser, [input(1, 0)]]]));
        for (let i = 0; i < 6; i++) {
            step();
        }
        assert.equal(game.summary().challenge.playerId, loser);
        game.load(before);
        step(input(0, 0), input(1, 0));
        assert.equal(game.summary().challenge.playerId, 'a');
        for (let i = 0; i < 6; i++) {
            step();
        }
        assert.ok(game.snapshot('b').snapshot.events.some((e) => e.type === 'world-busy' && e.id === 'b'));
    } finally {
        game.close();
    }
}
checkCastleGate();
function walkToGate() {
    for (let i = 0; i < 60 && me().place === 'village'; i++) {
        frame({ a: go(0, -1) });
    }
    assert.equal(me().place, 'field');
    assert.equal(match.summary().challenge, null);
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
    for (let i = 0; i < 20; i++) {
        frame({ d: go(0, 1) });
    }
    assert.equal(view().players[3].place, 'village', 'old south exit is closed');
    assert.equal(me().place, 'village');
    walkToGate();
    const { seed } = view().hunt;
    assert.equal(me().region, regionAt(me().battle.hero.x, me().battle.hero.y, seed));
    const { spawns } = fieldLayout(seed);
    // A subpixel round-trip through the physics engine must preserve both ends of the exit.
    const arrival = match.save();
    for (const x of [380, 740]) {
        const field = villageToField({ x, y: 61, angle: Math.PI / 2 }, seed);
        warp(field.x, field.y);
        for (let t = 0; t < 4 && me().place === 'field'; t++) {
            frame({ a: input(Math.cos(field.angle), Math.sin(field.angle)) });
        }
        assert.equal(me().place, 'village');
        const walk = match.snapshot('a').snapshot.walk;
        assert.ok(Math.abs(walk.x - x) < 0.1);
        assert.equal(walk.y, 83);
        match.load(arrival);
    }
    assert.equal(view().hunt.monsters.length, spawns.length);
    for (let i = 0; i < 10 && me().place === 'field'; i++) {
        frame({ a: { type: 'input', value: villageStep(me().battle.hero, seed) } });
    }
    assert.equal(me().place, 'village');
    walkToGate();
    // The same generated tree is used for collision and vision.
    const wall = isolatedObstacle(seed);
    const from = { x: wall.left - 50, y: wall.y },
        to = { x: wall.right + 50, y: from.y };
    assert.equal(hasLine(from, to, seed), false);
    warp(from.x, from.y);
    for (let i = 0; i < 10; i++) {
        frame({ a: input(1, 0) });
    }
    assert.ok(me().battle.hero.x > from.x && me().battle.hero.x < wall.left);
    for (const x of [villageGate(seed), castleGate(seed), ...spawns]) {
        const body = { ...x, radius: 20 };
        clampField(body, seed);
        assert.equal(body.x, x.x, x.id);
        assert.equal(body.y, x.y, x.id);
    }
    // B loses a real boss attempt while A remains in the forest.
    atCastleGate(match, ['b']);
    frame({});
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
    // Complete the journey from the field entrance without teleporting or granting gear.
    let arrivalHP;
    for (let i = 0; i < 9000; i++) {
        const player = me();
        if (player.place !== 'field') {
            break;
        }
        arrivalHP = player.battle.hero.hp;
        frame({ a: { type: 'input', value: castleStep(player, seed) } });
    }
    assert.equal(me().place, 'castle');
    const { hero } = match.snapshot('a').snapshot.battle;
    assert.ok(arrivalHP > 0 && arrivalHP <= 76);
    assert.equal(hero.hp, arrivalHP, 'entry preserves any damage taken on the road');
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
    advance(go(0, -1), 46);
    for (let i = 0; i < 100 && trip.summary().world.players[1].place === 'village'; i++) {
        advance(input(0, 0), 1);
    }
    const before = trip.save();
    const otherPlayers = () => trip.summary().world.players.slice(1);
    for (let i = 0; i < 6 && trip.summary().world.players[0].place === 'field'; i++) {
        const { players, hunt } = trip.summary().world;
        advance({ type: 'input', value: villageStep(players[0].battle.hero, hunt.seed) }, 1);
    }
    const steps = trip.tick - before.match.tick;
    const arrived = trip.summary();
    const event = trip.snapshot('local').snapshot.events.find((e) => e.type === 'world-return');
    trip.load(before);
    advance(input(0, -1), steps);
    assert.equal(trip.summary().world.players[0].place, 'field');
    const expected = otherPlayers();
    assert.deepEqual(arrived.world.players.slice(1), expected, 'returning must not move or reset another hunter');
    assert.equal(expected[0].place, 'field');
    assert.deepEqual(
        arrived.players.map((p) => p.seat),
        [1, 3, 4],
    );
    trip.load(before);
    for (let t = 0; t < steps; t++) {
        const { players, hunt } = trip.summary().world;
        advance({ type: 'input', value: villageStep(players[0].battle.hero, hunt.seed) }, 1);
    }
    assert.deepEqual(trip.summary(), arrived, 'replaying return must reproduce the village state');
    assert.ok(event);
    assert.ok(Math.abs(arrived.players[0].x - 560) < 1);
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
    atCastleGate(demo, ['local']);
    for (let i = 0; i < 900; i++) {
        demo.step();
        if (
            i % 5 === 0 &&
            demo
                .summary()
                .world.players.slice(1)
                .some((p) => p.bag.fang + p.bag.shard + p.bag.heart > 0)
        ) {
            break;
        }
    }
    const w = demo.summary().world;
    assert.ok(w.players.slice(1).some((p) => p.bag.fang + p.bag.shard + p.bag.heart > 0));
    assert.ok(Object.values(w.hunt.regions).some((r) => r.level > 1));
} finally {
    demo.close();
}
console.log('World: generated paths, gates, stable layout after death, stat carry and background hunts passed.');
