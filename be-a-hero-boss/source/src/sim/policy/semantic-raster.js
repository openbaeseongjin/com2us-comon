import { ARENA } from '../core.js';
import { Village, LANDMARKS, EXITS } from '../village.js';
import { WALLS, REGIONS, GATES, CHEST, hasLine } from '../world-map.js';

const channels = Object.freeze([
    'valid',
    'blocked',
    'self',
    'rival',
    'hostile',
    'resource',
    'portal',
    'interact',
    'warning-origin',
    'warning-target',
]);
const index = Object.freeze(Object.fromEntries(channels.map((v, i) => [v, i])));
const phaseBounds = (width, height) => ({ left: 0, top: 0, right: width, bottom: height });
const alive = (a) => a?.hp > 0;
const circle = (v) => ({ x: v.x, y: v.y, radius: v.radius || 0 });
const point = (kind, v, intensity = 1) => ({ kind, x: v.x, y: v.y, intensity });

export class SemanticRaster {
    static channels = channels;
    static globalShape = Object.freeze([56, 40]);
    static localShape = Object.freeze([48, 48]);
    static localCell = 10;
    /** Fixed tensor geometry and semantic IDs, variable actual map geometry and entity count. */
    static paint(scene, { width, height, cellX, cellY, left, top, points }) {
        const data = new Float32Array(width * height * channels.length);
        const mask = new Uint8Array(width * height);
        const bounds = scene.bounds;
        for (let j = 0; j < height; j++) {
            const y = top + (j + 0.5) * cellY;
            for (let i = 0; i < width; i++) {
                const x = left + (i + 0.5) * cellX,
                    at = j * width + i;
                if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) {
                    continue;
                }
                const base = at * channels.length;
                mask[at] = 1;
                data[base + index.valid] = 1;
                const blocked =
                    scene.walls.some((w) => x >= w.x && x < w.x + w.w && y >= w.y && y < w.y + w.h) ||
                    scene.circles.some((c) => (x - c.x) ** 2 + (y - c.y) ** 2 <= c.radius ** 2) ||
                    (scene.arena && (x - scene.arena.x) ** 2 + (y - scene.arena.y) ** 2 > scene.arena.radius ** 2);
                data[base + index.blocked] = Number(!!blocked);
            }
        }
        for (const p of points) {
            const i = Math.floor((p.x - left) / cellX),
                j = Math.floor((p.y - top) / cellY);
            if (i < 0 || j < 0 || i >= width || j >= height || !mask[j * width + i]) {
                continue;
            }
            const k = (j * width + i) * channels.length + index[p.kind];
            data[k] = Math.min(1, data[k] + p.intensity);
        }
        return { data, mask, width, height, cellX, cellY, left, top, channelIds: channels };
    }
    static scene(view) {
        const world = view.content.world,
            p = world.players.find((x) => x.id === view.id);
        if (p.place === 'field' && p.battle?.hero) {
            const hero = p.battle.hero;
            const bounds = phaseBounds(
                Math.max(...REGIONS.map((r) => r.x + r.w)),
                Math.max(...REGIONS.map((r) => r.y + r.h)),
            );
            const points = [point('self', hero), ...GATES.map((g) => point('portal', g))];
            if (world.open.treasure && !world.open.claimed) {
                points.push(point('interact', CHEST));
            }
            // Public minimap shows *all* generic markers; do not expose distant actor types, hidden HP, private inventory.
            for (const m of world.hunt.monsters.filter(alive)) {
                points.push(point('hostile', m, 0.25));
                if (m.state === 'windup') {
                    points.push(point('warning-origin', m));
                }
            }
            for (const drop of world.hunt.drops) {
                points.push(point('resource', drop, 0.25));
            }
            for (const rival of world.players) {
                if (rival.id !== view.id && rival.place === 'field' && alive(rival.battle?.hero)) {
                    points.push(point('rival', rival.battle.hero));
                }
            }
            // Local channel only exposes markers with current 220 visibility and known wall line of sight.
            const local = points.filter(
                (v) =>
                    ['self', 'portal', 'interact'].includes(v.kind) ||
                    ((v.x - hero.x) ** 2 + (v.y - hero.y) ** 2 <= 220 ** 2 && hasLine(hero, v, world.open)),
            );
            return {
                bounds,
                walls: WALLS.filter((w) => w.kind !== 'seal' || !world.open.shortcut),
                circles: [],
                arena: null,
                hero,
                points,
                local,
            };
        }
        if (p.place === 'castle' || p.place === 'shadow') {
            const arena = p.place === 'castle' ? view.battle : view.arena;
            const hero = p.place === 'castle' ? arena?.hero : arena?.shadows?.find((s) => s.id === view.id);
            if (hero && arena) {
                const points = [point('self', hero)];
                if (alive(arena.boss)) {
                    this.#arenaActor(points, arena.boss, 'hostile');
                }
                if (p.place === 'shadow' && alive(arena.hero)) {
                    this.#arenaActor(points, arena.hero, 'rival');
                }
                for (const actor of arena.shadows ?? []) {
                    if (actor.id !== view.id && alive(actor)) {
                        this.#arenaActor(points, actor, 'rival');
                    }
                }
                return {
                    bounds: phaseBounds(ARENA.width, ARENA.height),
                    walls: [],
                    circles: [],
                    arena: circle(ARENA),
                    hero,
                    points,
                    local: points,
                };
            }
        }
        // Public village landmarks and visible map obstacles. Grave count is rendered.
        const walk = view.walk;
        const geometry = Village.navigationGeometry(walk?.graves ?? 0);
        const points = LANDMARKS.map((l) => point(EXITS.includes(l) ? 'portal' : 'interact', l));
        if (walk) {
            points.push(point('self', walk));
        }
        // No hidden player positions: village avatars in shared visible world only when snapshot provides them.
        for (const rival of world.players) {
            if (rival.id !== view.id && rival.place === 'village' && rival.walk) {
                points.push(point('rival', rival.walk));
            }
        }
        return { ...geometry, arena: null, hero: walk ?? null, points, local: points };
    }
    static #arenaActor(points, actor, kind) {
        points.push(point(kind, actor));
        if (actor.state === 'windup') {
            points.push(point('warning-origin', { x: actor.originX ?? actor.x, y: actor.originY ?? actor.y }));
            if (Number.isFinite(actor.targetX) && Number.isFinite(actor.targetY)) {
                points.push(point('warning-target', { x: actor.targetX, y: actor.targetY }));
            }
        }
    }
    static observe(view) {
        const scene = this.scene(view),
            b = scene.bounds;
        const [gw, gh] = this.globalShape,
            [lw, lh] = this.localShape,
            c = this.localCell;
        const hero = scene.hero ?? { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 };
        return {
            global: this.paint(scene, {
                width: gw,
                height: gh,
                cellX: (b.right - b.left) / gw,
                cellY: (b.bottom - b.top) / gh,
                left: b.left,
                top: b.top,
                points: scene.points,
            }),
            local: this.paint(scene, {
                width: lw,
                height: lh,
                cellX: c,
                cellY: c,
                left: hero.x - (lw * c) / 2,
                top: hero.y - (lh * c) / 2,
                points: scene.local,
            }),
        };
    }
}
