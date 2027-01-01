import { statelessRandom } from '../../vendor/gamekit/deterministic.js';

// Distances are simulation pixels (40 px per metre). Only the seed travels with a snapshot.
export const FIELD_WIDTH = 4480;
export const FIELD_HEIGHT = 3200;
const half = FIELD_WIDTH / 2;
export const REGIONS = [
    { id: 'forest', name: '잿빛 숲', x: 0, y: 0, w: half, h: FIELD_HEIGHT },
    { id: 'ruins', name: '잉걸 폐허', x: half, y: 0, w: half, h: FIELD_HEIGHT },
];
export const GATES = REGIONS.map(({ id, x }) => ({ x: x + half / 2, y: FIELD_HEIGHT - 150, region: id }));

function generate(seed) {
    let index = 0;
    const roll = (n) => statelessRandom(seed, ++index) % n;
    const spawns = [];
    const walls = [];
    const add = (kind, x, y) => spawns.push({ id: 'spawn-' + spawns.length, kind, x, y, region: regionAt(x, y) });

    // Keep a first encounter within walking distance of each entrance. Shuffle the remaining
    // clearings independently in each biome, leaving room for a full charge between packs.
    const pools = REGIONS.map(({ x }) => {
        const cells = [];
        for (let row = 0; row < 5; row++) {
            for (let col = 0; col < 4; col++) {
                if (row === 4 && (col === 1 || col === 2)) {
                    continue;
                }
                cells.push({ x: x + 280 + 560 * col + roll(121) - 60, y: 300 + 600 * row + roll(141) - 70 });
            }
        }
        return cells;
    });
    function place(kind, side) {
        const pool = pools[side];
        const [site] = pool.splice(roll(pool.length), 1);
        add(kind, site.x, site.y);
    }
    add('wolf', GATES[0].x, GATES[0].y - 400);
    place('wolf', 0);
    place('wolf', 0);
    place('challenger', 0);
    place('challenger', 1);
    add('challenger', GATES[1].x, GATES[1].y - 400);
    place('ember', 1);
    place('ember', 1);
    place('ember', 1);
    for (const kind of ['wolf', 'wolf', 'wolf', 'wolf', 'wolf', 'challenger', 'challenger', 'challenger']) {
        place(kind, 0);
    }
    for (const kind of ['challenger', 'challenger', 'challenger', 'ember', 'ember', 'ember', 'ember']) {
        place(kind, 1);
    }

    // Disjoint solid islands with walkable margins cannot enclose a gate or split the field.
    // Reserve wider space at the entrances and around each hunting ground.
    const fits = ({ x, y, w, h }) =>
        y + h <= FIELD_HEIGHT - 150 &&
        walls.every((a) => x + w + 150 <= a.x || a.x + a.w + 150 <= x || y + h + 150 <= a.y || a.y + a.h + 150 <= y) &&
        spawns.every((a) => a.x < x - 180 || a.x > x + w + 180 || a.y < y - 190 || a.y > y + h + 190) &&
        GATES.every((g) => y + h < g.y - 650 || x > g.x + 300 || x + w < g.x - 300);
    // Stagger the central ridges. Every gap is a permanent crossing.
    for (let y = 190 + roll(160); y < FIELD_HEIGHT - 480; y += 670 + roll(240)) {
        const ridge = { x: half - 64, y, w: 128, h: 260 + roll(190), kind: 'ridge' };
        if (fits(ridge)) {
            walls.push(ridge);
        }
    }
    for (const region of REGIONS) {
        let count = 0;
        for (let attempt = 0; attempt < 500 && count < 20; attempt++) {
            const long = 200 + roll(320),
                short = 85 + roll(90);
            const [w, h] = roll(2) ? [long, short] : [short, long];
            const x = region.x + 150 + roll(half - w - 300);
            const y = 150 + roll(FIELD_HEIGHT - h - 300);
            const wall = { x, y, w, h, kind: region.id === 'forest' ? 'grove' : 'rubble' };
            if (fits(wall)) {
                walls.push(wall);
                count++;
            }
        }
    }
    return { walls, spawns, spawnById: new Map(spawns.map((site) => [site.id, site])) };
}
const layouts = new Map();
export function fieldLayout(seed = 1) {
    if (!layouts.has(seed)) {
        if (layouts.size >= 8) {
            layouts.delete(layouts.keys().next().value);
        }
        layouts.set(seed, generate(seed));
    }
    return layouts.get(seed);
}
export function regionAt(x, y) {
    return REGIONS.find((r) => x >= r.x && x < r.x + r.w && y >= r.y && y <= r.y + r.h)?.id ?? REGIONS.at(-1).id;
}
export const GATE_WAIT_MS = 300;
export const RETURN_WIDTH = 86;
export const RETURN_FRONT = 50;
export function returnGate(hero) {
    return GATES.find((g) => Math.abs(hero.x - g.x) <= RETURN_WIDTH && hero.y >= g.y - RETURN_FRONT);
}
export function nearbyField(hero) {
    return returnGate(hero) ? 'village' : null;
}
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
export function clampField(body, seed, previous = body) {
    const r = body.radius || 16;
    body.x = clamp(body.x, r, FIELD_WIDTH - r);
    body.y = clamp(body.y, r, FIELD_HEIGHT - r);
    for (const wall of fieldLayout(seed).walls) {
        const l = wall.x - r,
            t = wall.y - r,
            b = wall.y + wall.h + r,
            right = wall.x + wall.w + r;
        if (body.x <= l || body.x >= right || body.y <= t || body.y >= b) {
            continue;
        }
        if (previous.x <= l) {
            body.x = l;
        } else if (previous.x >= right) {
            body.x = right;
        } else if (previous.y <= t) {
            body.y = t;
        } else if (previous.y >= b) {
            body.y = b;
        } else {
            const nearest = Math.min(body.x - l, right - body.x, body.y - t, b - body.y);
            if (nearest === body.x - l) {
                body.x = l;
            } else if (nearest === right - body.x) {
                body.x = right;
            } else {
                body.y = nearest === body.y - t ? t : b;
            }
        }
    }
    return body;
}
export function hasLine(a, b, seed, clearance = 0) {
    const dx = b.x - a.x,
        dy = b.y - a.y;
    const left = Math.min(a.x, b.x) - clearance,
        right = Math.max(a.x, b.x) + clearance;
    const top = Math.min(a.y, b.y) - clearance,
        bottom = Math.max(a.y, b.y) + clearance;
    for (const w of fieldLayout(seed).walls) {
        if (right < w.x || left > w.x + w.w || bottom < w.y || top > w.y + w.h) {
            continue;
        }
        // The bounding box check already resolves parallel segments.
        if (!dx || !dy) {
            return false;
        }
        const x1 = (w.x - clearance - a.x) / dx,
            x2 = (w.x + w.w + clearance - a.x) / dx;
        const y1 = (w.y - clearance - a.y) / dy,
            y2 = (w.y + w.h + clearance - a.y) / dy;
        if (Math.max(Math.min(x1, x2), Math.min(y1, y2)) <= Math.min(Math.max(x1, x2), Math.max(y1, y2))) {
            return false;
        }
    }
    return true;
}
