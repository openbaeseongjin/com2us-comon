import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createSessionHost, defaultDecisions } from '../../src/session/inputs.js';
import { shadowBlock } from '../../src/sim/shadows.js';
import { shadowDecision } from '../../src/sim/shadow-ai.js';
import { ITEMS } from '../../src/sim/gear.js';
import { createBossPilot } from '../fixtures/boss-pilot.mjs';
import { STEP_MS } from '../../src/sim/frame.js';
import { createPolicy } from './policy.mjs';
import { createRoute } from './route.mjs';

const sword = ITEMS.find((x) => x.id === 'sword');
const routes = ['bare', 'sword', 'upgrade', 'armor'];
const seconds = (t) => (t * STEP_MS) / 1000;
async function race(config, join = false) {
    const { seed, seat, route, opponent, miss, cost } = config;
    const matchId = 'growth-' + seed;
    const policy = opponent === 'learned' ? await createPolicy(matchId) : null;
    const seats = Array.from({ length: 4 }, (_, i) => ({ id: 'p' + i, source: 'ai' }));
    const id = seats[seat].id;
    const out = { ...config, join, entries: [], deaths: 0, picks: 0, forge: [], opportunity: null, shadow: 0 };
    const walk = createRoute(route);
    let pilot;
    function decide(t, i, read, state) {
        if (i !== seat) {
            return (policy?.decide ?? defaultDecisions)(t, i, read, state);
        }
        const v = read(),
            world = v.content.world,
            p = world.players[i],
            c = v.challenge;
        for (const e of v.events) {
            if (e.id !== id) {
                continue;
            }
            if (e.type === 'world-fall') {
                out.deaths++;
            }
            if (e.type === 'hunt-pickup') {
                out.picks++;
            }
            if (e.type === 'world-gear' && e.intent === 'forge') {
                out.forge.push([seconds(t), e.item]);
            }
        }
        if (c && out.entries.length < c.id) {
            out.entries.push([seconds(t), c.playerId]);
            if (c.playerId === id) {
                pilot = createBossPilot({ missEvery: miss });
                out.first ??= seconds(t);
                out.loadout ??= [p.weapon, p.gear.levels.sword, p.gear.worn.head, p.hp];
            }
        }
        if (state === 'playing') {
            return { type: 'input', value: pilot(v.battle) };
        }
        if (p.place === 'shadow') {
            out.shadow++;
            return shadowDecision(i, v);
        }
        if (c?.id === 1 && c.playerId !== id && !out.opportunity && !shadowBlock(world, p)) {
            out.opportunity = [seconds(t), out.picks, p.place, v.arena.boss.hp];
            if (join) {
                return { type: 'shadow', intent: 'join', challengeId: c.id };
            }
        }
        return walk(v, p);
    }
    const original = sword.costs[0].fang;
    sword.costs[0].fang = cost;
    try {
        const game = createSessionHost({ matchId, mapSeed: seed, seats, decide });
        try {
            while (!game.ended && game.tick < 21600) {
                game.step();
            }
            const v = game.snapshot(id).snapshot;
            out.winner = v.winner?.playerId ?? null;
            out.win = out.winner === id;
            out.time = seconds(game.tick);
            out.free = policy?.decisions;
            return out;
        } finally {
            game.close();
        }
    } finally {
        sword.costs[0].fang = original;
    }
}
if (!isMainThread) {
    for (const config of workerData) {
        const row = await race(config);
        parentPort.postMessage(row);
        if (row.opportunity) {
            const twin = await race(config, true);
            assert.deepEqual(twin.opportunity, row.opportunity);
            parentPort.postMessage(twin);
        }
    }
} else {
    const [
        opponents = 'manual',
        seeds = '1',
        misses = '0',
        paths = routes.join(','),
        prices = String(sword.costs[0].fang),
    ] = process.argv.slice(2);
    const dimensions = {
        opponent: opponents.split(','),
        seed: seeds.split(',').map(Number),
        miss: misses.split(',').map(Number),
        cost: prices.split(',').map(Number),
        seat: [0, 1, 2, 3],
        route: paths.split(','),
    };
    for (const opponent of dimensions.opponent) {
        assert.ok(['manual', 'learned'].includes(opponent), opponent);
    }
    for (const route of dimensions.route) {
        assert.ok(routes.includes(route), route);
    }
    for (const n of [...dimensions.seed, ...dimensions.miss, ...dimensions.cost]) {
        assert.ok(Number.isSafeInteger(n) && n >= 0);
    }
    assert.ok(!dimensions.cost.includes(0));
    const jobs = Object.entries(dimensions).reduce(
        (cases, [key, values]) => cases.flatMap((row) => values.map((value) => ({ ...row, [key]: value }))),
        [{}],
    );
    async function run() {
        while (jobs.length) {
            await new Promise((resolve, reject) => {
                const w = new Worker(new URL(import.meta.url), { workerData: jobs.splice(0, 4) });
                w.on('message', (r) => console.log(JSON.stringify(r)));
                w.on('error', reject);
                w.on('exit', (code) => (code ? reject(Error('worker ' + code)) : resolve()));
            });
        }
    }
    await Promise.all(Array.from({ length: 3 }, run));
}
