import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { WALLS, hasLine } from './world-map.js';

export const distance = (a, b) => M.hypot(a.x - b.x, a.y - b.y);
export const closest = (from, choices) =>
    choices.reduce((a, b) => (!a || distance(from, b) < distance(from, a) ? b : a), null);

// Route around actual field geometry. Leave room for the body and one walking tick.
const corners = WALLS.flatMap(({ x, y, w, h }) =>
    [x - 28, x + w + 28].flatMap((cx) => [y - 28, y + h + 28].map((cy) => ({ x: cx, y: cy }))),
);
function clear(a, b, open) {
    return [-12, 12].every((x) =>
        [-12, 12].every((y) => hasLine({ x: a.x + x, y: a.y + y }, { x: b.x + x, y: b.y + y }, open)),
    );
}
const routes = new Map();
export class FieldRoutePlan {
    #hero;
    #open;
    #origins;
    constructor(hero, open) {
        this.#hero = hero;
        this.#open = open;
    }
    waypoint(goal) {
        const h = this.#hero;
        const open = this.#open;
        if (clear(h, goal, open)) {
            return goal;
        }
        if (!routes.has(open.shortcut)) {
            routes.set(
                open.shortcut,
                corners.map((a) => corners.map((b) => (clear(a, b, open) ? distance(a, b) : Infinity))),
            );
            const d = routes.get(open.shortcut);
            for (let k = 0; k < d.length; k++) {
                for (let i = 0; i < d.length; i++) {
                    for (let j = 0; j < d.length; j++) {
                        d[i][j] = Math.min(d[i][j], d[i][k] + d[k][j]);
                    }
                }
            }
        }
        const graph = routes.get(open.shortcut);
        const ends = corners.map((c) => (clear(c, goal, open) ? distance(c, goal) : Infinity));
        let best = Infinity,
            next = goal;
        this.#origins ??= corners.map((c) => {
            const d = distance(h, c);
            return d < 9 || !clear(h, c, open) ? Infinity : d;
        });
        for (const [i, c] of corners.entries()) {
            const d = this.#origins[i];
            if (!Number.isFinite(d)) {
                continue;
            }
            let tail = Infinity;
            for (let j = 0; j < ends.length; j++) {
                tail = Math.min(tail, graph[i][j] + ends[j]);
            }
            const cost = d + tail;
            if (cost < best) {
                best = cost;
                next = c;
            }
        }
        return next;
    }
}

export function waypoint(h, goal, open) {
    return new FieldRoutePlan(h, open).waypoint(goal);
}

export function toward(h, goal) {
    const d = distance(h, goal);
    return d < 6 ? {} : { moveX: (goal.x - h.x) / d, moveY: (goal.y - h.y) / d };
}
