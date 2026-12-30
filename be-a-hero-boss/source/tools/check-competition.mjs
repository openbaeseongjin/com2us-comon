import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { soloSeats } from '../src/session/roster.js';
import { ITEMS, UNARMED } from '../src/sim/gear.js';

const local = 'player';
const seats = soloSeats(local);
const rivals = seats.slice(1).map(({ id }) => id);
// Read shared loot, crafting and gate events without cloning the entire hunt for a fourth time each tick.
const events = [];
const game = createSessionHost({
    matchId: 'competition',
    seats,
    output(id) {
        if (id !== local) {
            return null;
        }
        return {
            emit(event) {
                if (event.type === 'content') {
                    events.push(...event.events);
                }
            },
            publish() {},
            emitFrameBoundary() {},
        };
    },
});
const state = () => game.summary(false);
const view = (id) => game.snapshot(id).snapshot;
const advance = () => {
    events.length = 0;
    game.step();
    const { challenge, seats } = state();
    const active = seats.filter((s) => s.state === 'playing').map((s) => s.id);
    assert.deepEqual(active, challenge ? [challenge.playerId] : [], 'castle occupancy at tick ' + game.tick);
};

// No pilot, fixture gear or accelerated damage. Each rival supplies its own commands.
function race() {
    const pickedUp = new Set();
    const armed = new Set();
    const attempts = [];
    const opening = new Map(rivals.map((id) => [id, { entry: 0, hit: 0, pickup: 0, forge: 0 }]));
    let beforeGate, entry, recent, previous;
    while (!game.ended && game.tick < 7200) {
        if (game.tick % 60 === 0) {
            previous = recent;
            recent = game.save();
        }
        advance();
        if (game.tick === 1) {
            const { players } = game.summary();
            for (const id of rivals) {
                assert.ok(players.find((p) => p.id === id)?.walk > 0, id + ' must start walking on the first tick');
            }
        }
        for (const event of events) {
            const first = opening.get(event.id);
            if (first) {
                if (event.type === 'world-enter') {
                    first.entry ||= game.tick;
                } else if (event.type === 'hunt-hit') {
                    first.hit ||= game.tick;
                } else if (event.type === 'hunt-pickup') {
                    first.pickup ||= game.tick;
                }
            }
            if (event.type === 'world-fall') {
                pickedUp.delete(event.id);
                armed.delete(event.id);
            }
            if (event.type === 'hunt-pickup') {
                pickedUp.add(event.id);
            }
            if (
                event.type === 'world-gear' &&
                event.intent === 'forge' &&
                ITEMS.some((i) => i.id === event.item && i.slot === 'weapon')
            ) {
                assert.ok(pickedUp.has(event.id), 'weapon crafted before gathering materials');
                armed.add(event.id);
                if (first) {
                    first.forge ||= game.tick;
                }
            }
            if (event.type === 'world-boss') {
                assert.ok(rivals.includes(event.id));
                assert.ok(armed.has(event.id), 'rival challenged without forging a weapon');
                const { battle } = view(event.id);
                assert.notEqual(battle.hero.weapon, UNARMED);
                assert.equal(battle.boss.hp, battle.boss.maxHp);
                assert.equal(game.summary().progress.hp, battle.hero.hp);
                assert.equal(game.summary().progress.bossHp, battle.boss.hp);
                if (!entry) {
                    beforeGate = game.tick - recent.match.tick < 2 ? previous : recent;
                    entry = game.save();
                }
                attempts.push([game.tick, event.id]);
            }
        }
    }
    assert.ok(game.ended, 'No AI winner after six minutes');
    // Real inputs, no granted gear: even two rivals sharing the ruins gate must
    // get through, damage a monster, collect material and forge independently.
    for (const [id, first] of opening) {
        assert.ok(first.entry > 0 && first.entry <= 60, id + ' must enter hunting within 3 seconds');
        assert.ok(first.hit >= first.entry && first.hit <= 400, id + ' must hunt within 20 seconds');
        assert.ok(first.pickup >= first.entry && first.pickup <= 400, id + ' must collect within 20 seconds');
        assert.ok(first.forge > first.pickup, id + ' must forge from gathered resources');
    }
    console.log('Competition: immediate opening (ticks)', Object.fromEntries(opening));
    const { winner } = state();
    assert.equal(winner.playerId, attempts.at(-1)[1]);
    assert.equal(view(winner.playerId).battle.boss.hp, 0);
    const { progress } = game.summary();
    assert.equal(progress.bossHp, 0);
    assert.ok(progress.hp > 0 && progress.timeMs > 0);
    for (const { id } of seats) {
        assert.deepEqual(view(id).winner, winner);
    }
    const result = game.save();
    game.load(recent);
    while (game.tick < winner.tick && !game.ended) {
        advance();
    }
    assert.deepEqual(game.save(), result, 'replayed finishing blow');
    console.log('Competition: challenges', attempts, 'winner', winner);
    return { beforeGate, entry };
}

function playerFirst(start, leave) {
    game.load(start);
    assert.ok(game.send('local', local, { type: 'challenge' }));
    for (let i = 0; i < 20; i++) {
        advance();
        assert.equal(state().challenge?.playerId, local);
    }
    if (leave) {
        game.control(local, { type: 'leave' });
    } else {
        game.control(local, {
            type: 'arrange',
            hero: { x: 560, y: 450, hp: 1 },
            boss: {
                x: 560,
                y: 360,
                angle: Math.PI / 2,
                state: 'active',
                pattern: 'cleave',
                timerMs: 900,
                durationMs: 1000,
            },
        });
        advance();
        assert.equal(view(local).state, 'dead');
    }
    assert.equal(state().challenge, null);
    for (let i = 0; i < 1800 && !state().challenge; i++) {
        advance();
    }
    assert.ok(rivals.includes(state().challenge?.playerId), 'No subsequent AI challenge');
    assert.equal(state().challenge.id, 2);
}

try {
    const { beforeGate, entry } = race();
    game.load(beforeGate);
    while (game.tick < entry.match.tick - 2) {
        advance();
    }
    const priority = game.save();
    while (game.tick < entry.match.tick) {
        advance();
    }
    assert.deepEqual(game.save(), entry, 'replayed admission');
    playerFirst(priority, true);
    playerFirst(priority, false);
    console.log('Competition: an earlier player retains the castle until leaving or dying. AI resumes in both cases.');
} finally {
    game.close();
}
