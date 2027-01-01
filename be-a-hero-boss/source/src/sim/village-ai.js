import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { ITEMS, UNARMED, levelOf, isEquipped, price, ready } from './gear.js';
import { STEP_MS } from './frame.js';
import { EXITS, LANDMARKS } from './village.js';
import { POWERS } from './offerings.js';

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
const helm = ITEMS.find((item) => item.id === 'helm');
// Each rival commits to a different amount of insurance before leaving for
// the castle. Never spend the last few fangs on boots instead of a weapon.
function protection(p, seat) {
    if (p.weapon === UNARMED || seat === 1) {
        return null;
    }
    const level = levelOf(p, helm);
    return level < (seat === 3 ? 1 : 0) ? price(helm, level) : null;
}
export function wantedMaterials(p, seat) {
    if (p.weapon === UNARMED) {
        return ['fang', 'shard'];
    }
    const cost = protection(p, seat);
    if (cost) {
        return Object.keys(cost).filter((key) => p.bag[key] < cost[key]);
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
export function shouldReturn(p, seat) {
    const item = order(p);
    if (p.weapon === UNARMED) {
        return item?.slot === 'weapon';
    }
    const cost = protection(p, seat);
    if (cost) {
        return ready(p, cost);
    }
    return (
        !!item &&
        (item.slot === 'weapon' || p.hp < 22 || Object.values(p.bag).reduce((sum, count) => sum + count, 0) >= 6)
    );
}

// Protect our equipped weapon. A rival with little health is less of a
// threat, and any power we give the boss will persist on our own attempt.
export function offeringFor(view, p) {
    if (!view.challenge || !view.arena || p.weapon === UNARMED || view.challenge.playerId === p.id) {
        return null;
    }
    const { hero, boss } = view.arena;
    if (
        hero.hp <= 0 ||
        boss.hp <= 0 ||
        boss.hp > 0.8 * boss.maxHp ||
        (hero.hp < 0.35 * hero.maxHp && boss.hp > 0.2 * boss.maxHp)
    ) {
        return null;
    }
    const { offerings } = view.content.world;
    return ITEMS.find(
        (item) =>
            item.slot === 'weapon' && !isEquipped(p, item) && levelOf(p, item) >= 0 && !offerings[POWERS[item.id].slot],
    );
}

// Different preparation windows give the first hunter a reason to rush and
// later hunters more chances to forge armor. A taken-over seat uses the same rule.
const preparationSeconds = [45, 33, 50, 65];
export function wantsChallenge(tick, seat, view, p) {
    return (
        !view.challenge &&
        p.weapon !== UNARMED &&
        !protection(p, seat) &&
        tick * STEP_MS >= preparationSeconds[seat] * 1000
    );
}
const stop = { type: 'move', x: 0, y: 0 };
function toward(walk, [x, y]) {
    const dx = x - walk.x,
        dy = y - walk.y,
        d = M.hypot(dx, dy);
    return d === 0 ? stop : { type: 'move', x: dx / d, y: dy / d };
}
// Follow the town's central street and approach each counter from its open side.
function visit(walk, target) {
    const { x, y } = LANDMARKS.find((point) => point.id === target);
    return toward(walk, [M.abs(walk.y - y) > 55 ? EXITS[0].x : x, y]);
}

export function visitAltar(walk, p, item) {
    if (walk.nearby !== 'altar') {
        return visit(walk, 'altar');
    }
    if (walk.walk || p.altarTicks < 14) {
        return stop;
    }
    return { type: 'world', intent: 'offer', item: item.id, level: levelOf(p, item) };
}

export function northGate(walk) {
    const exit = EXITS[0];
    return toward(walk, [exit.x, exit.y - 12]);
}

export function toSmith(walk) {
    return visit(walk, 'smith');
}

export function villageDecision(view, p) {
    const { walk } = view;
    const { nearby } = walk;
    const offering = offeringFor(view, p);
    if (offering) {
        return visitAltar(walk, p, offering);
    }
    const item = order(p);
    if (item) {
        if (nearby === 'smith') {
            if (walk.walk) {
                return stop;
            }
            return { type: 'world', intent: 'forge', item: item.id, level: levelOf(p, item) };
        }
        return toSmith(walk);
    }
    return northGate(walk);
}
