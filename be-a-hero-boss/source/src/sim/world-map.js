// All distances in simulation pixels. 40 px = 1 m. Renderers consume this
// layout directly so a moved wall cannot leave an invisible collider behind.
export const REGIONS = [
    { id: 'forest', name: '잿빛 숲', x: 0, y: 0, w: 1120, h: 1600 },
    { id: 'ruins', name: '잉걸 폐허', x: 1120, y: 0, w: 1120, h: 1600 },
];
export const GATES = [
    { x: 560, y: 1450, region: 'forest' },
    { x: 1680, y: 1450, region: 'ruins' },
];
export const CHEST = { x: 1830, y: 450 };
export const WALLS = [
    [1060, 460, 120, 240, 'ridge'],
    [1060, 700, 120, 200, 'seal'],
    [1060, 900, 120, 240, 'ridge'],
    [230, 1070, 130, 105, 'grove'],
    [780, 1010, 120, 140, 'grove'],
    [175, 490, 130, 95, 'grove'],
    [505, 485, 140, 115, 'grove'],
    [830, 445, 90, 115, 'grove'],
    [120, 830, 85, 100, 'grove'],
    [1320, 1000, 100, 130, 'rubble'],
    [1870, 1020, 130, 85, 'rubble'],
    [1380, 465, 110, 90, 'rubble'],
    [1600, 520, 100, 105, 'rubble'],
    [2000, 440, 90, 180, 'rubble'],
    [1980, 845, 100, 55, 'rubble'],
].map(([x, y, w, h, kind]) => ({ x, y, w, h, kind }));
export const SPAWNS = [
    ['wolf', 560, 1050],
    ['wolf', 335, 720],
    ['wolf', 760, 285],
    ['challenger', 795, 720],
    ['challenger', 1390, 750],
    ['challenger', 1680, 1050],
    ['ember', 1550, 265],
    ['ember', 1900, 680],
    ['ember', 1120, 240],
].map(([kind, x, y], i) => ({ id: 'spawn-' + i, kind, x, y, region: regionAt(x, y) }));
export function regionAt(x, y) {
    return REGIONS.find((r) => x >= r.x && x < r.x + r.w && y >= r.y && y <= r.y + r.h)?.id ?? REGIONS.at(-1).id;
}
export const GATE_WAIT_MS = 300;
export const RETURN_WIDTH = 86;
export const RETURN_FRONT = 50;
export function returnGate(hero) {
    return GATES.find((g) => Math.abs(hero.x - g.x) <= RETURN_WIDTH && hero.y >= g.y - RETURN_FRONT);
}
export function nearbyField(hero, open) {
    const near = (p, r) => (p.x - hero.x) ** 2 + (p.y - hero.y) ** 2 <= r * r;
    if (returnGate(hero)) {
        return 'village';
    }
    if (open.treasure && !open.claimed && near(CHEST, 100)) {
        return 'treasure';
    }
    return null;
}
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
export function clampField(body, open, previous = body) {
    const r = body.radius || 16;
    body.x = clamp(body.x, r, 2240 - r);
    body.y = clamp(body.y, r, 1600 - r);
    for (const wall of WALLS) {
        if (wall.kind === 'seal' && open.shortcut) {
            continue;
        }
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
export function hasLine(a, b, open) {
    for (const w of WALLS) {
        if (w.kind === 'seal' && open.shortcut) {
            continue;
        }
        let min = 0,
            max = 1;
        for (const axis of ['x', 'y']) {
            const d = b[axis] - a[axis],
                lo = w[axis] - a[axis],
                hi = lo + (axis === 'x' ? w.w : w.h);
            if (!d) {
                if (lo > 0 || hi < 0) {
                    min = 2;
                    break;
                }
                continue;
            }
            min = Math.max(min, Math.min(lo / d, hi / d));
            max = Math.min(max, Math.max(lo / d, hi / d));
        }
        if (min <= max) {
            return false;
        }
    }
    return true;
}
