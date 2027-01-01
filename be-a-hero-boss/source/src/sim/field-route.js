import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { clampField, fieldLayout, hasLine } from './world-map.js';

export const distance = (a, b) => M.hypot(a.x - b.x, a.y - b.y);
export const closest = (from, choices) =>
    choices.reduce((a, b) => (!a || distance(from, b) < distance(from, a) ? b : a), null);

// Build only the visibility edges A* visits. Replays and concurrent games can share
// immutable geometry but never a route chosen for another hunter or target.
const graphs = new WeakMap();
function visibilityGraph(seed) {
    const layout = fieldLayout(seed);
    if (!graphs.has(layout)) {
        const corners = layout.walls.flatMap(({ x, y, w, h }) =>
            [x - 28, x + w + 28].flatMap((cx) => [y - 28, y + h + 28].map((cy) => ({ x: cx, y: cy }))),
        );
        const links = [];
        function neighbors(i) {
            if (!links[i]) {
                links[i] = [];
                for (let j = 0; j < corners.length; j++) {
                    if (i !== j && hasLine(corners[i], corners[j], seed, 12)) {
                        links[i].push({ j, cost: distance(corners[i], corners[j]) });
                    }
                }
            }
            return links[i];
        }
        graphs.set(layout, { corners, neighbors });
    }
    return graphs.get(layout);
}

export function waypoint(h, goal, seed) {
    if (hasLine(h, goal, seed, 12)) {
        return goal;
    }
    // A drop can rest closer to a wall than the hero's centre can reach.
    const start = clampField({ x: h.x, y: h.y, radius: 16 }, seed);
    const end = clampField({ x: goal.x, y: goal.y, radius: 16 }, seed);
    if (hasLine(start, end, seed, 12)) {
        return end;
    }
    const { corners, neighbors } = visibilityGraph(seed);
    const costs = corners.map((c) => {
        const d = distance(start, c);
        return d >= 9 && hasLine(start, c, seed, 12) ? d : Infinity;
    });
    const estimates = corners.map((c) => distance(c, end));
    const first = corners.slice();
    const visited = new Uint8Array(corners.length);
    for (;;) {
        let i = -1,
            best = Infinity;
        for (let j = 0; j < corners.length; j++) {
            const cost = costs[j] + estimates[j];
            if (!visited[j] && cost < best) {
                best = cost;
                i = j;
            }
        }
        if (i < 0) {
            return end;
        }
        if (hasLine(corners[i], end, seed, 12)) {
            return first[i];
        }
        visited[i] = 1;
        for (const { j, cost } of neighbors(i)) {
            if (!visited[j] && costs[i] + cost < costs[j]) {
                costs[j] = costs[i] + cost;
                first[j] = first[i];
            }
        }
    }
}
export function toward(h, goal) {
    const d = distance(h, goal);
    return d < 6 ? {} : { moveX: (goal.x - h.x) / d, moveY: (goal.y - h.y) / d };
}
