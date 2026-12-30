import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';

// Replay a published controller in an isolated test process only. Loading the
// previous core also preserves its original attack scheduler and phase data.
const links = process.argv.includes('--links');
if (process.argv.includes('--before')) {
    const commit = links ? '3cdc16c31707d7b2c1afe8adaad4acc53a40beb3' : '05f6fea3e96f2c47310ba28a1bb3fd3d857f8fa7';
    const sources = new Map();
    for (const file of links ? ['core.js', 'boss-policy.js', 'boss-policy-weights.js'] : ['core.js']) {
        const path = new URL('../src/sim/' + file, import.meta.url);
        const source = execFileSync('git', ['show', commit + ':be-a-hero-boss/source/src/sim/' + file], {
            cwd: import.meta.dirname,
        });
        sources.set(path.href, source);
    }
    registerHooks({
        load(url, context, next) {
            return sources.has(url)
                ? { format: 'module', shortCircuit: true, source: sources.get(url) }
                : next(url, context);
        },
    });
}
const { createBattle, stepBattle, equip } = await import('../src/sim/core.js');
const { createPhysics } = await import('../src/sim/physics.js');
const { bossInput } = await import('../src/sim/boss-ai.js');
const { createBossPilot } = await import('./fixtures/boss-pilot.mjs');
const { STEP_MS } = await import('../src/sim/frame.js');

function play(kind, weapon, seed, result) {
    const battle = createBattle(),
        physics = createPhysics();
    const { boss, hero } = battle;
    equip(hero, weapon);
    hero.critSeed = seed;
    const pilot =
        kind === 'clean' || kind === 'missEvery5' ? createBossPilot({ missEvery: kind === 'clean' ? 0 : 5 }) : null;
    const timeLimit = pilot ? 180000 : 32000;
    let elapsed = 0,
        previousWarning,
        lastTurn,
        lastStrike;
    try {
        for (let tick = 0; tick < timeLimit / STEP_MS && battle.status === 'fighting'; tick++) {
            elapsed += STEP_MS;
            const dx = boss.x - hero.x,
                dy = boss.y - hero.y;
            const angle = Math.atan2(dy, dx),
                gap = Math.hypot(dx, dy);
            const key = { aimX: boss.x, aimY: boss.y };
            if (pilot) {
                Object.assign(key, pilot(battle));
            } else if (kind === 'orbit' || kind === 'kite') {
                const step = kind === 'kite' && gap < 200 ? -1 : 0;
                const side = (weapon % 2 ? -1 : 1) * (tick % 64 < 40 ? 1 : -1);
                key.moveX = Math.cos(angle) * step + Math.sin(angle) * side;
                key.moveY = Math.sin(angle) * step - Math.cos(angle) * side;
                key.attackPressed = gap < 105 && tick % 6 === 0;
            } else if (kind === 'mash' || kind === 'miss3' || kind === 'miss5' || kind === 'defend') {
                const interval = { miss3: 3, miss5: 5 }[kind];
                const defend = kind === 'defend' || (interval && boss.turn % interval !== 0);
                Object.assign(key, bossInput(battle, !!defend));
            }
            if (boss.state === 'windup') {
                // The strike may be interrupted. It cannot re-aim partway through the warning.
                if (previousWarning) {
                    assert.deepEqual([boss.originX, boss.originY, boss.targetX, boss.targetY], previousWarning);
                }
                previousWarning = [boss.originX, boss.originY, boss.targetX, boss.targetY];
            } else {
                previousWarning = null;
            }
            const x = boss.x,
                y = boss.y;
            const idle = boss.state === 'idle' && !boss.reaction;
            stepBattle(battle, key, STEP_MS, physics);
            if (idle) {
                const lateral = Math.abs(dx * (boss.y - y) - dy * (boss.x - x)) / Math.max(1, gap);
                result.idle++;
                if (lateral > (STEP_MS * 20) / 1000) {
                    result.lateral++;
                }
            }
            for (const event of battle.events) {
                if (event.type === 'warning') {
                    result.strikes[event.pattern] = (result.strikes[event.pattern] ?? 0) + 1;
                    if (boss.turn === lastTurn) {
                        const pair = lastStrike + '>' + event.pattern;
                        result.links[pair] = (result.links[pair] ?? 0) + 1;
                    }
                    lastTurn = boss.turn;
                    lastStrike = event.pattern;
                    if (boss.turn === 1) {
                        result.openings.add(event.pattern);
                    }
                }
            }
        }
        result.games++;
        result.durationMs += elapsed;
        result.wins += Number(battle.status === 'won');
        if (pilot) {
            assert.notEqual(battle.status, 'fighting', '180-second timeout');
        }
        result.damage += hero.maxHp - hero.hp;
        result.received += boss.maxHp - boss.hp;
        result.deaths += Number(!hero.hp);
    } finally {
        physics.free();
    }
}
const duel = process.argv.includes('--duel');
const seeds = links ? [101, 25831, 47908] : duel ? [0, 25831, 47908] : [500, 1500, 2500, 3500];
for (const kind of links
    ? ['clean']
    : duel
      ? ['clean', 'missEvery5']
      : ['still', 'orbit', 'kite', 'mash', 'miss3', 'miss5', 'defend']) {
    const result = {
        kind,
        games: 0,
        wins: 0,
        durationMs: 0,
        damage: 0,
        received: 0,
        deaths: 0,
        idle: 0,
        lateral: 0,
        strikes: {},
        links: {},
        openings: new Set(),
    };
    for (const seed of seeds) {
        for (const weapon of links ? [0, 2, 5] : [0, 1, 2, 3, 4, 5]) {
            play(kind, weapon, duel || links ? seed : seed + weapon, result);
        }
    }
    result.openings = [...result.openings];
    result.averageSeconds = result.durationMs / result.games / 1000;
    console.log(JSON.stringify(result));
}
