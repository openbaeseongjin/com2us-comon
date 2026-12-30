import { ARENA, BOSS_ATTACKS } from '../core.js';
import { SHADOW_ATTACKS, attackSpec } from '../shadow-combat.js';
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
    'warning-area',
]);
const index = Object.freeze(Object.fromEntries(channels.map((v, i) => [v, i])));
const phaseBounds = (width, height) => ({ left: 0, top: 0, right: width, bottom: height });
const alive = (a) => a?.hp > 0;
const circle = (v) => ({ x: v.x, y: v.y, radius: v.radius || 0 });
const point = (kind, v, intensity = 1) => ({ kind, x: v.x, y: v.y, intensity });

/** Per-controller memoized immutable terrain raster. Dynamic actor and warning
 * channels are always regenerated. Geometry changes invalidate by exact value. */
export class SemanticRasterCache {
    #bases = new Map();
    base(scene, view, create) {
        const key = JSON.stringify([
            scene.bounds,
            scene.walls,
            scene.circles,
            scene.arena,
            view.width,
            view.height,
            view.cellX,
            view.cellY,
            view.left,
            view.top,
        ]);
        let base = this.#bases.get(key);
        if (!base) {
            base = create();
            if (this.#bases.size >= 12) {
                this.#bases.delete(this.#bases.keys().next().value);
            }
            this.#bases.set(key, base);
        }
        return { data: base.data.slice(), mask: base.mask.slice() };
    }
}

export class SemanticRaster {
    static channels = channels;
    static globalShape = Object.freeze([56, 40]);
    static localShape = Object.freeze([48, 48]);
    static localCell = 10;
    /** Fixed tensor geometry and semantic IDs, variable actual map geometry and entity count. */
    static #base(scene, { width, height, cellX, cellY, left, top }) {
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
        return { data, mask };
    }
    static paint(scene, view, cache = null) {
        const { width, height, cellX, cellY, left, top, points, warnings = [] } = view;
        const create = () => this.#base(scene, view);
        const { data, mask } = cache ? cache.base(scene, view, create) : create();
        if (warnings.length) {
            for (let j = 0; j < height; j++) {
                const y = top + (j + 0.5) * cellY;
                for (let i = 0; i < width; i++) {
                    const at = j * width + i;
                    if (mask[at]) {
                        const x = left + (i + 0.5) * cellX;
                        data[at * channels.length + index['warning-area']] = Number(
                            warnings.some((shape) => this.#covers(shape, x, y)),
                        );
                    }
                }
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
            const localWarnings = [];
            for (const monster of world.hunt.monsters.filter(alive)) {
                if (
                    (monster.x - hero.x) ** 2 + (monster.y - hero.y) ** 2 <= 220 ** 2 &&
                    hasLine(hero, monster, world.open)
                ) {
                    this.#warn(localWarnings, monster, { radius: monster.range, halfAngle: monster.halfAngle }, true);
                }
            }
            return {
                bounds,
                walls: WALLS.filter((w) => w.kind !== 'seal' || !world.open.shortcut),
                circles: [],
                arena: null,
                hero,
                points,
                local,
                warnings: [],
                localWarnings,
            };
        }
        if (p.place === 'castle' || p.place === 'shadow') {
            const arena = p.place === 'castle' ? view.battle : view.arena;
            const hero = p.place === 'castle' ? arena?.hero : arena?.shadows?.find((s) => s.id === view.id);
            if (hero && arena) {
                const points = [point('self', hero)];
                const warnings = [];
                if (alive(arena.boss)) {
                    this.#arenaActor(points, arena.boss, 'hostile');
                    this.#warn(warnings, arena.boss, attackSpec(arena.boss, BOSS_ATTACKS));
                }
                if (p.place === 'shadow' && alive(arena.hero)) {
                    this.#arenaActor(points, arena.hero, 'rival');
                }
                for (const actor of arena.shadows ?? []) {
                    if (actor.id !== view.id && alive(actor)) {
                        this.#arenaActor(points, actor, 'rival');
                        this.#warn(warnings, actor, attackSpec(actor, SHADOW_ATTACKS));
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
                    warnings,
                    localWarnings: warnings,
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
    // Rasterization of *visible telegraphs*, not a hit/collision predictor.
    // Uses current committed actor pattern, spec and position; no victim choice or
    // future wave timing. Global field map remains generic dots only.
    static #warn(out, actor, spec, field = false) {
        if (!['windup', 'active'].includes(actor.state) || !spec || actor.parried) {
            return;
        }
        const radius = spec.radius || 0;
        const origin = { x: actor.originX ?? actor.x, y: actor.originY ?? actor.y };
        const target = { x: actor.targetX, y: actor.targetY };
        const active = actor.state === 'active';
        if (actor.pattern === 'rush' && Number.isFinite(target.x) && Number.isFinite(target.y)) {
            out.push({ shape: 'capsule', a: active && !field ? actor : origin, b: target, radius });
        } else if (actor.pattern === 'cleave') {
            out.push({ shape: 'sector', ...origin, angle: actor.angle, halfAngle: spec.halfAngle, radius });
        } else if (actor.pattern === 'smash' && Number.isFinite(target.x) && Number.isFinite(target.y)) {
            out.push({ shape: 'circle', ...target, radius });
        } else if (actor.pattern === 'wave') {
            const size = actor.variantId === 3 ? (spec.speed * spec.activeMs) / 1000 : 96;
            out.push(
                active
                    ? { shape: 'ring', ...origin, radius: actor.waveRadius, width: radius }
                    : { shape: 'circle', ...origin, radius: size },
            );
        } else if (actor.pattern === 'cross') {
            for (let i = 0; i < 2; i++) {
                const angle = actor.angle + (i * Math.PI) / 2,
                    dx = Math.sin(angle) * spec.length,
                    dy = -Math.cos(angle) * spec.length;
                out.push({
                    shape: 'capsule',
                    a: { x: origin.x - dx, y: origin.y - dy },
                    b: { x: origin.x + dx, y: origin.y + dy },
                    radius,
                });
            }
        }
    }
    static #covers(shape, x, y) {
        const r = shape.radius;
        if (shape.shape === 'capsule') {
            const dx = shape.b.x - shape.a.x,
                dy = shape.b.y - shape.a.y,
                d = dx * dx + dy * dy;
            const t = d ? Math.max(0, Math.min(1, ((x - shape.a.x) * dx + (y - shape.a.y) * dy) / d)) : 0;
            return (x - shape.a.x - t * dx) ** 2 + (y - shape.a.y - t * dy) ** 2 <= r * r;
        }
        const dx = x - shape.x,
            dy = y - shape.y,
            d = Math.hypot(dx, dy);
        if (shape.shape === 'ring') {
            return Math.abs(d - r) <= shape.width;
        }
        if (d > r) {
            return false;
        }
        if (shape.shape === 'sector') {
            const angle = Math.atan2(dx, -dy) - shape.angle;
            return Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) <= shape.halfAngle;
        }
        return true;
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
    static observe(view, cache = null) {
        const scene = this.scene(view),
            b = scene.bounds;
        const [gw, gh] = this.globalShape,
            [lw, lh] = this.localShape,
            c = this.localCell;
        const hero = scene.hero ?? { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 };
        return {
            global: this.paint(
                scene,
                {
                    width: gw,
                    height: gh,
                    cellX: (b.right - b.left) / gw,
                    cellY: (b.bottom - b.top) / gh,
                    left: b.left,
                    top: b.top,
                    points: scene.points,
                    warnings: scene.warnings,
                },
                cache,
            ),
            local: this.paint(
                scene,
                {
                    width: lw,
                    height: lh,
                    cellX: c,
                    cellY: c,
                    left: hero.x - (lw * c) / 2,
                    top: hero.y - (lh * c) / 2,
                    points: scene.local,
                    warnings: scene.localWarnings,
                },
                cache,
            ),
        };
    }
}
