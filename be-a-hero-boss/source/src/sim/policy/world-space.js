import { deterministicMath as M } from '../../../vendor/gamekit/deterministic.js';
import { canEquip, BOSS_ATTACKS } from '../core.js';
import { closest, distance, toward, waypoint, FieldRoutePlan } from '../field-route.js';
import { ITEMS, gearStats, isEquipped, levelOf, price, ready } from '../gear.js';
import { HUNT_TYPES } from '../hunt.js';
import { POWERS } from '../offerings.js';
import { attackSpec, SHADOW_ATTACKS } from '../shadow-combat.js';
import { shadowBlock } from '../shadows.js';
import { LANDMARKS } from '../village.js';
import { CHEST, GATES, hasLine, nearbyField, returnGate, regionAt } from '../world-map.js';
import { routeVillage } from '../village-ai.js';

export const INTENT = Object.freeze({
    idle: 0,
    travel: 1,
    hunt: 2,
    pickup: 3,
    return: 4,
    interact: 5,
    forge: 6,
    equip: 7,
    remove: 8,
    offer: 9,
    shadowJoin: 10,
    shadowLeave: 11,
    respawn: 12,
    choose: 13,
    combat: 14,
    variant: 15,
});
const TARGET = Object.freeze({
    itemBase: 24,
    forest: 36,
    ruins: 37,
    smith: 38,
    altar: 39,
    boss: 40,
    gate: 41,
    chest: 42,
    shortcut: 43,
    treasure: 44,
    none: 47,
});
const GOALS = ['forest', 'ruins', 'smith', 'altar', 'boss'];
const PLACES = ['village', 'field', 'castle', 'shadow', 'dead'];
const PATTERNS = ['cleave', 'rush', 'wave', 'smash', 'cross'];
const STATES = ['idle', 'windup', 'active', 'recovery'];
const CATEGORIES = ['boss', 'shadow', 'hero', 'monster', 'drop', 'map-monster', 'map-drop', 'map-rival'];
const MATERIALS = ['fang', 'shard', 'heart'];
const REGIONS = ['forest', 'ruins'];
const LOCAL_LOOT_CAPACITY = 6;
const BUTTONS = [null, 'attackPressed', 'heavyPressed', 'heavyHeld', 'parryPressed', 'jump', 'dodge'];
const DURATIONS = [1, 4, 8];
const finite = (v) => (Number.isFinite(v) ? v : 0);
const scalar = (v, scale = 1) => finite(v / scale);
const ratio = (v, max) => Math.max(0, Math.min(1, scalar(v, max)));
const hot = (values, value) => values.map((v) => Number(value === v));
const input = (value) => ({ type: 'input', value });
const villageStop = { type: 'move', x: 0, y: 0, blockTravel: true };

function context(view) {
    const world = view.content.world;
    const p = world.players.find((x) => x.id === view.id);
    const phase = p.place;
    const hero =
        phase === 'castle'
            ? view.battle?.hero
            : phase === 'field'
              ? p.battle?.hero
              : phase === 'shadow'
                ? view.arena?.shadows.find((s) => s.id === p.id)
                : null;
    return { world, p, phase, hero, position: hero ?? view.walk, walk: view.walk };
}

function ref(key, category, actor, visible, material = null) {
    // Generic map rows carry ONLY marker coordinates and the minimap telegraph colour.
    if (!visible) {
        return { key, category, visible, x: actor.x, y: actor.y, warning: actor.state === 'windup' };
    }
    return { key, category, visible, x: actor.x, y: actor.y, material, actor };
}

function sortNear(rows, position) {
    return rows.sort((a, b) => {
        const d = distance(position, a) - distance(position, b);
        return d || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    });
}

function fieldPerception(ctx) {
    if (ctx.phase !== 'field' || !ctx.hero) {
        return null;
    }
    const { world, p, hero } = ctx;
    const local = (a) => distance(hero, a) <= 220 && hasLine(hero, a, world.open);
    const monsters = world.hunt.monsters
        .filter((m) => m.hp > 0)
        .map((a) => {
            const seen = local(a);
            return ref(
                'monster:' + a.id,
                seen ? 'monster' : 'map-monster',
                a,
                seen,
                seen ? HUNT_TYPES[a.kind].item : null,
            );
        });
    const drops = world.hunt.drops.map((a) => {
        const seen = local(a);
        return ref('drop:' + a.id, seen ? 'drop' : 'map-drop', a, seen, seen ? a.item : null);
    });
    const rivals = world.players
        .filter((r) => r.id !== p.id && r.place === 'field' && r.battle?.hero?.hp > 0)
        .map((r) => {
            const seen = local(r.battle.hero);
            return ref('hero:' + r.id, seen ? 'hero' : 'map-rival', r.battle.hero, seen);
        });
    return { monsters, drops, rivals };
}

function representativeDrops(localDrops, hero) {
    // Spatial reach matches the pickup radius and LOS already checked by the
    // perception path. Ownership/born timestamps are deliberately unavailable.
    const ordered = sortNear(localDrops, hero);
    if (ordered.length <= LOCAL_LOOT_CAPACITY) {
        return ordered;
    }
    const selected = new Map();
    for (const material of MATERIALS) {
        const nearest = ordered.find((row) => row.material === material);
        if (nearest) {
            selected.set(nearest.key, nearest);
        }
    }
    const reachable = (row) => distance(hero, row) <= 60 && (row.actor.z ?? 0) <= 0;
    const add = (row) => {
        if (selected.size < LOCAL_LOOT_CAPACITY) {
            selected.set(row.key, row);
        }
    };
    for (const row of ordered.filter(reachable)) {
        add(row);
    }
    for (const row of ordered) {
        add(row);
    }
    return sortNear([...selected.values()], hero);
}

function visibleRefs(view, ctx, perception = fieldPerception(ctx)) {
    const { p, phase, hero: h } = ctx;
    if (phase === 'castle' || phase === 'shadow') {
        const arena = phase === 'castle' ? view.battle : view.arena;
        if (!arena) {
            return [];
        }
        const rows = [];
        rows.push(ref('boss:' + view.challenge?.id, 'boss', arena.boss, true));
        if (phase === 'shadow') {
            rows.push(ref('hero:' + view.challenge.playerId, 'hero', arena.hero, true));
        }
        for (const s of arena.shadows ?? []) {
            if (s.id !== p.id && s.hp > 0) {
                rows.push(ref('shadow:' + s.id, 'shadow', s, true));
            }
        }
        return rows;
    }
    if (phase !== 'field' || !h) {
        return [];
    }
    const { monsters, drops, rivals } = perception;
    const nearMonsters = sortNear(
        monsters.filter((r) => r.visible),
        h,
    );
    const nearRivals = sortNear(
        rivals.filter((r) => r.visible),
        h,
    );
    const nearDrops = representativeDrops(
        drops.filter((r) => r.visible),
        h,
    );
    // The actual arena has at most nine spawned monsters and three rivals.
    // Never silently drop nearby threats if the map changes in a future schema.
    if (nearMonsters.length > 9 || nearRivals.length > 3) {
        throw new Error('WorldPolicySpace 3.1 nearby threat capacity exceeded');
    }
    const remote = [];
    for (const region of REGIONS) {
        for (const rows of [monsters, drops, rivals]) {
            const nearest = sortNear(
                rows.filter((r) => !r.visible && regionAt(r.x, r.y) === region),
                h,
            )[0];
            if (nearest) {
                remote.push(nearest);
            }
        }
    }
    return [...nearMonsters, ...nearRivals, ...nearDrops, ...remote];
}

function writeEntity(row, actor, own, id) {
    row.set(hot(CATEGORIES, actor.category), 0);
    row[8] = Number(actor.visible);
    row[9] = scalar(actor.x - own.x, 2240);
    row[10] = scalar(actor.y - own.y, 1600);
    if (!actor.visible) {
        row[39] = Number(actor.warning);
        return;
    }
    const a = actor.actor;
    const spec =
        a.pattern && actor.category === 'boss'
            ? attackSpec(a, BOSS_ATTACKS)
            : a.pattern && actor.category === 'shadow'
              ? attackSpec(a, SHADOW_ATTACKS)
              : actor.category === 'monster'
                ? HUNT_TYPES[a.kind]
                : null;
    row.set(
        [
            scalar(a.z - (own.z ?? 0), 8),
            scalar(a.vx ?? a.pushX, 500),
            scalar(a.vy ?? a.pushY, 500),
            Number.isFinite(a.angle) ? M.cos(a.angle) : 0,
            Number.isFinite(a.angle) ? M.sin(a.angle) : 0,
            ratio(a.hp, a.maxHp),
            scalar(a.maxHp, 7200),
            ratio(a.poise, a.maxPoise),
            scalar(a.radius ?? spec?.radius, 100),
            scalar(spec?.range ?? spec?.radius ?? a.range, 600),
            scalar(a.timerMs, 2000),
            scalar(a.durationMs, 2000),
            STATES.includes(a.state) ? (STATES.indexOf(a.state) + 1) / STATES.length : 0,
            PATTERNS.includes(a.pattern) ? (PATTERNS.indexOf(a.pattern) + 1) / PATTERNS.length : 0,
            scalar(a.variantId, 4),
            Number(!!a.second),
            scalar(a.waveRadius, 600),
            scalar(a.originX - own.x, 2240),
            scalar(a.originY - own.y, 1600),
            scalar(a.targetX - own.x, 2240),
            scalar(a.targetY - own.y, 1600),
            Number(!!a.spawning),
            scalar(a.shieldMs, 3000),
            actor.material
                ? (MATERIALS.indexOf(actor.material) + 1) / 3
                : Number.isFinite(a.weapon)
                  ? (a.weapon + 1) / 6
                  : 0,
            Number(a.victim === id),
            Number(!!a.attack),
            Number(!!a.invulnerableMs),
            scalar(a.vz, 100),
            Number(a.state === 'windup'),
        ],
        11,
    );
}

function selfTensor(view, ctx, memory, keys, perception) {
    const { world, p, phase, hero: h, position: pos, walk } = ctx;
    const stats = gearStats(p);
    const ownInput = phase === 'field' ? p.input : phase === 'shadow' ? h?.input : view.input;
    const prior = [...(memory?.factors ?? memory?.lastFactors ?? memory?.previousFactors ?? [])];
    if (prior[1] !== undefined && prior[1] < WorldPolicySpace.entityCount && memory?.targetKey) {
        const row = keys.indexOf(memory.targetKey);
        prior[1] = row < 0 ? undefined : row;
    }
    const vector = [];
    const push = (...values) => vector.push(...values.map((v) => finite(Number(v))));
    push(...hot(PLACES, phase));
    push(
        scalar(pos?.x, phase === 'field' ? 2240 : 1120),
        scalar(pos?.y, phase === 'field' ? 1600 : 760),
        scalar(h?.z, 8),
        scalar(h?.vx, 500),
        scalar(h?.vy, 500),
        scalar(h?.vz, 100),
        Number.isFinite(pos?.angle) ? M.cos(pos.angle) : 0,
        Number.isFinite(pos?.angle) ? M.sin(pos.angle) : 0,
        ownInput?.moveX ?? (walk?.walk ? M.cos(walk.angle) : 0),
        ownInput?.moveY ?? (walk?.walk ? M.sin(walk.angle) : 0),
        ratio(h?.hp ?? p.hp, h?.maxHp ?? stats.maxHp),
        scalar(h?.maxHp ?? stats.maxHp, 200),
        ratio(h?.stamina, 100),
        ratio(h?.poise, h?.maxPoise),
        scalar(stats.power, 100),
        scalar(stats.guard, 30),
        scalar(stats.crit, 100),
        scalar(stats.regen, 20),
    );
    push(...hot([0, 1, 2, 3, 4, 5], p.weapon));
    push(...MATERIALS.map((k) => scalar(p.bag[k], 20)));
    push(...ITEMS.map((i) => scalar(levelOf(p, i) + 1, i.values.length)));
    push(...ITEMS.map((i) => isEquipped(p, i)));
    push(...ITEMS.map((i) => ready(p, price(i, levelOf(p, i)))));
    // Only own current phase/animation and cooldowns; never queued future hits.
    push(
        !!h?.attack,
        !!h?.attack?.heavy,
        scalar(h?.attack?.timeMs, 1000),
        scalar(h?.attack?.weapon?.startMs, 1000),
        scalar(h?.attack?.weapon?.endMs, 1000),
        scalar(h?.chain, 4),
        scalar(h?.reach, 7),
        scalar(h?.follow, 7),
        scalar(h?.rage, 100),
        scalar(h?.reaction, 3),
        !!h?.charging,
        scalar(h?.chargeMs, 750),
        scalar(h?.recoveryMs, 1000),
        scalar(h?.dodgeMs, 300),
        scalar(h?.dodgeCooldownMs, 1000),
        scalar(h?.parryMs, 200),
        scalar(h?.parryRecoveryMs, 1000),
        scalar(h?.parryCooldownMs, 1000),
        scalar(h?.air, 5),
        scalar(h?.landingMs, 300),
        scalar(h?.invulnerableMs, 1000),
        scalar(h?.counterMs, 1000),
        scalar(h?.bounceMs, 500),
        !!h?.shortGrip,
        scalar(h?.berserkMs, 6000),
        scalar(h?.rushCooldownMs, 10000),
    );
    push(
        !!view.challenge,
        ratio(view.arena?.boss.hp, view.arena?.boss.maxHp),
        ratio(view.arena?.hero.hp, view.arena?.hero.maxHp),
        !shadowBlock(world, p),
        scalar(Math.max(0, p.shadowReadyTick - world.tick) * 50, 60000),
        scalar(view.battle?.variant ?? p.battle?.variant, 3),
    );
    const region = phase === 'field' ? regionAt(h.x, h.y) : null;
    push(
        region === 'ruins',
        region ? scalar(world.hunt.regions[region]?.level, 6) : 0,
        world.open.shortcut,
        world.open.treasure && !world.open.claimed,
        world.offerings.normal === 'greatsword' ? 0.5 : world.offerings.normal === 'axe' ? 1 : 0,
        world.offerings.heavy === 'hammer',
        world.offerings.special === 'sword' ? 0.5 : world.offerings.special === 'spear' ? 1 : 0,
        p.pending,
        scalar(p.waitMs, 300),
        scalar(p.altarTicks, 14),
        ...hot(['hunt', 'ruins', 'smith', 'altar', 'boss'], phase === 'village' ? walk?.nearby : null),
    );
    // Goal distances are public village landmarks, or actual home gate/chest.
    for (const name of GOALS) {
        const landmark = LANDMARKS.find((l) => l.id === (name === 'forest' ? 'hunt' : name));
        push(phase === 'village' && pos ? scalar(distance(pos, landmark), 1300) : 0);
    }
    push(phase === 'field' ? scalar(distance(h, closest(h, GATES)), 2240) : 0);
    for (let i = 0; i < 6; i++) {
        push(prior[i] === undefined ? -1 : scalar(prior[i], WorldPolicySpace.factorSizes[i] - 1));
    }
    push(scalar(memory?.remaining ?? memory?.remainingTicks, 8));
    // V3.1: counts come from publicly rendered minimap positions only; current
    // region level is displayed, opposite level is retained actual observation.
    for (const name of REGIONS) {
        const count = (rows) => rows?.filter((r) => regionAt(r.x, r.y) === name).length ?? 0;
        push(
            scalar(count(perception?.monsters), 9),
            scalar(count(perception?.drops), 64),
            scalar(count(perception?.rivals), 3),
        );
    }
    for (const [i, name] of REGIONS.entries()) {
        const remembered =
            name === region
                ? { level: world.hunt.regions[name]?.level, lastSeenTick: world.tick }
                : memory?.regionMemory?.[i];
        const known =
            remembered?.level > 0 &&
            Number.isSafeInteger(remembered.lastSeenTick) &&
            remembered.lastSeenTick <= world.tick;
        push(known ? scalar(remembered.level, 6) : 0, known ? ratio(world.tick - remembered.lastSeenTick, 1200) : 1);
    }
    const localDrops = perception?.drops.filter((r) => r.visible) ?? [];
    push(...MATERIALS.map((material) => scalar(localDrops.filter((r) => r.material === material).length, 64)));
    push(scalar(Math.max(0, localDrops.length - LOCAL_LOOT_CAPACITY), 64));
    if (vector.length !== WorldPolicySpace.selfCount) {
        throw new Error('World policy self schema has ' + vector.length + ' features');
    }
    const out = new Float32Array(WorldPolicySpace.selfCount);
    out.set(vector);
    return out;
}

function movement(h, target, direction) {
    if (!direction) {
        return [0, 0];
    }
    const base = target ? M.atan2(target.y - h.y, target.x - h.x) : 0;
    const angle = base + ((direction - 1) * M.PI) / 4;
    return [M.cos(angle), M.sin(angle)];
}

function combat(h, target, phase, direction, button) {
    const [moveX, moveY] = movement(h, target, direction);
    const value = { moveX, moveY };
    if (target) {
        value.heading = M.atan2(target.x - h.x, h.y - target.y);
    }
    if (phase === 'shadow' && target?.category === 'hero') {
        value.aimBoss = true;
    }
    const flag = BUTTONS[button];
    if (flag) {
        value[flag] = true;
        if (flag === 'heavyHeld' && !h.charging) {
            value.heavyPressed = true;
        }
    }
    return value;
}

function fieldRoute(hero, goal, open) {
    return input(toward(hero, waypoint(hero, goal, open)));
}

export class WorldPolicySpace {
    static version = '3.1';
    static selfCount = 142;
    static entityCount = 24;
    static entityWidth = 40;
    static factorSizes = Object.freeze([16, 48, 9, 7, 3, 4]);
    /** Research adapter: same visibility encoding, independent of gear schema.
     * Ragged mode includes every publicly visible/local/map entity; ordinary
     * V3.1's curated actor rows and behavior remain unchanged. */
    static #spatialRefs(view, ctx, ragged) {
        const perception = fieldPerception(ctx);
        return ragged && perception
            ? [...perception.monsters, ...perception.rivals, ...perception.drops]
            : visibleRefs(view, ctx, perception);
    }

    static spatial(view, { ragged = false } = {}) {
        const ctx = context(view);
        return this.#writeSpatial(view, ctx, this.#spatialRefs(view, ctx, ragged), ragged);
    }

    static #writeSpatial(view, ctx, refs, ragged) {
        const count = ragged ? refs.length : WorldPolicySpace.entityCount;
        const mask = new Uint8Array(count);
        const entities = new Float32Array(count * WorldPolicySpace.entityWidth);
        const keys = Array(count).fill(null);
        for (const [i, r] of refs.entries()) {
            mask[i] = 1;
            keys[i] = r.key;
            writeEntity(
                entities.subarray(i * WorldPolicySpace.entityWidth, (i + 1) * WorldPolicySpace.entityWidth),
                r,
                ctx.position,
                view.id,
            );
        }
        const contentLinks = refs.map((r) => {
            if (!r.visible) {
                return null;
            }
            if (r.material) {
                return 'resource:' + r.material;
            }
            const weapon = ITEMS.find((item) => item.slot === 'weapon' && item.weapon === r.actor.weapon);
            return weapon ? 'item:' + weapon.id : null;
        });
        const regions = refs.map((r) => (ctx.phase === 'field' ? regionAt(r.x, r.y) : null));
        return { entities, mask, keys, contentLinks, regions };
    }

    static observe(view, _state, memory = null) {
        const ctx = context(view);
        const perception = fieldPerception(ctx);
        const refs = visibleRefs(view, ctx, perception);
        const mask = new Uint8Array(WorldPolicySpace.entityCount);
        const entities = new Float32Array(WorldPolicySpace.entityCount * WorldPolicySpace.entityWidth);
        const keys = Array(WorldPolicySpace.entityCount).fill(null);
        for (const [i, r] of refs.entries()) {
            mask[i] = 1;
            keys[i] = r.key;
            writeEntity(
                entities.subarray(i * WorldPolicySpace.entityWidth, (i + 1) * WorldPolicySpace.entityWidth),
                r,
                ctx.position,
                view.id,
            );
        }
        // Refs are an action adapter only, never part of the network tensor.
        return { self: selfTensor(view, ctx, memory, keys, perception), entities, mask, keys };
    }

    static choices(view, state, observation = WorldPolicySpace.observe(view, state)) {
        const ctx = context(view);
        const refs = visibleRefs(view, ctx);
        if (refs.some((r, i) => r.key !== observation.keys[i])) {
            throw new Error('Stale observation entity pointers');
        }
        return this.#enumerate(view, state, ctx, refs, false);
    }

    // Explicit per-call preparation: never cache a view or raw world reference.
    static prepareRagged(view, state) {
        const ctx = context(view);
        const refs = this.#spatialRefs(view, ctx, true);
        return {
            spatial: this.#writeSpatial(view, ctx, refs, true),
            legal: this.#enumerate(view, state, ctx, refs, true),
        };
    }

    static #enumerate(view, state, ctx, refs, ragged) {
        const { world, p, phase, hero: h, walk } = ctx;
        const rows = [];
        const add = (
            intent,
            target,
            command,
            { move = 0, button = 0, duration = 0, variant = 0, key = null, entity = false } = {},
        ) => {
            const pointer = ragged ? entity : target < WorldPolicySpace.entityCount;
            const targetKey = pointer
                ? refs[target].key
                : (key ?? (target === TARGET.none ? 'none' : 'target:' + target));
            rows.push({
                factors: [intent, ragged ? targetKey : target, move, button, duration, variant],
                entity: pointer ? target : undefined,
                entityIndex: pointer ? target : undefined,
                targetKey,
                durationTicks: DURATIONS[duration],
                command,
            });
        };
        const navigation = (intent, target, cmd, key = null, entity = false) => {
            for (let duration = 0; duration < DURATIONS.length; duration++) {
                add(intent, target, cmd, { duration, key, entity });
            }
        };
        const gear = (intent, item, i) =>
            add(
                INTENT[intent],
                ragged ? TARGET.none : TARGET.itemBase + i,
                {
                    type: 'world',
                    intent,
                    item: item.id,
                    level: levelOf(p, item),
                },
                { key: 'item:' + item.id },
            );

        if (state === 'dead') {
            add(INTENT.respawn, TARGET.none, { type: 'respawn' });
            return rows;
        }
        if (p.pending) {
            for (const option of ['shortcut', 'treasure']) {
                if (!world.open[option] || (world.open.shortcut && world.open.treasure)) {
                    add(INTENT.choose, TARGET[option], { type: 'world', intent: 'choose', option }, { key: option });
                }
            }
            return rows;
        }
        if (phase === 'village' && walk) {
            navigation(INTENT.idle, TARGET.none, villageStop);
            for (const name of GOALS) {
                const path = routeVillage(name, walk, p);
                navigation(
                    INTENT.travel,
                    TARGET[name],
                    { ...path, blockTravel: name === 'smith' || name === 'altar' },
                    'village:' + name,
                );
            }
            if (walk.nearby === 'smith' && !walk.walk) {
                for (const [i, item] of ITEMS.entries()) {
                    if (ready(p, price(item, levelOf(p, item)))) {
                        gear('forge', item, i);
                    }
                }
            }
            if (walk.nearby === 'altar' && !walk.walk && p.altarTicks >= 14) {
                for (const [i, item] of ITEMS.entries()) {
                    if (
                        Object.hasOwn(POWERS, item.id) &&
                        levelOf(p, item) >= 0 &&
                        !world.offerings[POWERS[item.id].slot]
                    ) {
                        gear('offer', item, i);
                    }
                }
            }
        }
        if (phase === 'village' || (phase === 'field' && h?.hp > 0 && canEquip(h))) {
            for (const [i, item] of ITEMS.entries()) {
                if (levelOf(p, item) >= 0) {
                    gear(isEquipped(p, item) ? 'remove' : 'equip', item, i);
                }
            }
        }
        if (view.challenge && view.arena && view.challenge.playerId !== p.id && !shadowBlock(world, p)) {
            add(
                INTENT.shadowJoin,
                TARGET.none,
                { type: 'shadow', intent: 'join', challengeId: view.challenge.id },
                { key: 'shadow-join:' + view.challenge.id },
            );
        }
        if (phase === 'field' && h) {
            const plan = ragged ? new FieldRoutePlan(h, world.open) : null;
            const route = (goal) => (plan ? input(toward(h, plan.waypoint(goal))) : fieldRoute(h, goal, world.open));
            const gate = returnGate(h) ?? closest(h, GATES);
            navigation(
                INTENT.return,
                TARGET.gate,
                returnGate(h) ? input({}) : route(gate),
                'field:gate:' + gate.region,
            );
            if (world.open.treasure && !world.open.claimed) {
                if (nearbyField(h, world.open) === 'treasure') {
                    add(INTENT.interact, TARGET.chest, { type: 'world', intent: 'interact' }, { key: 'field:chest' });
                } else {
                    navigation(INTENT.travel, TARGET.chest, route(CHEST), 'field:chest');
                }
            }
            for (const [i, r] of refs.entries()) {
                if (r.category === 'monster' || r.category === 'map-monster') {
                    navigation(INTENT.hunt, i, route(r), null, true);
                } else if (r.category === 'drop' || r.category === 'map-drop') {
                    navigation(INTENT.pickup, i, distance(h, r) < 30 ? input({}) : route(r), null, true);
                }
            }
        }
        if (phase === 'shadow' && h) {
            add(
                INTENT.shadowLeave,
                TARGET.none,
                { type: 'shadow', intent: 'leave', challengeId: view.challenge.id },
                { key: 'shadow-leave:' + view.challenge.id },
            );
        }
        if (h) {
            const combatTargets = refs
                .map((r, i) => ({ r, i }))
                .filter(({ r }) => r.visible && ['boss', 'shadow', 'hero', 'monster'].includes(r.category));
            const aimChoices = [{ r: null, i: TARGET.none }, ...combatTargets];
            for (const { r, i } of aimChoices) {
                for (let move = 0; move < 9; move++) {
                    for (let button = 0; button < BUTTONS.length; button++) {
                        if (phase === 'shadow' && (button === 3 || button === 5)) {
                            continue;
                        }
                        const value = combat(h, r, phase, move, button);
                        const cmd =
                            phase === 'shadow'
                                ? { type: 'shadow', intent: 'control', challengeId: view.challenge.id, value }
                                : input(value);
                        // Held directional/charge input can be a short learned macro; edge presses are per tick.
                        const count = button === 0 ? DURATIONS.length : 1;
                        for (let duration = 0; duration < count; duration++) {
                            add(INTENT.combat, i, cmd, { move, button, duration, entity: r !== null });
                        }
                    }
                }
            }
            if (phase !== 'shadow') {
                for (let n = 1; n <= 3; n++) {
                    add(INTENT.variant, TARGET.none, { type: 'variant', n }, { variant: n });
                }
            }
        }
        if (!rows.length) {
            add(INTENT.idle, TARGET.none, null);
        }
        return rows;
    }
}
