import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createSessionHost } from '../src/session/inputs.js';
import { soloSeats } from '../src/session/roster.js';
import { ITEMS, UNARMED, ready } from '../src/sim/gear.js';
import { villageRoute, visitAltar } from '../src/sim/village-ai.js';
import { STEP_MS } from '../src/sim/frame.js';
import { createBossPilot } from './fixtures/boss-pilot.mjs';
import { createFieldPilot, destination } from './fixtures/field-pilot.mjs';

const stop = { type: 'move', x: 0, y: 0 };
const seconds = (t) => (t * STEP_MS) / 1000;
const weapons = ITEMS.filter((i) => i.slot === 'weapon');
const id = 'player';
function prepare(game, item, donate = false) {
    let offered = false;
    const field = item && createFieldPilot(item);
    let last = '',
        path,
        atSmith = 0,
        fieldTicks = 0,
        craftTick = null,
        pickups = 0,
        kills = 0;
    while (game.tick < 3600) {
        const v = game.snapshot(id).snapshot,
            world = v.content.world,
            p = world.players[0];
        for (const e of v.events) {
            if (e.id !== id) {
                continue;
            }
            if (e.type === 'world-offer' && donate) {
                assert.equal(e.item, item.id);
                assert.ok(craftTick !== null && kills && pickups);
                assert.equal(p.gear.levels[item.id], -1);
                offered = true;
            }
            if (e.type === 'hunt-pickup') {
                pickups++;
            }
            if (e.type === 'hunt-kill') {
                kills++;
            }
        }
        if (p.place === 'castle') {
            assert.equal(p.weapon, donate ? UNARMED : (item?.weapon ?? UNARMED));
            if (donate) {
                assert.ok(offered);
                assert.equal(v.battle.offerings.special, item.id);
            }
            if (item) {
                assert.ok(craftTick !== null && pickups > 0);
                assert.equal(p.gear.levels[item.id], donate ? -1 : 0);
            }
            return { prep: seconds(game.tick), field: seconds(fieldTicks), hpIn: p.hp, kills, pickups, offered };
        }
        assert.notEqual(p.place, 'dead', 'Died while gathering for ' + item?.id);
        let action;
        if (p.place === 'field') {
            fieldTicks++;
            last = '';
            action = { type: 'input', value: field(world, p) };
        } else if (donate && !offered && p.weapon === item.weapon) {
            last = '';
            action = visitAltar(v.walk, p, item);
        } else {
            const target =
                !item || offered || p.weapon === item.weapon
                    ? 'boss'
                    : ready(p, item.craft)
                      ? 'smith'
                      : destination(item);
            if (target !== last) {
                last = target;
                path = villageRoute(target, v.walk);
                if (offered && v.walk.x > 810 && v.walk.y < 370) {
                    path.unshift([851, 395]);
                }
            }
            const { x, y, nearby } = v.walk;
            if (nearby === (target === 'forest' ? 'hunt' : target)) {
                action = stop;
                // Allow a second for opening the smith menu, selecting a blueprint and confirming.
                if (target === 'smith' && ++atSmith === 1000 / STEP_MS) {
                    craftTick = game.tick;
                    action = { type: 'world', intent: 'forge', item: item.id, level: -1 };
                }
            } else {
                if (path.length > 1 && Math.hypot(path[0][0] - x, path[0][1] - y) < 7) {
                    path.shift();
                }
                const dx = path[0][0] - x,
                    dy = path[0][1] - y,
                    d = Math.hypot(dx, dy);
                action = { type: 'move', x: dx / d, y: dy / d };
            }
            if (target === 'smith' && atSmith > 1000 / STEP_MS) {
                throw Error('Cannot craft ' + item.id);
            }
        }
        assert.ok(game.send('local', id, action));
        game.step();
    }
    throw Error('Route timed out: ' + item?.id + ' ' + last);
}
function fight(game, missEvery) {
    const input = createBossPilot({ missEvery });
    const start = game.tick;
    let f = 0,
        dodge = 0,
        evade = 0,
        guard = 0,
        parry = 0,
        smash = 0,
        jump = 0,
        airClear = 0;
    let v = game.snapshot(id).snapshot;
    while (v.state === 'playing' && game.tick - start < 6000) {
        const prev = v.battle.hero;
        const value = input(v.battle);
        assert.ok(game.send('local', id, { type: 'input', value }));
        game.step();
        v = game.snapshot(id).snapshot;
        const h = v.battle.hero;
        if (
            v.events.some((e) => e.type === 'parry') ||
            h.shoulderMs > prev.shoulderMs ||
            h.berserkMs > prev.berserkMs ||
            h.bounceMs > prev.bounceMs ||
            h.shortGrip !== prev.shortGrip
        ) {
            f++;
        }
        for (const e of v.events) {
            if (e.type === 'dodge') {
                dodge++;
            }
            if (e.type === 'evade') {
                evade++;
            }
            if (e.type === 'jump') {
                jump++;
            }
            if (e.type === 'hurt' && e.guarded) {
                guard++;
            }
            if (e.type === 'parrySuccess') {
                parry++;
            }
            if (e.type === 'swing' && e.heavy) {
                smash++;
            }
            if (e.type === 'airClear') {
                airClear++;
            }
        }
    }
    const b = v.battle,
        won = v.state === 'won';
    assert.ok(won || v.state === 'dead', 'Boss timeout');
    if (!missEvery) {
        assert.ok(won, 'No clean win: ' + b.hero.weapon);
        assert.ok(dodge && evade && f && smash, 'Expected dodge, evasion, weapon skill and smash');
        if (b.hero.weapon === UNARMED) {
            assert.ok(guard);
        }
        if (b.hero.weapon === 0) {
            assert.ok(parry);
        }
    }
    return {
        missEvery,
        won,
        boss: seconds(game.tick - start),
        total: won ? seconds(game.tick) : null,
        hp: b.hero.hp,
        bossHp: b.boss.hp,
        hits: b.hitsTaken,
        f,
        guard,
        parry,
        dodge,
        evade,
        jump,
        airClear,
        smash,
    };
}
function run(name, misses) {
    const donate = name === 'offer-sword';
    const item = weapons.find((i) => i.id === (donate ? 'sword' : name));
    assert.ok(item || name === 'bare');
    const game = createSessionHost({ matchId: 'full-match', seats: soloSeats(id) });
    try {
        const prep = prepare(game, item, donate);
        const start = game.save();
        return misses.map((miss, i) => {
            // Replay the real entry state to isolate defensive mistakes from the gathering route.
            if (i) {
                game.load(start);
            }
            return { name, ...prep, ...fight(game, miss) };
        });
    } finally {
        game.close();
    }
}
if (!isMainThread) {
    parentPort.postMessage(run(workerData.name, workerData.misses));
} else {
    const args = process.argv.slice(2);
    const misses = (process.env.MISSES ?? '0,5').split(',').map(Number);
    assert.ok(misses.every((m) => Number.isSafeInteger(m) && m >= 0));
    const names = args.length ? args : ['bare', ...weapons.map((w) => w.id)];
    const results = [];
    let cursor = 0;
    async function next() {
        while (cursor < names.length) {
            const index = cursor++,
                name = names[index];
            const rows = await new Promise((resolve, reject) => {
                const worker = new Worker(new URL(import.meta.url), { workerData: { name, misses } });
                worker.on('message', resolve);
                worker.on('error', reject);
            });
            results[index] = rows;
            if (process.env.MATCH_JSON) {
                console.log(JSON.stringify(rows));
            }
        }
    }
    await Promise.all(Array.from({ length: 3 }, next));
    if (!process.env.MATCH_JSON) {
        console.table(results.flat());
    }
}
