import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { generate, R, STEP, clamp } from './overworld/terrain.js';
import { planJourney } from './overworld/journey.js';
import { habitats } from './overworld/ecology.js';
import { placeCrags } from './overworld/massif.js';
import { canopy } from './overworld/forest.js';
import { townBlocks } from './overworld/town.js';

export const SCALE = 40,
    FIELD_WIDTH = R * 2 * SCALE,
    FIELD_HEIGHT = FIELD_WIDTH,
    GRID_STEP = STEP * SCALE;
export const GATE_WAIT_MS = 300,
    RETURN_WIDTH = 180,
    RETURN_FRONT = 6;
export const REGIONS = [
    { id: 'forest', name: '잿빛 숲' },
    { id: 'ruins', name: '잉걸 폐허' },
];
export const toField = (x, z) => ({ x: x * SCALE + 560, y: z * SCALE + 408 });
export const toMetres = (x, y) => ({ x: (x - 560) / SCALE, z: (y - 408) / SCALE });
export const LIMITS = { minX: 560 - R * SCALE, maxX: 560 + R * SCALE, minY: 408 - R * SCALE, maxY: 408 + R * SCALE };
const maps = new Map();
export function fieldLayout(seed = 1, baked) {
    if (!maps.has(seed)) {
        if (maps.size >= 2) {
            maps.delete(maps.keys().next().value);
        }
        maps.set(seed, createLayout(seed, baked));
    }
    return maps.get(seed);
}
function createLayout(seed, baked) {
    const w = generate(seed, baked);
    const q = (w.journey = planJourney(w, !!baked));
    q.rocks = placeCrags(w);
    q.blocks = townBlocks(w);
    const spawns = [];
    // Match the original pools (forest 8 wolves + 4 challengers, ruins 5 challengers + 7 embers).
    function place(kind, region, station, offset) {
        const z = q.startZ - station;
        const lane = region === 'forest' ? 1 : 0;
        // Keep each camp inside its own shared region at tight bends.
        const centre = q.road(z, lane);
        const split = (centre + q.road(z, 1 - lane)) * 0.5;
        const x = lane ? M.min(centre + offset, split - 1) : M.max(centre + offset, split + 1);
        spawns.push({ id: 'spawn-' + spawns.length, kind, region, ...toField(x, z) });
    }
    const wolf = (s, x = -7) => place('wolf', 'forest', s, x);
    const knight = (s, x = 7) => place('challenger', 'ruins', s, x);
    const ember = (s, x = 8) => place('ember', 'ruins', s, x);
    wolf(90);
    wolf(109);
    wolf(178, -12);
    place('challenger', 'forest', 370, 13);
    knight(555, 12);
    knight(90);
    ember(697);
    ember(773, -12);
    ember(641);
    for (const s of [159, 198, 513, 532, 551]) {
        wolf(s);
    }
    for (const s of [350, 390, 440]) {
        place('challenger', 'forest', s, -8);
    }
    for (const s of [109, 298, 535]) {
        knight(s);
    }
    for (const s of [662, 717, 754, 792]) {
        ember(s);
    }
    const reserved = q.reserved;
    q.reserved = (x, z) =>
        reserved(x, z) || spawns.some((m) => M.abs(m.y - 408 - z * SCALE) < 295 && M.abs(m.x - 560 - x * SCALE) < 295);
    const rockList = q.rocks.map((r, i) => ({
        ...toField(r.x, r.z),
        id: 'rock' + i,
        radius: r.radius * SCALE,
        kind: 'rock',
    }));
    const { x, z } = q.worldPoint(0, -12.6);
    const gate = { ...toField(x, z), region: 'forest', radius: RETURN_WIDTH };
    const castle = { ...toField(q.gate.x, q.gate.z), radius: 88 };
    const staticBoxes = q.blocks.map((b, i) => {
        const point = q.worldPoint(b.x, b.z);
        return { ...toField(point.x, point.z), w: b.w * SCALE, h: b.d * SCALE, angle: q.yaw, id: 'town' + i };
    });
    // The safe street is simulated by Village. Keep field bodies behind the
    // handover strip even if a long roll passes the threshold mid-action.
    const street = q.worldPoint(0, -4.35);
    staticBoxes.push({
        ...toField(street.x, street.z),
        w: 14.8 * SCALE,
        h: 15.6 * SCALE,
        angle: q.yaw,
        id: 'upper-street',
    });
    staticBoxes.push({ ...toField(q.castle.x, q.castle.z), w: 186 * SCALE, h: 130 * SCALE, angle: 0, id: 'castle' });
    let eco, trees, obstacles;
    Object.defineProperties(w, {
        eco: {
            get() {
                return (eco ??= habitats(w));
            },
        },
        canopy: {
            get() {
                return (trees ??= canopy(w, w.eco));
            },
        },
    });
    return {
        terrain: w,
        spawns,
        spawnById: new Map(spawns.map((s) => [s.id, s])),
        gate,
        castle,
        rockList,
        staticBoxes,
        get obstacles() {
            return (obstacles ??= nearbyObstacles(spawns[0].x, spawns[0].y, 100 * SCALE, seed));
        },
    };
}
export function groundHeight(x, y, seed) {
    return fieldLayout(seed).terrain.ground((x - 560) / SCALE, (y - 408) / SCALE);
}
export function villageGate(seed) {
    return fieldLayout(seed).gate;
}
export function castleGate(seed) {
    return fieldLayout(seed).castle;
}
export function villageToField(p, seed) {
    const q = fieldLayout(seed).terrain.journey,
        at = q.worldPoint((p.x - 560) / SCALE, (p.y - 576) / SCALE);
    return { ...toField(at.x, at.z), angle: (p.angle ?? -M.PI / 2) + q.yaw };
}
export function fieldToVillage(p, seed) {
    const q = fieldLayout(seed).terrain.journey,
        at = q.villagePoint((p.x - 560) / SCALE, (p.y - 408) / SCALE);
    return { x: 560 + at.x * SCALE, y: 576 + at.z * SCALE, angle: (p.angle ?? 0) - q.yaw };
}
export function returnGate(p, seed) {
    const a = fieldToVillage(p, seed);
    // Quantise in local pixels so a sub-pixel physics round-trip cannot lose an edge crossing.
    return M.abs(M.round(a.x - 560)) <= RETURN_WIDTH && a.y >= 72 - RETURN_FRONT && a.y <= 90
        ? villageGate(seed)
        : null;
}
export function atCastle(p, seed) {
    const c = castleGate(seed);
    return (p.x - c.x) ** 2 + (p.y - c.y) ** 2 <= c.radius ** 2;
}
export function roadX(y, region, seed) {
    return 560 + SCALE * fieldLayout(seed).terrain.journey.road((y - 408) / SCALE, region === 'forest' ? 1 : 0);
}
export function regionAt(x, y, seed) {
    return x < (roadX(y, 'forest', seed) + roadX(y, 'ruins', seed)) * 0.5 ? 'forest' : 'ruins';
}
export function nearbyObstacles(x, y, r, seed) {
    const { terrain: w, rockList, castle } = fieldLayout(seed);
    const result = [];
    w.canopy((x - 560) / SCALE, (y - 408) / SCALE, (r + 48) / SCALE, (t) => {
        result.push({ id: 'tree' + t.id, kind: 'tree', ...toField(t.x, t.z), radius: M.max(5, t.radius * SCALE - 16) });
    });
    if (M.abs(x - castle.x) < r + 14000 && M.abs(y - castle.y) < r + 16000) {
        for (const t of rockList) {
            if ((t.x - x) ** 2 + (t.y - y) ** 2 <= (r + t.radius) ** 2) {
                result.push(t);
            }
        }
    }
    return result;
}
export function clampField(body, seed, previous = body) {
    const r = body.radius || 16;
    body.x = clamp(body.x, LIMITS.minX + r, LIMITS.maxX - r);
    body.y = clamp(body.y, LIMITS.minY + r, LIMITS.maxY - r);
    for (const t of nearbyObstacles(body.x, body.y, r, seed)) {
        const dx = body.x - t.x,
            dy = body.y - t.y,
            d = M.hypot(dx, dy);
        if (d >= t.radius + r) {
            continue;
        }
        const a = d ? M.atan2(dy, dx) : M.atan2(previous.y - t.y, previous.x - t.x);
        body.x = t.x + M.cos(a) * (r + t.radius + 0.01);
        body.y = t.y + M.sin(a) * (r + t.radius + 0.01);
    }
    return body;
}
export function hasLine(a, b, seed, clearance = 0) {
    const dx = b.x - a.x,
        dy = b.y - a.y,
        len = dx * dx + dy * dy;
    const count = M.max(1, M.ceil(M.sqrt(len) / 1200));
    for (let i = 0; i < count; i++) {
        const u = (i + 0.5) / count;
        for (const obj of nearbyObstacles(a.x + dx * u, a.y + dy * u, (M.sqrt(len) / count) * 0.5 + clearance, seed)) {
            const t = len ? clamp(((obj.x - a.x) * dx + (obj.y - a.y) * dy) / len) : 0;
            if ((a.x + t * dx - obj.x) ** 2 + (a.y + t * dy - obj.y) ** 2 <= (obj.radius + clearance) ** 2) {
                return false;
            }
        }
    }
    return true;
}
