import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { soloSeats } from '../src/session/roster.js';
import { atCastleGate } from './fixtures/castle.mjs';
import { ITEMS, UNARMED } from '../src/sim/gear.js';
import { atCastle, GATE_WAIT_MS } from '../src/sim/world-map.js';
import { STEP_MS } from '../src/sim/frame.js';

const local = 'player';
const seats = soloSeats(local);
const rivals = seats.slice(1).map(({ id }) => id);
// Read shared loot, crafting and gate events without cloning the entire hunt for a fourth time each tick.
const events = [];
const game = createSessionHost({
    matchId: 'competition',
    mapSeed: Number(process.argv.find((arg) => arg.startsWith('--seed='))?.slice(7) ?? 1),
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
    const weapons = new Map(rivals.map((id) => [id, new Set()]));
    const shadowGear = new Map(rivals.map((id) => [id, new Set()]));
    const attempts = [];
    const fullLeaps = new Set();
    const returns = new Set();
    const opening = new Map(rivals.map((id) => [id, { entry: 0, hit: 0, pickup: 0, forge: 0 }]));
    let beforeGate, entry, recent, previous;
    while (!game.ended && game.tick < 21600) {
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
                if (event.type === 'leap') {
                    if (event.power === 1) {
                        fullLeaps.add(event.id);
                    }
                    if (first.pickup && !first.forge) {
                        returns.add(event.id);
                    }
                }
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
                weapons.get(event.id)?.clear();
                shadowGear.get(event.id)?.clear();
            }
            if (event.type === 'hunt-pickup') {
                pickedUp.add(event.id);
            }
            // A new life can earn a weapon through a shadow before its next trip to the smith.
            if (event.type === 'shadow-loot') {
                for (const { id, reward } of event.entries) {
                    if (reward && !reward.material && ITEMS.some((i) => i.id === reward.item && i.slot === 'weapon')) {
                        shadowGear.get(id)?.add(reward.item);
                    }
                }
            }
            if (event.type === 'world-offer') {
                weapons.get(event.id)?.delete(event.item);
                shadowGear.get(event.id)?.delete(event.item);
            }
            if (event.type === 'world-gear' && event.intent === 'equip' && shadowGear.get(event.id)?.has(event.item)) {
                weapons.get(event.id).add(event.item);
            }
            if (
                event.type === 'world-gear' &&
                event.intent === 'forge' &&
                ITEMS.some((i) => i.id === event.item && i.slot === 'weapon')
            ) {
                assert.ok(pickedUp.has(event.id), 'weapon crafted before gathering materials');
                weapons.get(event.id).add(event.item);
                if (first) {
                    first.forge ||= game.tick;
                }
            }
            if (event.type === 'world-boss') {
                assert.ok(rivals.includes(event.id));
                const { battle } = view(event.id);
                assert.notEqual(battle.hero.weapon, UNARMED);
                const equipped = ITEMS.find((item) => item.weapon === battle.hero.weapon);
                assert.ok(
                    weapons.get(event.id).has(equipped.id),
                    'rival entered without crafting or earning this weapon',
                );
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
    console.log('Competition: opening (ticks)', Object.fromEntries(opening));
    console.log('Competition: challenges', attempts);
    assert.ok(game.ended, 'No AI winner after eighteen minutes');
    assert.ok(returns.size > 0, 'hunters use leaps to bank their materials');
    assert.ok(fullLeaps.has(attempts[0][1]), 'the first challenger uses a full charge for long travel');
    // Real inputs, no granted gear: all three rivals sharing the village exit must
    // get through, damage a monster, collect material and forge independently.
    for (const [id, first] of opening) {
        assert.ok(first.entry > 0 && first.entry <= 60, id + ' must enter hunting within 3 seconds');
        assert.ok(first.hit >= first.entry && first.hit <= 1100, id + ' must hunt within 55 seconds');
        assert.ok(first.pickup >= first.entry && first.pickup <= 1200, id + ' must collect within 60 seconds');
        assert.ok(first.forge > first.pickup, id + ' must forge from gathered resources');
    }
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
    console.log('Competition: winner', winner);
    return { beforeGate, entry };
}

function playerFirst(start, leave) {
    game.load(start);
    atCastleGate(game, [local]);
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
    const approaching = priority.match.content.world.players.filter(
        (p) => p.place === 'field' && atCastle(p.battle.hero, priority.match.content.world.hunt.seed),
    );
    assert.ok(
        approaching.some((p) => p.waitMs === GATE_WAIT_MS - 2 * STEP_MS),
        'AI must stop at the field gate',
    );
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
