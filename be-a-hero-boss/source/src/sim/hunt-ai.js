import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { hasLine } from './world-map.js';
import { ITEMS, UNARMED, levelOf } from './gear.js';
import { canEquip } from './core.js';
import { HUNT_TYPES } from './hunt.js';
import { castleStep, closest, distance, toward, villageStep, waypoint } from './field-route.js';
import { offeringFor, shouldReturn, villageDecision, wantedMaterials, wantsChallenge } from './village-ai.js';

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
    const walk = (goal) => input(toward(hero, waypoint(hero, goal, seed)));
    // Keep enough health to survive the journey after crafting.
    const warning = monsters.find(
        (m) => m.victim === p.id && m.hp && !m.reaction && m.state === 'windup' && m.timerMs <= 300,
    );
    if (warning && !hero.dodgeMs) {
        const facing = { heading: M.atan2(warning.x - hero.x, hero.y - warning.y) };
        if (warning.timerMs > 100) {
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
        return input(castleStep(p, seed, seat % 2));
    }
    if (shouldReturn(p) || offeringFor(view, p)) {
        return input(villageStep(hero, seed));
    }
    const wanted = wantedMaterials(p);
    const need = (key) => !wanted.length || wanted.includes(key);
    const drop = closest(
        hero,
        drops.filter((d) => need(d.item) && distance(hero, d) < 165),
    );
    if (drop) {
        return distance(hero, drop) < 30 ? input({}) : walk(drop);
    }
    const alive = monsters.filter((m) => m.hp > 0);
    // Split the opening hunt across the nearby camps at the road fork.
    // Once any materials are collected, hunt the nearest available source.
    const prey = alive.filter((m) => need(HUNT_TYPES[m.kind].item));
    const opening = p.weapon === UNARMED && !p.bag.fang && !p.bag.shard;
    const preferred = opening && monsters[seat === 2 ? 5 : seat === 3 ? 1 : 0];
    const target = preferred?.hp ? preferred : (closest(hero, prey) ?? closest(hero, alive));
    if (!target) {
        return input({});
    }
    const d = distance(hero, target);
    // Pushing into the wolf's nose cannot reach its centre. Measure from the body instead.
    const body = target.radius + target.halfLength;
    if (d > body + (hero.weapon === UNARMED ? 34 : 58) || !hasLine(hero, target, seed)) {
        return walk(target);
    }
    const smash = hero.chain >= 2 && hero.stamina > 19;
    return input({
        ...(d > body + 20 ? toward(hero, target) : {}),
        heading: M.atan2(target.x - hero.x, hero.y - target.y),
        attackPressed: !hero.attack && !smash,
        heavyPressed: !hero.attack && smash,
    });
}
