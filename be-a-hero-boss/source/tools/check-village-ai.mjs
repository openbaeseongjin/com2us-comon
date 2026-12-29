import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { soloSeats } from '../src/session/roster.js';
import { EXITS } from '../src/sim/village.js';
import { shouldReturn } from '../src/sim/village-ai.js';

const seats = soloSeats('player');
const game = createSessionHost({ matchId: 'smith-roundtrip', seats });
const snapshot = (i) => game.snapshot(seats[i].id).snapshot;
function arrival(state, seat, region, bag, hp = 100) {
    const p = state.match.content.world.players[seat];
    Object.assign(p.bag, bag);
    p.hp = hp;
    const arrival = EXITS.find((exit) => exit.region === region).arrival;
    Object.assign(state.match.slots[seat].actor.navigation.at, arrival);
    return p;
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
                assert.equal(event.region, seat % 2 ? 'ruins' : 'forest');
                assert.ok(!shouldReturn(snapshot(0).content.world.players[seat]));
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
try {
    // Start all three agents at their normal return points after the opening stagger.
    const initial = game.save();
    initial.match.tick = 320;
    arrival(initial, 1, 'ruins', { shard: 4 });
    arrival(initial, 2, 'forest', { fang: 18 });
    const weak = arrival(initial, 3, 'ruins', {}, 21);
    assert.ok(!shouldReturn(weak));
    game.load(initial);
    const history = trip();
    game.load(initial);
    assert.deepEqual(trip(), history);
    const surplus = arrival(initial, 3, 'ruins', { heart: 8 }, 21);
    surplus.gear.levels.stone = 2;
    surplus.gear.worn.soul = 'stone';
    assert.ok(!shouldReturn(surplus));
    game.load(initial);
    trip();
    console.log('Village AI: smith crafting, upgrade, low health, surplus materials, re-entry and replay passed.');
} finally {
    game.close();
}
