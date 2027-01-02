import { HUNT_TYPES } from '../../src/sim/hunt.js';
import { atCastle, hasLine } from '../../src/sim/world-map.js';
import { northGate } from '../../src/sim/village-ai.js';

import { castleStep, distance, closest, waypoint, toward, villageStep } from '../../src/sim/field-route.js';

export function castleAction(view, p, lane = 0) {
    if (p.place !== 'field') {
        return northGate(view.walk);
    }
    const wait = view.challenge && atCastle(p.battle.hero, view.content.world.hunt.seed);
    return { type: 'input', value: wait ? {} : castleStep(p, view.content.world.hunt.seed, lane) };
}

export function createFieldPilot(item) {
    let nextStrike = 0;
    return (world, p) => {
        const h = p.battle.hero;
        const { monsters, drops, seed } = world.hunt;
        const need = (key) => p.bag[key] < item.craft[key];
        const home = !Object.keys(item.craft).some(need);
        if (home) {
            return villageStep(h, seed);
        }
        const threat = monsters.find(
            (m) =>
                m.hp &&
                m.victim === p.id &&
                m.state === 'windup' &&
                m.timerMs <= (m.pattern === 'smash' ? 100 : 50) &&
                !m.reaction,
        );
        if (threat && !h.reaction && !h.dodgeMs) {
            if (threat.pattern === 'smash') {
                if (Math.hypot(threat.targetX - h.x, threat.targetY - h.y) < threat.range + h.radius) {
                    return { ...toward(h, threat), dodge: true };
                }
            } else if (!h.parryCooldownMs && h.stamina >= 20) {
                return { heading: Math.atan2(threat.x - h.x, h.y - threat.y), parryPressed: true };
            }
        }
        const drop = closest(
            h,
            drops.filter((t) => need(t.item)),
        );
        const prey = monsters.filter((m) => m.hp && need(HUNT_TYPES[m.kind].item));
        // Finish metalwork first. The third kill in the ruins can yield two hearts.
        const target =
            closest(
                h,
                prey.filter((m) => m.kind !== 'ember'),
            ) ?? closest(h, prey);
        const goal = drop ?? target;
        if (!goal) {
            return {};
        }
        const d = distance(h, goal);
        if (goal === target && d < 75 && hasLine(h, goal, seed)) {
            const attack = world.tick >= nextStrike && d <= goal.radius + goal.halfLength + 34 && !h.reaction;
            if (attack) {
                nextStrike = world.tick + 3;
            }
            // A two-punch follow-up costs 16; reserve 20 for a last-moment guard.
            const smash = h.chain >= 2 && h.stamina >= 38;
            return {
                ...(d > goal.radius + goal.halfLength + 20 ? toward(h, goal) : {}),
                heading: Math.atan2(goal.x - h.x, h.y - goal.y),
                attackPressed: attack && !smash,
                heavyPressed: attack && smash,
            };
        }
        if (goal === drop && d < 30) {
            return {};
        }
        const point = waypoint(h, goal, seed);
        return { ...toward(h, point), dodge: distance(h, point) > 250 && h.stamina >= 75 && !h.dodgeCooldownMs };
    };
}
