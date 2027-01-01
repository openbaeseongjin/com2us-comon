import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { EXITS } from './village.js';
import { GATE_WAIT_MS, atCastle, castleGate, hasLine, returnGate, roadX, villageToField } from './world-map.js';

export const distance = (a, b) => M.hypot(a.x - b.x, a.y - b.y);
export const closest = (from, choices) =>
    choices.reduce((a, b) => (!a || distance(from, b) < distance(from, a) ? b : a), null);

export function toward(h, goal) {
    const d = distance(h, goal);
    return d < 6 ? {} : { moveX: (goal.x - h.x) / d, moveY: (goal.y - h.y) / d };
}

// The two surveyed roads handle long-distance travel. Only search the immediate
// neighbourhood if a trunk or rock obstructs an approach to a nearby clearing.
function localStep(h, goal, seed) {
    // Keep obstacle queries local when the two paths diverge across the valley.
    const length = distance(h, goal);
    if (length > 640) {
        goal = { x: h.x + ((goal.x - h.x) * 640) / length, y: h.y + ((goal.y - h.y) * 640) / length };
    }
    if (hasLine(h, goal, seed, 12)) {
        return goal;
    }
    const step = 60;
    const open = [{ point: h, cost: 0, estimate: distance(h, goal) }];
    const seen = new Map();
    for (let n = 0; n < 48 && open.length; n++) {
        let best = 0;
        for (let i = 1; i < open.length; i++) {
            if (open[i].estimate < open[best].estimate) {
                best = i;
            }
        }
        const [current] = open.splice(best, 1);
        if (current.first && hasLine(current.point, goal, seed, 12)) {
            return current.first;
        }
        const x = Math.round(current.point.x / step) * step;
        const y = Math.round(current.point.y / step) * step;
        for (let u = x - step; u <= x + step; u += step) {
            for (let v = y - step; v <= y + step; v += step) {
                const point = { x: u, y: v };
                const d = distance(current.point, point);
                const cost = current.cost + d;
                const key = u + ',' + v;
                if (d < 12 || seen.get(key) <= cost || !hasLine(current.point, point, seed, 12)) {
                    continue;
                }
                seen.set(key, cost);
                open.push({ point, first: current.first ?? point, cost, estimate: cost + distance(point, goal) });
            }
        }
    }
    return goal;
}

function closestRoad(point, seed) {
    const a = M.abs(point.x - roadX(point.y, 'forest', seed));
    const b = M.abs(point.x - roadX(point.y, 'ruins', seed));
    return a < b ? 'forest' : 'ruins';
}

// Sample a few metres ahead each tick. No path cursor or cached decision is
// needed on rollback, possession changes or the return trip to the smith.
export function waypoint(h, goal, seed, road) {
    const dy = goal.y - h.y;
    if (M.abs(dy) <= 160 || distance(h, goal) <= 640) {
        return localStep(h, goal, seed);
    }
    const y = h.y + (dy > 0 ? 150 : -150);
    return localStep(h, { x: roadX(y, road ?? closestRoad(goal, seed), seed), y }, seed);
}

export function castleStep(player, seed, lane = 0) {
    const h = player.battle.hero;
    if (atCastle(h, seed)) {
        return player.waitMs >= GATE_WAIT_MS ? { moveY: 1 } : {};
    }
    const goal = castleGate(seed);
    return toward(h, waypoint(h, goal, seed, lane ? 'forest' : 'ruins'));
}

export function villageStep(h, seed) {
    const goal = villageToField({ ...EXITS[0].arrival, angle: M.PI / 2 }, seed);
    if (returnGate(h, seed)) {
        return { moveX: M.cos(goal.angle), moveY: M.sin(goal.angle) };
    }
    return toward(h, waypoint(h, goal, seed, closestRoad(h, seed)));
}
