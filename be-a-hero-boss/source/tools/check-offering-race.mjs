import assert from 'node:assert/strict';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { createSessionHost } from '../src/session/inputs.js';
import { soloSeats } from '../src/session/roster.js';
import { shadowHeavyPattern } from '../src/sim/shadow-combat.js';
import { STEP_MS } from '../src/sim/frame.js';
import { ITEMS, UNARMED } from '../src/sim/gear.js';
import { GATE_WAIT_MS } from '../src/sim/world-map.js';
import { villageRoute } from '../src/sim/village-ai.js';
import { createBossPilot } from './fixtures/boss-pilot.mjs';

const player = 'player';
const sword = ITEMS.find((i) => i.id === 'sword');
const seconds = (t) => (t * STEP_MS) / 1000;
const stop = { type: 'move', x: 0, y: 0 };
const variants = ['base', 'greatsword', 'axe', 'hammer', 'spear'];
const combinations = [];
for (const normal of [null, 'greatsword', 'axe']) {
    for (const heavy of [null, 'hammer']) {
        for (const special of [null, 'sword', 'spear']) {
            combinations.push({ normal, heavy, special });
        }
    }
}

// The only fixture is starting inventory. Every route visits the altar, waits
// equally long in each slot and crafts a fresh +0 sword at the smith afterward.
function prepare(game, offerings, read, step) {
    const start = game.save();
    const p = start.match.content.world.players[0];
    for (const item of Object.values(offerings)) {
        if (item) {
            p.gear.levels[item] = 0;
        }
    }
    Object.assign(p.bag, sword.craft);
    game.load(start);
    function visit(target, path) {
        for (let i = 0; i < 180; i++) {
            const { walk } = read();
            if (walk.nearby === target) {
                return;
            }
            if (path.length > 1 && Math.hypot(path[0][0] - walk.x, path[0][1] - walk.y) < 7) {
                path.shift();
            }
            const dx = path[0][0] - walk.x,
                dy = path[0][1] - walk.y,
                d = Math.hypot(dx, dy);
            step({ type: 'move', x: dx / d, y: dy / d });
        }
        assert.fail('Cannot reach ' + target + ' from ' + JSON.stringify(read().walk));
    }
    visit('altar', [
        [845, 402],
        [880, 325],
    ]);
    for (const item of Object.values(offerings)) {
        for (let i = 0; i < 14; i++) {
            step(stop);
        }
        step(item ? { type: 'world', intent: 'offer', item, level: 0 } : stop);
    }
    const world = read().content.world;
    assert.deepEqual(world.offerings, offerings);
    assert.ok(Object.values(world.players[0].gear.levels).every((level) => level === -1));
    visit('smith', [[835, 302], ...villageRoute('smith', read().walk)]);
    for (let i = 0; i < 1000 / STEP_MS; i++) {
        step(stop);
    }
    step({ type: 'world', intent: 'forge', item: sword.id, level: -1 });
    visit('boss', villageRoute('boss', read().walk));
    for (let i = 0; i < GATE_WAIT_MS / STEP_MS; i++) {
        step(stop);
    }
    const v = read(),
        hero = v.battle?.hero;
    assert.equal(v.challenge?.playerId, player);
    assert.equal(v.content.world.players[0].gear.levels.sword, 0);
    assert.equal(hero.weapon, sword.weapon);
    assert.equal(hero.hp, 100);
    assert.equal(hero.power, 0);
}
function count(map, key) {
    map[key] = (map[key] ?? 0) + 1;
}
function pattern(actor) {
    return [variants[actor.variantId], actor.pattern, actor.second ? 'second' : 'first'].join('/');
}
function attempt(game, read, step) {
    const input = createBossPilot(),
        start = game.tick;
    const stats = {
        entered: seconds(start),
        boss: {},
        shadow: {},
        shields: 0,
        shadowShields: 0,
        summons: 0,
        shadowDamage: 0,
        parries: 0,
        dodges: 0,
    };
    let v = read();
    while (v.state === 'playing' && game.tick - start < 6000) {
        const before = v.battle;
        step({ type: 'input', value: input(before) });
        v = read();
        const { boss, shadows } = v.battle;
        for (const e of v.events) {
            if (e.type === 'release') {
                count(stats.boss, pattern(boss));
            }
            if (e.type === 'hurt' && e.shadowId) {
                stats.shadowDamage += e.damage;
            }
            if (e.type === 'parrySuccess') {
                stats.parries++;
            }
            if (e.type === 'dodge') {
                stats.dodges++;
            }
        }
        if (boss.shieldCooldownMs > before.boss.shieldCooldownMs) {
            stats.shields++;
        }
        for (const s of shadows) {
            const prev = before.shadows.find((other) => other.id === s.id);
            if (!prev) {
                stats.summons++;
            }
            if (s.shieldCooldownMs > (prev?.shieldCooldownMs ?? 0)) {
                stats.shadowShields++;
            }
            if (prev?.state === 'windup' && s.state === 'active') {
                count(stats.shadow, pattern(s));
            }
        }
    }
    assert.ok(v.state === 'won' || v.state === 'dead', 'Boss timeout');
    return {
        ...stats,
        duration: seconds(game.tick - start),
        hp: v.battle.hero.hp,
        bossHp: v.battle.boss.hp,
        won: v.state === 'won',
    };
}
function run(index, withShadow) {
    const offerings = combinations[index];
    const seats = soloSeats(player);
    if (withShadow) {
        seats[1].source = 'local';
    }
    const game = createSessionHost({ matchId: 'full-match', seats });
    let nextSkill = 0,
        previousPhase = null;
    const skills = ['rush', 'cleave', 'smash'];
    const read = () => game.snapshot(player).snapshot;
    function step(action) {
        assert.ok(game.send('local', player, action));
        if (withShadow) {
            const v = game.snapshot(seats[1].id).snapshot;
            if (v.challenge?.playerId === player) {
                const s = v.arena.shadows.find((s) => s.id === seats[1].id);
                // Commands may be dropped during hit-stop. Advance the test controller only after
                // the actual attack releases, not on input delivery or a cancelled windup.
                const expected = skills[nextSkill % skills.length];
                if (s?.state === 'active' && previousPhase === 'windup' && s.pattern === expected && !s.second) {
                    nextSkill++;
                }
                previousPhase = s?.state;
                if (!s && v.content.world.players[1].lastShadowId !== v.challenge.id) {
                    assert.ok(
                        game.send('local', seats[1].id, {
                            type: 'shadow',
                            intent: 'join',
                            challengeId: v.challenge.id,
                        }),
                    );
                } else if (s && !s.spawning && s.hp && !s.reaction && s.state === 'idle') {
                    const dx = v.arena.hero.x - s.x,
                        dy = v.arena.hero.y - s.y,
                        d = Math.hypot(dx, dy) || 1;
                    // Use only movement and the same two attack buttons as a human.
                    // Step out of melee before requesting another rush.
                    const direction = expected === 'rush' && d < 180 ? -1 : 1;
                    const value = { aimBoss: true, moveX: (direction * dx) / d, moveY: (direction * dy) / d };
                    if (expected === 'cleave') {
                        value.attackPressed = true;
                    } else if (
                        shadowHeavyPattern(s, v.arena.hero) === expected &&
                        (expected !== 'rush' || !s.rushCooldownMs)
                    ) {
                        value.heavyPressed = true;
                    }
                    assert.ok(
                        game.send('local', seats[1].id, {
                            type: 'shadow',
                            intent: 'control',
                            challengeId: v.challenge.id,
                            value,
                        }),
                    );
                }
            }
        }
        game.step();
    }
    try {
        prepare(game, offerings, read, step);
        const first = attempt(game, read, step);
        let deaths = Number(!first.won);
        // A defeated player loses the kit. Keep the first attempt separate
        // from the match result, including a rival's victory or a bare retry.
        while (!game.ended && game.tick < 9000) {
            const v = read(),
                p = v.content.world.players[0];
            if (v.state === 'dead') {
                step({ type: 'respawn' });
            } else if (p.pending) {
                step({
                    type: 'world',
                    intent: 'choose',
                    option: v.content.world.open.shortcut ? 'treasure' : 'shortcut',
                });
            } else if (v.state === 'playing') {
                assert.equal(v.battle.hero.weapon, UNARMED);
                deaths += Number(!attempt(game, read, step).won);
            } else if (v.challenge) {
                step(stop);
            } else if (v.walk.nearby === 'boss') {
                step(p.waitMs >= GATE_WAIT_MS ? { type: 'move', x: 0, y: 1 } : stop);
            } else {
                const { x, y } = v.walk;
                const dx = (y > 281 ? 497 : 555) - x,
                    dy = (y > 380 ? 374 : y > 281 ? 275 : 150) - y,
                    d = Math.hypot(dx, dy);
                step({ type: 'move', x: dx / d, y: dy / d });
            }
        }
        const winner = game.summary(false).winner?.playerId ?? null;
        assert.ok(winner, 'No winner before match deadline: ' + index);
        for (const item of Object.values(offerings).filter(Boolean)) {
            const activated =
                item === 'sword'
                    ? first.shields > 0
                    : Object.keys(first.boss).some((key) => key.startsWith(item + '/'));
            assert.ok(activated, 'No attack with ' + item + ' in combination ' + index + ': ' + JSON.stringify(first));
        }
        if (withShadow) {
            assert.ok(first.summons > 0, 'No shadow entered');
            for (const item of Object.values(offerings).filter(Boolean)) {
                const seen =
                    item === 'sword'
                        ? first.shadowShields > 0
                        : Object.keys(first.shadow).some((key) => key.startsWith(item + '/'));
                assert.ok(seen, 'No shadow use of ' + item + ' in combination ' + index + ': ' + JSON.stringify(first));
            }
        }
        return { index, offerings, first, deaths, winner, total: seconds(game.tick) };
    } finally {
        game.close();
    }
}
if (!isMainThread) {
    parentPort.postMessage(run(workerData.index, workerData.withShadow));
} else {
    const args = process.argv.slice(2);
    const withShadow = args.includes('--shadow');
    const selection = args.filter((a) => a !== '--shadow');
    const queue = selection.length ? selection.map(Number) : combinations.map((_, i) => i);
    assert.ok(queue.every((index) => Number.isInteger(index) && combinations[index]));
    const result = [];
    async function next() {
        while (queue.length) {
            const index = queue.shift();
            const row = await new Promise((resolve, reject) => {
                const worker = new Worker(new URL(import.meta.url), { workerData: { index, withShadow } });
                worker.once('message', resolve);
                worker.once('error', reject);
            });
            result.push(row);
            console.log(JSON.stringify(row));
        }
    }
    await Promise.all(Array.from({ length: 3 }, next));
    assert.equal(new Set(result.map((r) => r.first.entered)).size, 1, 'Unequal preparation');
}
