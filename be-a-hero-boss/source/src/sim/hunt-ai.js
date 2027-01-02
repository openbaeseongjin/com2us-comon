import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { atCastle, castleGate, fieldLayout, groundHeight, hasLine, SCALE, villageGate } from './world-map.js';
import { STEP_MS } from './frame.js';
import { flightSeconds, leapHeight, leapPower, leapRange, LEAP_CHARGE_MS } from './leap.js';
import { ITEMS, UNARMED, levelOf } from './gear.js';
import { canEquip } from './core.js';
import { HUNT_TYPES } from './hunt.js';
import { castleStep, closest, distance, toward, villageStep, waypoint } from './field-route.js';
import { offeringFor, shouldReturn, villageDecision, wantedMaterials, wantsChallenge } from './village-ai.js';

// Estimate only the descending crossing at the destination elevation.
// The same field physics as for a human decides where the jump actually ends.
function chargeFor(h, goal, seed, metres) {
    const rise = groundHeight(goal.x, goal.y, seed) - groundHeight(h.x, h.y, seed);
    const target = metres - 4;
    for (let ms = LEAP_CHARGE_MS; ms >= 1000; ms -= STEP_MS) {
        const power = leapPower(ms);
        const fraction = (1 + M.sqrt(M.max(0, 1 - rise / leapHeight(power)))) / 2;
        const range = leapRange(power) * fraction;
        if (range > target) {
            continue;
        }
        // Allow time for touchdown. Short hops lose to running at 205 units/s.
        const cost = ms / 1000 + flightSeconds(power) * fraction + 0.15;
        return cost < (range * SCALE) / 205 ? ms : 0;
    }
    return 0;
}

function travelInput(p, goal, hunt, walk) {
    const h = p.battle.hero;
    if (h.leapPower) {
        // Don't reverse into the destination after passing directly above it.
        return h.vx * (goal.x - h.x) + h.vy * (goal.y - h.y) > 0 ? toward(h, goal) : {};
    }
    const d = distance(h, goal) / SCALE;
    const { seed, monsters } = hunt;
    // A runner-up has to leave the admission circle before charging again.
    const ground = () => (h.leapMs ? { jumpCancel: true } : walk());
    if (d < 20 || atCastle(h, seed) || (!h.leapMs && (!canEquip(h) || h.z || h.stamina < 12))) {
        return ground();
    }
    const homes = fieldLayout(seed).spawnById;
    const threatened = monsters.some(
        (m) =>
            m.hp &&
            ((m.victim === p.id && m.state !== 'idle') || distance(h, homes.get(m.id)) <= HUNT_TYPES[m.kind].aggro),
    );
    if (threatened) {
        return ground();
    }
    const ms = chargeFor(h, goal, seed, d);
    if (!ms) {
        return ground();
    }
    const dir = toward(h, goal);
    if (h.leapMs >= ms) {
        return dir;
    }
    // A trunk beside the takeoff point can block the entire ascent.
    const ahead = { x: h.x + dir.moveX * 3 * SCALE, y: h.y + dir.moveY * 3 * SCALE };
    if (!h.leapMs && !hasLine(h, ahead, seed, h.radius)) {
        return walk();
    }
    return { ...dir, jump: !h.leapMs, jumpHeld: true };
}

// Derive each decision from this seat's snapshot. Local scene changes have no part in travel.
export function fieldDecision(tick, seat, view) {
    const world = view.content.world;
    const p = world.players[seat];
    // Loot never forces a swap. A rival can spend a normal action to fill an empty slot.
    if (p.place === 'village' || (p.place === 'field' && canEquip(p.battle.hero))) {
        const available = ITEMS.find(
            (item) =>
                levelOf(p, item) >= 0 && (item.slot === 'weapon' ? p.weapon === UNARMED : !p.gear.worn[item.slot]),
        );
        if (available) {
            return { type: 'world', intent: 'equip', item: available.id, level: levelOf(p, available) };
        }
    }
    if (p.place === 'village' && view.walk) {
        return villageDecision(view, p);
    }
    if (p.place !== 'field') {
        return null;
    }
    const hero = p.battle.hero;
    const { monsters, drops, seed } = world.hunt;
    const input = (value) => ({ type: 'input', value });
    const travel = (goal, walk = () => toward(hero, waypoint(hero, goal, seed))) =>
        input(travelInput(p, goal, world.hunt, walk));
    // Keep enough health to survive the journey after crafting.
    const warning = monsters.find(
        (m) => m.victim === p.id && m.hp && !m.reaction && m.state === 'windup' && m.timerMs <= 300,
    );
    if (warning && !hero.dodgeMs && !hero.leapPower) {
        if (hero.leapMs) {
            return input({ jumpCancel: true });
        }
        const facing = { heading: M.atan2(warning.x - hero.x, hero.y - warning.y) };
        // F는 세 틱만 유효하므로 공격이 나오는 틱에 누른다. 낙인은 한 틱 먼저 구른다.
        if (warning.timerMs > (warning.pattern === 'smash' ? 100 : 50)) {
            return input(facing);
        }
        if (
            warning.pattern !== 'smash' &&
            (hero.weapon === 0 || hero.weapon === UNARMED) &&
            !hero.parryCooldownMs &&
            hero.stamina >= 20
        ) {
            return input({ ...facing, parryPressed: true });
        }
        if (!hero.parryMs && hero.stamina >= 30) {
            return input({ ...facing, ...toward(hero, warning), dodge: true });
        }
    }
    if (wantsChallenge(tick, seat, view, p)) {
        return travel(castleGate(seed), () => castleStep(p, seed, seat % 2));
    }
    if (shouldReturn(p, seat) || offeringFor(view, p)) {
        return travel(villageGate(seed), () => villageStep(hero, seed));
    }
    const wanted = wantedMaterials(p, seat);
    const need = (key) => !wanted.length || wanted.includes(key);
    const drop = closest(
        hero,
        drops.filter((d) => need(d.item) && distance(hero, d) < 165),
    );
    if (drop && !hero.leapPower) {
        return hero.leapMs ? input({ jumpCancel: true }) : distance(hero, drop) < 30 ? input({}) : travel(drop);
    }
    const alive = monsters.filter((m) => m.hp > 0);
    // Split the opening hunt across the nearby camps at the road fork.
    // Once any materials are collected, hunt the nearest available source.
    const prey = alive.filter((m) => need(HUNT_TYPES[m.kind].item));
    const opening = p.weapon === UNARMED && !p.bag.fang && !p.bag.shard;
    const preferred = opening && monsters[seat === 2 ? 5 : seat === 3 ? 1 : 0];
    const target = preferred?.hp ? preferred : (closest(hero, prey) ?? closest(hero, alive));
    if (!target) {
        return input(hero.leapMs ? { jumpCancel: true } : {});
    }
    const d = distance(hero, target);
    // Pushing into the wolf's nose cannot reach its centre. Measure from the body instead.
    const body = target.radius + target.halfLength;
    if (
        hero.leapMs ||
        hero.leapPower ||
        d > body + (hero.weapon === UNARMED ? 34 : 58) ||
        !hasLine(hero, target, seed)
    ) {
        return travel(target);
    }
    const smash = hero.chain >= 2 && hero.stamina > 19;
    return input({
        ...(d > body + 20 ? toward(hero, target) : {}),
        heading: M.atan2(target.x - hero.x, hero.y - target.y),
        attackPressed: !hero.attack && !smash,
        heavyPressed: !hero.attack && smash,
    });
}
