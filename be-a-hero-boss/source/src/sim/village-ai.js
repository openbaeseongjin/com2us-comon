import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { ITEMS, UNARMED, levelOf, isEquipped, price, ready } from './gear.js';
import { STEP_MS } from './frame.js';
import { GATE_WAIT_MS } from './world-map.js';

// Only buy gear we will wear. Avoid making a spare weapon while the current
// one still needs materials, or repeatedly replacing the same accessory.
function plans(p) {
    return ITEMS.filter((item) => {
        const empty = item.slot === 'weapon' ? p.weapon === UNARMED : !p.gear.worn[item.slot];
        return ((empty && levelOf(p, item) < 0) || isEquipped(p, item)) && price(item, levelOf(p, item));
    });
}
function order(p) {
    return plans(p).find((item) => ready(p, price(item, levelOf(p, item))));
}
export function wantedMaterials(p) {
    if (p.weapon === UNARMED) {
        return ['fang', 'shard'];
    }
    const needed = new Set();
    for (const item of plans(p)) {
        for (const [key, n] of Object.entries(price(item, levelOf(p, item)))) {
            if (p.bag[key] < n) {
                needed.add(key);
            }
        }
    }
    return [...needed];
}
export function shouldReturn(p) {
    const item = order(p);
    return !!item && (item.slot === 'weapon' || p.hp < 22 || p.bag.fang + p.bag.shard + p.bag.heart >= 6);
}

// Different preparation windows give the first hunter a reason to rush and
// later hunters more chances to forge armor. A taken-over seat uses the same rule.
const preparationSeconds = [45, 33, 50, 65];
export function wantsChallenge(tick, seat, view, p) {
    return !view.challenge && p.weapon !== UNARMED && tick * STEP_MS >= preparationSeconds[seat] * 1000;
}
// The benchmark follows the same streets as the villagers. Waypoints only
// describe movement input; the village owns collision and gate activation.
export function villageRoute(target, walk) {
    const fromSmith = walk.x < 330;
    switch (target) {
        case 'forest':
            return [
                ...(fromSmith
                    ? [
                          [436, 268],
                          [436, 412],
                      ]
                    : []),
                [681, 396],
                [1008, 395],
            ];
        case 'ruins':
            return [
                ...(fromSmith
                    ? [
                          [436, 268],
                          [436, 412],
                      ]
                    : []),
                [560, 668],
            ];
        case 'smith':
            return [walk.x > 800 ? [717, 268] : [436, 412], [436, 268], [294, 268]];
        case 'boss':
            return fromSmith
                ? [
                      [432, 268],
                      [555, 150],
                  ]
                : [
                      [497, 374],
                      [497, 275],
                      [555, 150],
                  ];
        default:
            throw new Error('Unknown village destination');
    }
}
const stop = { type: 'move', x: 0, y: 0 };
function toward(walk, [x, y]) {
    const dx = x - walk.x,
        dy = y - walk.y,
        d = M.hypot(dx, dy);
    return d === 0 ? stop : { type: 'move', x: dx / d, y: dy / d };
}
function northGate(walk, p) {
    const { x, y, nearby } = walk;
    if (nearby === 'boss') {
        // Losing the same-tick draw leaves the gate timer filled until we move.
        return p.waitMs >= GATE_WAIT_MS ? { type: 'move', x: 0, y: 1 } : stop;
    }
    if (x < 427 && y > 225) {
        return toward(walk, [432, 268]);
    }
    if (x > 724 && y > 275) {
        return toward(walk, [717, 268]);
    }
    if (x < 635 && y > 380) {
        return toward(walk, [497, 374]);
    }
    if (x < 635 && y > 281) {
        return toward(walk, [497, 275]);
    }
    return toward(walk, [555, 150]);
}
export function villageDecision(tick, seat, view, p) {
    const { walk } = view;
    const { x, y, nearby } = walk;
    if (p.weapon === UNARMED) {
        const available = ITEMS.find((i) => i.slot === 'weapon' && levelOf(p, i) >= 0);
        if (available) {
            return { type: 'weapon', weapon: available.weapon };
        }
    }
    const item = order(p);
    if (item) {
        if (nearby === 'smith') {
            if (walk.walk) {
                return stop;
            }
            return { type: 'world', intent: 'forge', item: item.id, level: levelOf(p, item) };
        }
        // Derive our next turn from the current location, not a local route
        // cursor which a rollback or control handoff could leave stale.
        const [entry, corner, smith] = villageRoute('smith', walk);
        if (x > 724 && y > 275) {
            return toward(walk, [717, 268]);
        }
        if (x > 635 || y < 279) {
            return toward(walk, x > 443 ? corner : smith);
        }
        if (y > 419) {
            return toward(walk, entry);
        }
        return toward(walk, corner);
    }
    if (wantsChallenge(tick, seat, view, p)) {
        return northGate(walk, p);
    }
    // If another player entered while we were walking north, take the
    // western lane back around the monument and keep hunting.
    if (y < 290 && x > 505 && x < 635) {
        return toward(walk, [497, 275]);
    }
    if (y < 390 && x >= 446 && x <= 505) {
        return toward(walk, [497, 396]);
    }
    const target = seat % 2 ? 'ruins' : 'forest';
    if (nearby === (target === 'forest' ? 'hunt' : 'ruins')) {
        return stop;
    }
    if (x < 429 && y < 310) {
        return toward(walk, [436, 268]);
    }
    if (x < 446 && y < 390) {
        return toward(walk, [436, 412]);
    }
    const exit = villageRoute(target, walk).at(-1);
    if (target === 'ruins') {
        if (x > 705) {
            return toward(walk, [650, 400]);
        }
        if (x > 580 || x < 540) {
            return toward(walk, [560, 576]);
        }
    } else if (x < 680 && (y > 413 || y < 384)) {
        return toward(walk, [x, 396]);
    }
    return toward(walk, exit);
}
