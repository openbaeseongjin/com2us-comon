import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { soloSeats } from '../src/session/roster.js';
import { ITEMS, ready } from '../src/sim/gear.js';
import { GATE_WAIT_MS } from '../src/sim/world-map.js';
import { EXITS } from '../src/sim/village.js';
import { villageRoute } from '../src/sim/village-ai.js';
import { STEP_MS } from '../src/sim/frame.js';
import { shadowDecision } from '../src/sim/shadow-ai.js';
import { createBossPilot } from './fixtures/boss-pilot.mjs';
import { createFieldPilot, destination } from './fixtures/field-pilot.mjs';

const id = 'player';
const seconds = (t) => (t * STEP_MS) / 1000;
const stop = { type: 'move', x: 0, y: 0 };
const north = EXITS.find((e) => e.id === 'boss');
const weaponOf = (p) => ITEMS.find((i) => i.weapon === p.weapon)?.id ?? 'bare';
// Each race starts from a fresh lobby. No teleports, pre-owned items,
// action shortcuts into the castle or adjustments to the combat clock.
function route() {
    let last, path;
    return (target, walk) => {
        if (target !== last) {
            last = target;
            path = villageRoute(target, walk);
        }
        if (walk.nearby === (target === 'forest' ? 'hunt' : target)) {
            return stop;
        }
        if (path.length > 1 && Math.hypot(path[0][0] - walk.x, path[0][1] - walk.y) < 7) {
            path.shift();
        }
        const dx = path[0][0] - walk.x,
            dy = path[0][1] - walk.y,
            d = Math.hypot(dx, dy);
        return { type: 'move', x: dx / d, y: dy / d };
    };
}

function race(name) {
    const greatsword = name === 'greatsword' || name === 'greatsword-keep';
    const farm = name === 'farm' || name === 'combined' || greatsword,
        intervene = name !== 'farm';
    const item = ITEMS.find((i) => i.id === (greatsword ? 'greatsword' : 'sword'));
    const game = createSessionHost({ matchId: 'full-match', seats: soloSeats(id) });
    const field = createFieldPilot(item);
    let walk = route(),
        pilot,
        smith = 0,
        gathered = false,
        joined = false,
        settled = false,
        equipped = false,
        challenge,
        playerBoss,
        bossStart,
        fieldTicks = 0,
        shadowTicks = 0;
    const result = {
        name,
        pickups: {},
        forge: null,
        join: null,
        damage: 0,
        hits: 0,
        reward: null,
        deaths: 0,
        attempts: [],
    };
    try {
        while (game.tick < 9000) {
            const v = game.snapshot(id).snapshot,
                world = v.content.world,
                p = world.players[0],
                time = seconds(game.tick);
            for (const e of v.events) {
                if (e.type === 'hunt-pickup' && e.id === id) {
                    result.pickups[e.item] = (result.pickups[e.item] ?? 0) + 1;
                }
                if (e.type === 'world-gear' && e.id === id && e.intent === 'forge') {
                    result.forge = time;
                    gathered = true;
                }
                if (e.type === 'shadow-loot' && e.challengeId === challenge) {
                    const entry = e.entries.find((row) => row.id === id);
                    if (entry) {
                        result.reward = entry.reward;
                        result.rank = entry.rank;
                        result.percent = entry.percent;
                    }
                }
                if (e.type === 'world-gear' && e.id === id && e.intent === 'equip') {
                    result.equipped = time;
                }
                if (e.type === 'world-fall' && e.id === id) {
                    result.deaths++;
                    walk = route();
                }
            }
            if (joined && p.shadowResult && !result.returned) {
                Object.assign(result, p.shadowResult, { returned: time });
            }
            if (challenge && !settled && v.challenge?.id !== challenge) {
                settled = true;
                result.settled = time;
            }
            if (playerBoss && v.state !== 'playing') {
                Object.assign(playerBoss, {
                    duration: seconds(game.tick - bossStart),
                    bossHp: v.battle.boss.hp,
                    hp: v.battle.hero.hp,
                });
                playerBoss = null;
                walk = route();
            }
            if (game.ended) {
                break;
            }
            let action;
            if (v.state === 'dead') {
                action = { type: 'respawn' };
            } else if (p.pending) {
                action = { type: 'world', intent: 'choose', option: world.open.shortcut ? 'treasure' : 'shortcut' };
            } else if (p.place === 'castle') {
                if (!playerBoss) {
                    pilot = createBossPilot();
                    bossStart = game.tick;
                    playerBoss = { entered: time, weapon: weaponOf(p), hpIn: p.hp };
                    result.attempts.push(playerBoss);
                }
                action = { type: 'input', value: pilot(v.battle) };
            } else if (p.place === 'shadow') {
                if (!joined) {
                    result.join = time;
                    joined = true;
                }
                shadowTicks++;
                // The local seat steers only after its own join request succeeded.
                action =
                    name === 'idle-shadow'
                        ? { type: 'shadow', intent: 'control', challengeId: challenge, value: {} }
                        : shadowDecision(0, v);
            } else if (farm && !gathered) {
                if (p.place === 'field') {
                    fieldTicks++;
                    action = { type: 'input', value: field(world, p) };
                } else if (v.walk.nearby === 'smith' && ++smith === 1000 / STEP_MS) {
                    action = { type: 'world', intent: 'forge', item: item.id, level: -1 };
                } else {
                    action = walk(ready(p, item.craft) ? 'smith' : destination(item), v.walk);
                }
            } else if (intervene && !settled) {
                if (!challenge && v.challenge) {
                    challenge = v.challenge.id;
                    result.challenger = v.challenge.playerId;
                    result.challengerWeapon = weaponOf(
                        world.players.find((other) => other.id === v.challenge.playerId),
                    );
                    result.first = time;
                }
                if (challenge && !joined) {
                    action = { type: 'shadow', intent: 'join', challengeId: challenge };
                } else if (joined && Math.hypot(v.walk.x - north.x, v.walk.y - north.y) > north.radius + 11) {
                    action = walk('boss', v.walk);
                } else {
                    action = stop;
                }
            } else if (
                name !== 'greatsword-keep' &&
                result.reward &&
                !result.reward.material &&
                !equipped &&
                p.gear.levels[result.reward.item] >= 0
            ) {
                const loot = result.reward.item;
                equipped = true;
                action = { type: 'world', intent: 'equip', item: loot, level: p.gear.levels[loot] };
            } else if (v.walk.nearby === 'boss' && p.waitMs >= GATE_WAIT_MS) {
                action = { type: 'move', x: 0, y: 1 };
            } else if (v.challenge) {
                action = stop;
            } else {
                action = walk('boss', v.walk);
            }
            assert.ok(action && game.send('local', id, action));
            game.step();
        }
        const winner = game.summary(false).winner?.playerId ?? null;
        return {
            ...result,
            field: seconds(fieldTicks),
            shadow: seconds(shadowTicks),
            winner,
            total: winner ? seconds(game.tick) : null,
        };
    } finally {
        game.close();
    }
}
const routes = ['farm', 'combined', 'shadow'];
const controls = ['idle-shadow', 'greatsword', 'greatsword-keep'];
for (const name of process.argv.length > 2 ? process.argv.slice(2) : routes) {
    assert.ok(routes.includes(name) || controls.includes(name), 'Unknown route ' + name);
    const result = race(name);
    console.log(JSON.stringify(result));
    assert.ok(result.winner, 'No winner within the time limit for ' + name);
    if (name === 'farm' || name === 'idle-shadow') {
        assert.equal(result.reward, null, 'No loot without dealing damage as a shadow');
    } else {
        assert.ok(result.damage > 0 && result.settled && result.reward, 'Missing contested loot for ' + name);
        assert.equal(result.reward.level, Math.max(0, result.reward.originalLevel - 1));
    }
    if (name === 'greatsword-keep') {
        assert.equal(result.attempts[0].weapon, 'greatsword', 'Loot must not replace the equipped weapon');
    }
}
