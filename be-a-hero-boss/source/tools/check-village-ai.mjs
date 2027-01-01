import assert from 'node:assert/strict';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { soloSeats } from '../src/session/roster.js';
import { EXITS } from '../src/sim/village.js';
import { shouldReturn, wantedMaterials, wantsChallenge } from '../src/sim/village-ai.js';
import { ITEMS } from '../src/sim/gear.js';
import { atCastleGate } from './fixtures/castle.mjs';
import { castleGate, GATE_WAIT_MS, villageGate, atCastle } from '../src/sim/world-map.js';
import { STEP_MS } from '../src/sim/frame.js';

const seats = soloSeats('player');
// Re-submit the AI's actual inputs through local seats. Include the windup,
// takeoff and landing in the comparison, with the same two-tick input delay.
function compareLeaps() {
    const options = { matchId: 'leap-parity', mapSeed: 4721, inputDelayTicks: 2 };
    const ai = createSessionHost({
        ...options,
        seats,
        decide(tick, seat, read, state) {
            const action = defaultDecisions(tick, seat, read, state);
            if (action) {
                assert.ok(local.send('local', seats[seat].id, action));
            }
            return action;
        },
    });
    const local = createSessionHost({ ...options, seats: seats.map((s) => ({ ...s, source: 'local' })) });
    const launches = new Set(),
        landed = new Set();
    try {
        for (let i = 0; i < 155; i++) {
            ai.step();
            local.step();
            const result = local.snapshot(seats[0].id).snapshot;
            assert.deepEqual(result.content.world.players, ai.snapshot(seats[0].id).snapshot.content.world.players);
            for (const event of result.events) {
                if (event.type === 'leap') {
                    assert.ok(event.power > 0 && event.power < 1);
                    launches.add(event.id);
                }
                if (event.type === 'leapLand') {
                    landed.add(event.id);
                }
            }
        }
        assert.deepEqual(launches, new Set(seats.slice(1).map((s) => s.id)));
        assert.deepEqual(landed, launches);
    } finally {
        ai.close();
        local.close();
    }
}
compareLeaps();
const game = createSessionHost({ matchId: 'smith-roundtrip', seats });
const snapshot = (i) => game.snapshot(seats[i].id).snapshot;
function arrival(state, seat, bag, hp = 100) {
    const p = state.match.content.world.players[seat];
    Object.assign(p.bag, bag);
    p.hp = hp;
    const arrival = EXITS[0].arrival;
    Object.assign(state.match.slots[seat].actor.navigation.at, arrival);
    return p;
}
function preparation() {
    const player = arrival(game.save(), 3, {});
    const late = 1400;
    const view = { challenge: null };
    player.weapon = 0;
    player.gear.levels.sword = 0;
    assert.ok(wantsChallenge(late, 1, view, player));
    assert.ok(!wantsChallenge(late, 2, view, player));
    assert.deepEqual(wantedMaterials(player, 2), ['fang']);
    player.bag.fang = 2;
    assert.ok(shouldReturn(player, 2), 'one wolf funds the helmet after buying a weapon');
    player.bag.fang = 0;
    player.gear.levels.helm = 0;
    player.gear.worn.head = 'helm';
    assert.ok(wantsChallenge(late, 2, view, player));
    assert.ok(!wantsChallenge(late, 3, view, player));
    assert.deepEqual(wantedMaterials(player, 3), ['shard']);
    player.bag.shard = 2;
    assert.ok(shouldReturn(player, 3));
    player.bag.shard = 0;
    player.gear.levels.helm = 1;
    assert.ok(wantsChallenge(late, 3, view, player));
}
function trip() {
    const history = [];
    const entered = new Map();
    const forged = [];
    for (let tick = 0; tick < 200; tick++) {
        game.step();
        const events = snapshot(0).events;
        for (const event of events) {
            if (event.type === 'world-gear') {
                const seat = seats.findIndex((s) => s.id === event.id);
                assert.equal(snapshot(seat).walk.nearby, 'smith');
                forged.push(event.item);
            }
            if (event.type === 'world-enter') {
                const seat = seats.findIndex((s) => s.id === event.id);
                if (entered.has(seat)) {
                    // A low-health hunter may legitimately die and respawn later.
                    assert.ok(tick - entered.get(seat) > 20, 'repeated immediate returns');
                    continue;
                }
                const { hero } = snapshot(0).content.world.players[seat].battle;
                const gate = villageGate(snapshot(0).content.world.hunt.seed);
                assert.ok(Math.hypot(hero.x - gate.x, hero.y - gate.y) < 200);
                assert.ok(!shouldReturn(snapshot(0).content.world.players[seat], seat));
                entered.set(seat, tick);
            }
        }
        history.push(events);
        if (entered.size === 3) {
            break;
        }
    }
    assert.deepEqual([...entered.keys()].sort(), [1, 2, 3]);
    assert.ok(forged.includes('sword') && forged.includes('greatsword'));
    const players = snapshot(0).content.world.players;
    assert.equal(players[1].gear.levels.greatsword, 0);
    assert.equal(players[2].gear.levels.sword, 1);
    assert.equal(players[2].bag.fang, 0);
    return history;
}
function contestGate() {
    const state = game.save();
    state.match.tick = 1400;
    for (const seat of [1, 2]) {
        const p = state.match.content.world.players[seat];
        p.gear.levels.sword = 0;
        p.weapon = 0;
        p.gear.levels.helm = 0;
        p.gear.worn.head = 'helm';
    }
    atCastleGate(state, [seats[1].id, seats[2].id], 0);
    game.load(state);
    for (let i = 0; i < GATE_WAIT_MS / STEP_MS - 1; i++) {
        game.step();
        assert.equal(snapshot(0).challenge, null);
    }
    game.step();
    const v = snapshot(0);
    const seed = v.content.world.hunt.seed;
    const gate = castleGate(seed);
    const loser = v.events.find((e) => e.type === 'world-busy').id;
    assert.notEqual(loser, v.challenge.playerId);
    const before = game.save();
    game.step();
    const waitingPlayer = () => game.snapshot(loser).snapshot.content.world.players.find((p) => p.id === loser);
    const { x, y } = waitingPlayer().battle.hero;
    assert.ok(x !== gate.x || y !== gate.y, 'loser moves off the gate');
    for (let i = 0; i < 20 && atCastle(waitingPlayer().battle.hero, seed); i++) {
        game.step();
    }
    assert.equal(waitingPlayer().place, 'field');
    assert.ok(!atCastle(waitingPlayer().battle.hero, seed));
    game.load(before);
    game.control(v.challenge.playerId, { type: 'leave' });
    for (let i = 0; i < 12 && !snapshot(0).challenge; i++) {
        game.step();
    }
    assert.equal(snapshot(0).challenge.playerId, loser, 'a free gate can be retried after a lost draw');
}
try {
    // Start all three agents at their normal return points while gathering gear.
    const initial = game.save();
    preparation();
    contestGate();
    initial.match.tick = 320;
    const sword = ITEMS.find((i) => i.id === 'sword');
    const hunt = arrival(initial, 1, { fang: 2 });
    assert.ok(!shouldReturn(hunt, 1), 'a first wolf no longer buys the sword');
    hunt.bag.fang = sword.craft.fang - 1;
    assert.ok(!shouldReturn(hunt, 1), 'keep gathering until the weapon is affordable');
    hunt.bag.fang = 0;
    arrival(initial, 1, ITEMS.find((i) => i.id === 'greatsword').craft);
    arrival(initial, 2, { fang: sword.craft.fang + sword.costs[0].fang });
    const weak = arrival(initial, 3, {}, 21);
    assert.ok(!shouldReturn(weak, 3));
    game.load(initial);
    const history = trip();
    game.load(initial);
    assert.deepEqual(trip(), history);
    const surplus = arrival(initial, 3, { heart: 8 }, 21);
    surplus.gear.levels.stone = 0;
    surplus.gear.worn.soul = 'stone';
    assert.ok(!shouldReturn(surplus, 3));
    game.load(initial);
    trip();
    console.log('Village AI: smith crafting, upgrade, low health, surplus materials, re-entry and replay passed.');
} finally {
    game.close();
}
