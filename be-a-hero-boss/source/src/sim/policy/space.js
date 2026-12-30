import { deterministicMath as M } from '../../../vendor/gamekit/deterministic.js';
import { canEquip } from '../core.js';
import { closest, distance, toward, waypoint } from '../field-route.js';
import { ITEMS, gearStats, isEquipped, levelOf, price, ready } from '../gear.js';
import { HUNT_TYPES } from '../hunt.js';
import { POWERS } from '../offerings.js';
import { shadowBlock } from '../shadows.js';
import { CHEST, GATES, hasLine, nearbyField, returnGate, regionAt } from '../world-map.js';
import { routeVillage } from '../village-ai.js';

const TARGETS = ['forest', 'ruins', 'smith', 'altar', 'boss'];
const MATERIALS = ['fang', 'shard', 'heart'];
const PHASES = ['village', 'field', 'castle', 'shadow', 'dead'];
const PATTERNS = ['cleave', 'rush', 'wave', 'smash', 'cross'];
const COMBAT_STATES = ['idle', 'windup', 'active', 'recovery'];
const BUTTONS = [null, 'attackPressed', 'heavyPressed', 'heavyHeld', 'parryPressed', 'jump', 'dodge'];
const NAV = { idle: 0, forest: 1, ruins: 2, smith: 3, altar: 4, boss: 5, return: 6, chest: 7 };
const rawAction = (type, value) => ({ type, ...value });
const input = (value) => ({ type: 'input', value });
const stop = { type: 'move', x: 0, y: 0, blockTravel: true };
const finite = (n) => (Number.isFinite(n) ? n : 0);
const ratio = (n, d) => Math.max(-1, Math.min(1, finite(n / d)));

function data(view, visibleOnly = false) {
    const world = view.content.world;
    const player = world.players.find((p) => p.id === view.id);
    const phase = player.place;
    const hero =
        phase === 'castle'
            ? view.battle?.hero
            : phase === 'field'
              ? player.battle?.hero
              : phase === 'shadow'
                ? view.arena?.shadows.find((s) => s.id === view.id)
                : null;
    const monsters = phase === 'field' ? world.hunt.monsters.filter((m) => m.hp > 0) : [];
    const drops = phase === 'field' ? world.hunt.drops : [];
    // Distant scouting is a generic minimap marker, never its hidden material
    // type, HP, target or attack state. For V2, classify only visible entities.
    const local = (entity) => distance(hero, entity) <= 220 && hasLine(hero, entity, world.open);
    const visibleMonsters = visibleOnly ? monsters.filter(local) : monsters;
    const visibleDrops = visibleOnly ? drops.filter(local) : drops;
    const targets = MATERIALS.map((item) =>
        closest(
            hero,
            visibleMonsters.filter((m) => HUNT_TYPES[m.kind].item === item),
        ),
    );
    const loot = MATERIALS.map((item) =>
        closest(
            hero,
            visibleDrops.filter((d) => d.item === item),
        ),
    );
    const markers = visibleOnly ? [closest(hero, monsters), closest(hero, drops)] : [];
    const opponent =
        phase === 'castle'
            ? view.battle?.boss
            : phase === 'shadow'
              ? view.arena?.hero
              : phase === 'field'
                ? closest(hero, targets.filter(Boolean))
                : null;
    return { world, player, phase, hero, targets, loot, markers, opponent, walk: view.walk };
}

function gearCommand(intent, item, player) {
    return { type: 'world', intent, item: item.id, level: levelOf(player, item) };
}

function fieldRoute(hero, goal, open) {
    return input(toward(hero, waypoint(hero, goal, open)));
}

function relativeDirection(hero, opponent, i) {
    const dx = opponent ? opponent.x - hero.x : M.cos(hero.angle ?? 0);
    const dy = opponent ? opponent.y - hero.y : M.sin(hero.angle ?? 0);
    const d = M.hypot(dx, dy) || 1;
    const x = dx / d;
    const y = dy / d;
    return [
        [0, 0],
        [x, y],
        [-x, -y],
        [-y, x],
        [y, -x],
    ][i];
}

function combatInput(hero, opponent, phase, i, button) {
    const [moveX, moveY] = relativeDirection(hero, opponent, i);
    const value = { moveX, moveY };
    if (phase === 'field' && opponent) {
        value.heading = M.atan2(opponent.x - hero.x, hero.y - opponent.y);
    } else if (phase !== 'field') {
        value.aimBoss = true;
    }
    const flag = BUTTONS[button];
    if (flag) {
        value[flag] = true;
        if (flag === 'heavyHeld' && !hero.charging) {
            value.heavyPressed = true;
        }
    }
    return value;
}

function equalFields(a, b, fields) {
    return fields.every((k) => (a[k] || false) === (b[k] || false));
}

export class PolicySpace {
    static featureCount = 128;
    static actionCount = 98;
    static observe(view) {
        return PolicySpace.#observe(view, false);
    }

    static observeV2(view) {
        return PolicySpace.#observe(view, true);
    }

    static minimapV2(view) {
        const { hero, markers } = data(view, true);
        return Float32Array.from(
            markers.flatMap((item) => [
                Number(!!item),
                item ? ratio(item.x - hero.x, 2240) : 0,
                item ? ratio(item.y - hero.y, 1600) : 0,
            ]),
        );
    }

    static #observe(view, visibleOnly) {
        const { world, player: p, phase, hero: h, opponent: m, targets, loot, walk } = data(view, visibleOnly);
        const out = new Float32Array(PolicySpace.featureCount);
        let n = 0;
        const push = (...values) => {
            for (const value of values) {
                if (n >= out.length) {
                    throw new Error('Policy observation exceeded its schema');
                }
                out[n++] = finite(Number(value));
            }
        };
        const hot = (values, value) => push(...values.map((v) => Number(value === v)));
        const stats = gearStats(p);
        const position = h ?? walk;
        hot(PHASES, phase);
        push(
            ratio(position?.x, phase === 'field' ? 2240 : 1120),
            ratio(position?.y, phase === 'field' ? 1600 : 760),
            ratio(p.hp, stats.maxHp),
            ratio(h?.hp, h?.maxHp),
            ratio(h?.stamina, 100),
            ratio(stats.power, 100),
        );
        hot([0, 1, 2, 3, 4, 5], p.weapon);
        push(...MATERIALS.map((item) => ratio(p.bag[item], 20)));
        push(...ITEMS.map((item) => ratio(levelOf(p, item) + 1, item.values.length)));
        push(...ITEMS.map((item) => isEquipped(p, item)));
        push(...ITEMS.map((item) => ready(p, price(item, levelOf(p, item)))));
        const nearby = walk?.nearby;
        hot(['hunt', 'ruins', 'smith', 'altar', 'boss'], nearby);
        push(
            ratio(p.waitMs, 300),
            ratio(p.altarTicks, 14),
            phase === 'field' && regionAt(h.x, h.y) === 'ruins',
            world.open.shortcut,
            world.open.treasure && !world.open.claimed,
            world.offerings.normal !== null,
            world.offerings.heavy !== null,
            world.offerings.special !== null,
            !!view.challenge,
            ratio(view.arena?.boss.hp, view.arena?.boss.maxHp),
            ratio(view.arena?.hero.hp, view.arena?.hero.maxHp),
            !shadowBlock(world, p),
            ratio((p.shadowReadyTick - world.tick) * 50, 60000),
        );
        // Visible/marked relative position and distance per material on minimap.
        for (const item of [...targets, ...loot]) {
            push(!!item, item ? ratio(item.x - h.x, 2240) : 0, item ? ratio(item.y - h.y, 1600) : 0);
        }
        const gate = h && phase === 'field' ? closest(h, GATES) : null;
        push(gate ? ratio(gate.x - h.x, 2240) : 0, gate ? ratio(gate.y - h.y, 1600) : 0);
        const nearTarget = m && h && (phase !== 'field' || distance(h, m) < 220);
        push(
            nearTarget,
            nearTarget ? ratio(m.hp, m.maxHp) : 0,
            nearTarget ? ratio(distance(h, m), 300) : 0,
            nearTarget ? ratio(m.timerMs, 1600) : 0,
            nearTarget ? ratio(m.poise, m.maxPoise) : 0,
            nearTarget ? ratio(m.waveRadius, 300) : 0,
        );
        hot(PATTERNS, nearTarget && m.pattern);
        hot(COMBAT_STATES, nearTarget && m.state);
        push(
            !!h?.attack,
            ratio(h?.attack?.timeMs, 1000),
            ratio(h?.chain, 4),
            ratio(h?.rage, 100),
            !!h?.reaction,
            !!h?.charging,
            ratio(h?.chargeMs, 750),
            !!h?.dodgeMs,
            !!h?.dodgeCooldownMs,
            !!h?.parryCooldownMs,
            !!h?.air,
            !!h?.follow,
            !!h?.counterMs,
            !!h?.bounceMs,
            !!h?.shortGrip,
            !!h?.berserkMs,
            nearTarget && !!m.shieldMs,
            nearTarget && ratio(M.cos(m.angle ?? 0), 1),
            nearTarget && ratio(M.sin(m.angle ?? 0), 1),
        );
        return out;
    }

    static choices(view, state) {
        return PolicySpace.#choices(view, state, false);
    }

    static choicesV2(view, state) {
        return PolicySpace.#choices(view, state, true);
    }

    static #choices(view, state, visibleOnly) {
        const { world, player: p, phase, hero: h, opponent, targets, loot, markers, walk } = data(view, visibleOnly);
        const rows = [];
        const add = (id, command) => rows.push({ id, command });
        if (state === 'dead') {
            add(18, rawAction('respawn', {}));
            return rows;
        }
        if (p.pending) {
            for (const [i, option] of ['shortcut', 'treasure'].entries()) {
                if (!world.open[option] || (world.open.shortcut && world.open.treasure)) {
                    add(16 + i, { type: 'world', intent: 'choose', option });
                }
            }
            return rows;
        }
        if (phase === 'village' && walk) {
            add(NAV.idle, stop);
            for (const name of TARGETS) {
                // The actual engine gate performs admission; no raw challenge action.
                const route = routeVillage(name, walk, p);
                add(NAV[name], { ...route, blockTravel: name === 'smith' || name === 'altar' });
            }
            if (walk.nearby === 'smith' && !walk.walk) {
                for (const [i, item] of ITEMS.entries()) {
                    if (ready(p, price(item, levelOf(p, item)))) {
                        add(22 + i, gearCommand('forge', item, p));
                    }
                }
            }
            if (walk.nearby === 'altar' && !walk.walk && p.altarTicks >= 14) {
                for (const item of ITEMS.filter((i) => Object.hasOwn(POWERS, i.id))) {
                    if (levelOf(p, item) >= 0 && !world.offerings[POWERS[item.id].slot]) {
                        add(58 + item.weapon, gearCommand('offer', item, p));
                    }
                }
            }
        }
        if (phase === 'village' || (phase === 'field' && h?.hp > 0 && canEquip(h))) {
            for (const [i, item] of ITEMS.entries()) {
                if (levelOf(p, item) >= 0) {
                    const equipped = isEquipped(p, item);
                    add((equipped ? 46 : 34) + i, gearCommand(equipped ? 'remove' : 'equip', item, p));
                }
            }
        }
        if (view.challenge && view.arena && view.challenge.playerId !== p.id && !shadowBlock(world, p)) {
            add(14, { type: 'shadow', intent: 'join', challengeId: view.challenge.id });
        }
        if (phase === 'field' && h) {
            if (visibleOnly) {
                // IDs 1/2 are unused in the field in V1; V2 assigns them to
                // generic minimap creature/drop navigation, respectively.
                if (markers[0]) {
                    add(1, fieldRoute(h, markers[0], world.open));
                }
                if (markers[1]) {
                    add(2, distance(h, markers[1]) < 30 ? input({}) : fieldRoute(h, markers[1], world.open));
                }
            }
            add(NAV.return, returnGate(h) ? input({}) : fieldRoute(h, closest(h, GATES), world.open));
            if (world.open.treasure && !world.open.claimed) {
                add(
                    NAV.chest,
                    nearbyField(h, world.open) === 'treasure'
                        ? { type: 'world', intent: 'interact' }
                        : fieldRoute(h, CHEST, world.open),
                );
            }
            for (const [i, goal] of targets.entries()) {
                if (goal) {
                    add(8 + i, fieldRoute(h, goal, world.open));
                }
            }
            for (const [i, goal] of loot.entries()) {
                if (goal) {
                    add(11 + i, distance(h, goal) < 30 ? input({}) : fieldRoute(h, goal, world.open));
                }
            }
        }
        if (phase === 'shadow' && h) {
            add(15, { type: 'shadow', intent: 'leave', challengeId: view.challenge.id });
        }
        if (h) {
            for (let i = 0; i < 5; i++) {
                for (let b = 0; b < BUTTONS.length; b++) {
                    // This is just the input vocabulary. The engine enforces stamina,
                    // recovery, contact, action windows and other physical constraints.
                    if (phase === 'shadow' && (b === 3 || b === 5)) {
                        continue;
                    }
                    const value = combatInput(h, opponent, phase, i, b);
                    add(
                        63 + i * BUTTONS.length + b,
                        phase === 'shadow'
                            ? { type: 'shadow', intent: 'control', challengeId: view.challenge.id, value }
                            : input(value),
                    );
                }
            }
            if (phase !== 'shadow') {
                for (let n = 1; n <= 3; n++) {
                    add(18 + n, { type: 'variant', n });
                }
            }
        }
        if (!rows.length) {
            add(NAV.idle, null);
        }
        return rows;
    }

    static teacherIndex(view, state, action, options = PolicySpace.choices(view, state)) {
        if (!action) {
            return options.find((o) => !o.command || o.id === NAV.idle)?.id ?? -1;
        }
        const { phase } = data(view);
        const isControl = (a) => a.type === 'input' || (a.type === 'shadow' && a.intent === 'control');
        let best = Infinity,
            result = -1;
        for (const row of options) {
            const a = row.command;
            if (!a || a.type !== action.type) {
                continue;
            }
            let cost;
            if (a.type === 'move') {
                cost = (a.x - action.x) ** 2 + (a.y - action.y) ** 2;
                // At a gate (or when waiting to forge/offer), keep the physical
                // destination rather than an artificial idle that blocks travel.
                if (row.id === NAV.idle) {
                    cost += 0.001;
                }
            } else if (isControl(a) && isControl(action)) {
                const v = action.value;
                const u = a.value;
                const flags = BUTTONS.filter(Boolean);
                cost =
                    flags.reduce((sum, flag) => sum + (Boolean(u[flag]) !== Boolean(v[flag]) ? 4 : 0), 0) +
                    ((u.moveX || 0) - (v.moveX || 0)) ** 2 +
                    ((u.moveY || 0) - (v.moveY || 0)) ** 2;
                if (
                    phase === 'field' &&
                    !v.attackPressed &&
                    !v.heavyPressed &&
                    !v.parryPressed &&
                    !v.dodge &&
                    !v.jump
                ) {
                    // When commands are geometrically tied, prefer a routing
                    // action because it remains useful around an obstacle.
                    cost += row.id >= 63 ? 0.001 : 0;
                }
            } else {
                cost = equalFields(a, action, ['intent', 'item', 'level', 'option', 'n', 'challengeId']) ? 0 : Infinity;
            }
            if (cost < best) {
                best = cost;
                result = row.id;
            }
        }
        return result;
    }
}
