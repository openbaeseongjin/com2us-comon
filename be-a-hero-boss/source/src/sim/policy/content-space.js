import { deterministicMath as M } from '../../../vendor/gamekit/deterministic.js';
import { ITEMS, MATERIALS, SLOTS, gearStats } from '../gear.js';
import { POWERS, SLOT_NAMES } from '../offerings.js';
import { weaponAttack } from '../weapons.js';
import { SHADOW_ATTACKS, attackSpec, offeredVariant } from '../shadow-combat.js';
import { LANDMARKS } from '../village.js';
import { CHEST, GATES, REGIONS, regionAt } from '../world-map.js';
import { shadowBlock } from '../shadows.js';
import { WorldPolicySpace, INTENT } from './world-space.js';

// Stable feature names, not content IDs. Inserting/reordering an item never
// changes these columns. An unfamiliar semantic effect has the unknown role;
// it needs evidence/learning, not a new arbitrary item embedding.
const KINDS = [
    'entity',
    'item',
    'resource',
    'slot',
    'stat',
    'ability',
    'landmark',
    'cost',
    'effect',
    'control',
    'region',
    'encounter',
    'offering',
];
const ROLES = ['damage', 'defense', 'health', 'regen', 'critical', 'movement', 'interaction', 'resource', 'unknown'];
const GENERIC_FIELDS = [
    ...KINDS.map((x) => 'kind:' + x),
    ...ROLES.map((x) => 'role:' + x),
    'hasOwner',
    'hasTarget',
    'observed',
    'enabled',
    'owned',
    'equipped',
    'affordable',
    'level',
    'maxLevel',
    'quantity',
    'requirement',
    'shortage',
    'currentValue',
    'nextValue',
    'maxValue',
    'dx',
    'dy',
    'dz',
    'radius',
    'range',
    'cooldown',
    'duration',
    'start',
    'end',
    'cost',
    'damage',
    'arc',
    'hitCount',
    'signedStep',
    'isWeapon',
    'isOfferable',
    'occupied',
    'known',
    'hasNext',
];
const SPATIAL_FIELDS = [
    'boss',
    'shadow',
    'hero',
    'monster',
    'drop',
    'mapMonster',
    'mapDrop',
    'mapRival',
    'visible',
    'dx',
    'dy',
    'dz',
    'vx',
    'vy',
    'cosHeading',
    'sinHeading',
    'hp',
    'maxHp',
    'poise',
    'radius',
    'range',
    'timer',
    'duration',
    'state',
    'pattern',
    'variant',
    'second',
    'wave',
    'originDx',
    'originDy',
    'targetDx',
    'targetDy',
    'spawning',
    'shield',
    'visibleKind',
    'victimSelf',
    'attack',
    'invulnerable',
    'vz',
    'warning',
];
const SELF_IDS = Object.freeze([
    'phase:village',
    'phase:field',
    'phase:castle',
    'phase:shadow',
    'phase:dead',
    'positionX',
    'positionY',
    'height',
    'velocityX',
    'velocityY',
    'velocityZ',
    'headingCos',
    'headingSin',
    'moveX',
    'moveY',
    'hpFraction',
    'maxHp',
    'stamina',
    'poiseFraction',
    'attack',
    'heavy',
    'attackTime',
    'attackStart',
    'attackEnd',
    'chain',
    'reach',
    'follow',
    'rage',
    'reaction',
    'charging',
    'charge',
    'recovery',
    'dodge',
    'dodgeCooldown',
    'parry',
    'parryRecovery',
    'parryCooldown',
    'air',
    'landing',
    'invulnerable',
    'counter',
    'bounce',
    'shortGrip',
    'berserk',
    'rushCooldown',
    'regenDelay',
    'hurt',
    'shoulder',
    'impact',
    'axeLink',
    'tired',
    'chainTime',
    'dodgeBuffer',
    'parryBuffer',
    'contact',
    'parryFlash',
    'pending',
    'gateDwell',
    'altarDwell',
    'variant',
    'challenge',
    'shadowAdmission',
    'shadowCooldown',
    'macroRemaining',
    'macroDuration',
    'lastIntent',
    'lastDirection',
    'lastVariant',
]);
const FEATURE_IDS = Object.freeze([...GENERIC_FIELDS, ...SPATIAL_FIELDS.map((k) => 'spatial:' + k)]);
const FIELD_INDEX = new Map(FEATURE_IDS.map((name, i) => [name, i]));
const STAT_ROLE = Object.freeze({
    power: 'damage',
    guard: 'defense',
    maxHp: 'health',
    regen: 'regen',
    crit: 'critical',
});
const ABILITY_KEYS = ['move', 'light', 'heavy', 'heavy-hold', 'special', 'jump', 'dodge'];
const finite = (v) => (Number.isFinite(v) ? v : 0);
const normal = (v, scale = 1) => finite(Number(v) / scale);
const valuesOf = (dict) => Object.keys(dict ?? {});
const semanticRole = (stat) => STAT_ROLE[stat] ?? 'unknown';
const prefixed = (kind, id) => kind + ':' + id;
const compare = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function token(key, kind, role = 'unknown', fields = {}, ownerKey = null, targetKey = null, spatial = null) {
    return { key, kind, role, fields, ownerKey, targetKey, spatial };
}

function assertDistinct(rows) {
    const keys = new Set();
    for (const row of rows) {
        if (typeof row.key !== 'string' || !row.key || keys.has(row.key)) {
            throw new Error('Duplicate or invalid descriptor key: ' + row.key);
        }
        keys.add(row.key);
    }
}

function priceOf(item, level) {
    return level < 0 ? item.craft : item.costs?.[level];
}

function isAffordable(bag, cost) {
    return !!cost && Object.entries(cost).every(([id, n]) => (bag[id] ?? 0) >= n);
}

// Pointers see the item's outgoing slot link, not its incoming recipe and
// attack links. Expose those semantics on the item without adding columns,
// ordinal IDs or a hard-coded preference. Keep detail on the linked rows.
function itemSummary(item, costs, bag) {
    let requirement = 0;
    let quantity = 0;
    let shortage = 0;
    for (const [resource, amount] of Object.entries(costs ?? {})) {
        const held = bag[resource] ?? 0;
        requirement += amount;
        quantity += held;
        shortage += Math.max(0, amount - held);
    }
    const summary = {
        requirement: normal(requirement, 64),
        quantity: normal(quantity, 64),
        shortage: normal(shortage, 64),
    };
    if (item.slot === 'weapon' && Number.isInteger(item.weapon)) {
        // The two unmodified opening attacks are public catalog information.
        // Use their mean in the same units as an individual ability token.
        const hero = { weapon: item.weapon };
        const light = weaponAttack(hero, false, 1);
        const heavy = weaponAttack(hero, true, 0);
        const mean = (field, scale) => normal(light[field] + heavy[field], 2 * scale);
        Object.assign(summary, {
            radius: mean('radius', 100),
            duration: mean('durationMs', 1000),
            start: mean('startMs', 1000),
            end: mean('endMs', 1000),
            cost: mean('cost', 100),
            damage: mean('damage', 100),
            arc: mean('halfAngle', M.PI),
            hitCount: mean('hits', 8),
            signedStep: mean('step', 200),
        });
    }
    return summary;
}

function catalogRows(catalog, inventory, itemStats = false) {
    const { items = [], materials = {}, slots = {}, stats = {}, abilities = [], landmarks = [] } = catalog;
    const { bag = {}, levels = {}, equippedBySlot = {} } = inventory;
    const rows = [];
    const resourceIds = new Set([...valuesOf(materials), ...valuesOf(bag)]);
    const slotIds = new Set([...valuesOf(slots), ...valuesOf(equippedBySlot)]);
    const statIds = new Set(valuesOf(stats));
    for (const item of items) {
        slotIds.add(item.slot);
        statIds.add(item.stat);
        for (const cost of [item.craft, ...(item.costs ?? [])]) {
            for (const id of valuesOf(cost)) {
                resourceIds.add(id);
            }
        }
    }
    for (const id of resourceIds) {
        rows.push(
            token(prefixed('resource', id), 'resource', 'resource', {
                observed: 1,
                known: 1,
                quantity: normal(bag[id] ?? 0, 64),
            }),
        );
    }
    for (const id of slotIds) {
        rows.push(
            token(prefixed('slot', id), 'slot', 'interaction', { known: 1, occupied: Number(!!equippedBySlot[id]) }),
        );
    }
    for (const id of statIds) {
        const source = stats[id];
        const value = typeof source === 'object' ? source.value : source;
        const role = typeof source === 'object' ? (source.role ?? semanticRole(id)) : semanticRole(id);
        rows.push(
            token(prefixed('stat', id), 'stat', role, { known: 1, observed: 1, currentValue: normal(value, 100) }),
        );
    }
    for (const item of items) {
        const key = prefixed('item', item.id);
        const role = stats[item.stat]?.role ?? semanticRole(item.stat);
        const level = levels[item.id] ?? -1;
        const costs = priceOf(item, level);
        const equipped = equippedBySlot[item.slot] === item.id;
        const current = item.values[level] ?? 0;
        const next = item.values[level + 1];
        rows.push(
            token(
                key,
                'item',
                role,
                {
                    known: 1,
                    observed: 1,
                    owned: Number(level >= 0),
                    equipped: Number(equipped),
                    affordable: Number(isAffordable(bag, costs)),
                    level: normal(level + 1, 16),
                    maxLevel: normal(item.values.length, 16),
                    currentValue: normal(current, 100),
                    nextValue: normal(next, 100),
                    maxValue: normal(item.values.at(-1), 100),
                    hasNext: Number(next !== undefined),
                    isWeapon: Number(item.slot === 'weapon'),
                    isOfferable: Number(!!item.offerable),
                    ...(itemStats ? itemSummary(item, costs, bag) : {}),
                },
                null,
                prefixed('slot', item.slot),
            ),
        );
        rows.push(
            token(
                prefixed('effect', item.id + ':' + item.stat),
                'effect',
                role,
                {
                    known: 1,
                    currentValue: normal(current, 100),
                    nextValue: normal(next, 100),
                    maxValue: normal(item.values.at(-1), 100),
                    enabled: Number(equipped),
                    hasNext: Number(next !== undefined),
                },
                key,
                prefixed('stat', item.stat),
            ),
        );
        for (const [resource, amount] of Object.entries(costs ?? {})) {
            const own = bag[resource] ?? 0;
            rows.push(
                token(
                    prefixed('cost', item.id + ':' + resource),
                    'cost',
                    'resource',
                    {
                        known: 1,
                        requirement: normal(amount, 64),
                        quantity: normal(own, 64),
                        shortage: normal(Math.max(0, amount - own), 64),
                        affordable: Number(own >= amount),
                    },
                    key,
                    prefixed('resource', resource),
                ),
            );
        }
    }
    for (const ability of abilities) {
        rows.push(
            token(
                prefixed('ability', ability.id),
                'ability',
                ability.role ?? 'unknown',
                {
                    known: 1,
                    observed: 1,
                    enabled: Number(!!ability.enabled),
                    radius: normal(ability.radius, 100),
                    range: normal(ability.range, 600),
                    cooldown: normal(ability.cooldownMs, 10000),
                    duration: normal(ability.durationMs, 1000),
                    start: normal(ability.startMs ?? ability.windupMs, 1000),
                    end: normal(ability.endMs ?? ability.activeMs, 1000),
                    cost: normal(ability.cost, 100),
                    damage: normal(ability.damage, 100),
                    arc: normal(ability.halfAngle, M.PI),
                    hitCount: normal(ability.hits, 8),
                    signedStep: normal(ability.step, 200),
                },
                ability.ownerKey ?? null,
                null,
            ),
        );
    }
    for (const landmark of landmarks) {
        rows.push(
            token(landmark.key, 'landmark', 'interaction', {
                known: 1,
                observed: Number(landmark.observed ?? true),
                enabled: Number(!!landmark.enabled),
                dx: normal(landmark.dx, 2240),
                dy: normal(landmark.dy, 1600),
                radius: normal(landmark.radius, 100),
            }),
        );
    }
    return rows;
}

function ownContext(view) {
    const world = view.content.world;
    const p = world.players.find((a) => a.id === view.id);
    const phase = p.place;
    const h =
        phase === 'castle'
            ? view.battle?.hero
            : phase === 'field'
              ? p.battle?.hero
              : phase === 'shadow'
                ? view.arena?.shadows.find((s) => s.id === view.id)
                : null;
    return { world, p, phase, h, pos: h ?? view.walk };
}

function coreTensor(view, ctx, memory = {}) {
    const { world, p, phase, h, pos } = ctx;
    const ownInput = phase === 'field' ? p.input : phase === 'shadow' ? h?.input : view.input;
    const stats = gearStats(p);
    const prior = memory.lastFactors ?? [];
    const span = memory.duration > 8 ? (prior[0] === INTENT.combat ? 36 : 96) : 8;
    const out = Float32Array.from([
        ...['village', 'field', 'castle', 'shadow', 'dead'].map((x) => Number(x === phase)),
        normal(pos?.x, 2240),
        normal(pos?.y, 1600),
        normal(h?.z, 8),
        normal(h?.vx, 500),
        normal(h?.vy, 500),
        normal(h?.vz, 100),
        Number.isFinite(pos?.angle) ? M.cos(pos.angle) : 0,
        Number.isFinite(pos?.angle) ? M.sin(pos.angle) : 0,
        finite(ownInput?.moveX ?? (view.walk?.walk ? M.cos(view.walk.angle) : 0)),
        finite(ownInput?.moveY ?? (view.walk?.walk ? M.sin(view.walk.angle) : 0)),
        normal(h?.hp ?? p.hp, h?.maxHp ?? stats.maxHp),
        normal(h?.maxHp ?? stats.maxHp, 200),
        normal(h?.stamina, 100),
        normal(h?.poise, h?.maxPoise),
        Number(!!h?.attack),
        Number(!!h?.attack?.heavy),
        normal(h?.attack?.timeMs, 1000),
        normal(h?.attack?.weapon?.startMs, 1000),
        normal(h?.attack?.weapon?.endMs, 1000),
        normal(h?.chain, 4),
        normal(h?.reach, 7),
        normal(h?.follow, 7),
        normal(h?.rage, 100),
        normal(h?.reaction, 3),
        Number(!!h?.charging),
        normal(h?.chargeMs, 750),
        normal(h?.recoveryMs, 1000),
        normal(h?.dodgeMs, 300),
        normal(h?.dodgeCooldownMs, 1000),
        normal(h?.parryMs, 200),
        normal(h?.parryRecoveryMs, 1000),
        normal(h?.parryCooldownMs, 1000),
        normal(h?.air, 5),
        normal(h?.landingMs, 300),
        normal(h?.invulnerableMs, 1000),
        normal(h?.counterMs, 1000),
        normal(h?.bounceMs, 500),
        Number(!!h?.shortGrip),
        normal(h?.berserkMs, 6000),
        normal(h?.rushCooldownMs, 10000),
        normal(h?.regenDelayMs, 2000),
        normal(h?.hurtMs, 1000),
        normal(h?.shoulderMs, 1000),
        normal(h?.impactMs, 1000),
        normal(h?.axeLinkMs, 1000),
        normal(h?.tiredMs, 1000),
        normal(h?.chainTimeMs, 1500),
        normal(h?.dodgeBufferMs, 1000),
        normal(h?.parryBufferMs, 1000),
        normal(h?.contactMs, 1000),
        normal(h?.parryFlashMs, 1000),
        Number(!!p.pending),
        normal(p.waitMs, 300),
        normal(p.altarTicks, 14),
        normal(view.battle?.variant ?? p.battle?.variant, 3),
        Number(!!view.challenge),
        Number(!shadowBlock(world, p)),
        normal(Math.max(0, p.shadowReadyTick - world.tick) * 50, 60000),
        normal(memory.remaining, span),
        normal(memory.duration, span),
        prior[0] === undefined ? -1 : normal(prior[0], 15),
        prior[2] === undefined ? -1 : normal(prior[2], 8),
        prior[5] === undefined ? -1 : normal(prior[5], 3),
    ]);
    if (out.length !== SELF_IDS.length) {
        throw new Error('Content self schema mismatch');
    }
    return out;
}

function contextualDescriptors(view, ctx, spatial, legal, memory = {}) {
    const { world, phase, h } = ctx;
    const rows = [];
    const current = phase === 'field' && h ? regionAt(h.x, h.y) : null;
    const idx = (name) => SPATIAL_FIELDS.indexOf(name);
    const enabledTargets = new Set(legal.map((row) => row.targetKey));
    for (const [i, region] of REGIONS.entries()) {
        const key = 'region:' + region.id;
        const remembered =
            region.id === current
                ? { level: world.hunt.regions[region.id]?.level, lastSeenTick: world.tick }
                : (memory.regionMemoryById?.[region.id] ?? memory.regionMemory?.[i]);
        const known =
            remembered?.level > 0 &&
            Number.isSafeInteger(remembered.lastSeenTick) &&
            remembered.lastSeenTick <= world.tick;
        rows.push(
            token(key, 'region', 'interaction', {
                known: Number(known),
                observed: Number(region.id === current),
                level: known ? normal(remembered.level, 6) : 0,
                maxLevel: 1,
                duration: known ? Math.min(1, normal(world.tick - remembered.lastSeenTick, 1200)) : 1,
            }),
        );
        if (phase === 'field') {
            const entities = spatial.keys
                .map((k, n) => ({
                    key: k,
                    region: spatial.regions[n],
                    content: spatial.contentLinks[n],
                    features: spatial.entities.subarray(n * 40, (n + 1) * 40),
                }))
                .filter((r) => r.region === region.id);
            const count = (names) => entities.filter((r) => names.some((name) => r.features[idx(name)] === 1)).length;
            for (const [kind, role, n] of [
                ['monster', 'damage', count(['monster', 'mapMonster'])],
                ['loot', 'resource', count(['drop', 'mapDrop'])],
                ['rival', 'interaction', count(['hero', 'mapRival'])],
            ]) {
                rows.push(
                    token(
                        'density:' + region.id + ':' + kind,
                        'stat',
                        role,
                        { known: 1, observed: 1, quantity: normal(n, 64) },
                        key,
                    ),
                );
            }
            const localLoot = entities.filter((r) => r.features[idx('drop')] === 1 && r.features[idx('visible')] === 1);
            const materials = new Set(localLoot.map((r) => r.content).filter(Boolean));
            for (const target of materials) {
                const quantity = localLoot.filter((r) => r.content === target).length;
                const omitted = localLoot.filter((r) => r.content === target && !enabledTargets.has(r.key)).length;
                rows.push(
                    token(
                        'visible-loot:' + region.id + ':' + target,
                        'stat',
                        'resource',
                        {
                            known: 1,
                            observed: 1,
                            quantity: normal(quantity, 64),
                            shortage: normal(omitted, 64),
                        },
                        key,
                        target,
                    ),
                );
            }
        }
    }
    const encounterKey = 'encounter:active';
    rows.push(
        token(encounterKey, 'encounter', 'interaction', {
            known: 1,
            enabled: Number(!!view.challenge),
            occupied: Number(!!view.challenge),
            currentValue: normal(view.arena?.hero.hp, 100),
            maxValue: normal(view.arena?.hero.maxHp, 100),
        }),
    );
    if (view.challenge && view.arena) {
        rows.push(
            token(
                'encounter:boss-health',
                'stat',
                'health',
                {
                    known: 1,
                    observed: 1,
                    currentValue: normal(view.arena.boss.hp, 7200),
                    maxValue: normal(view.arena.boss.maxHp, 7200),
                },
                encounterKey,
            ),
        );
    }
    for (const slot of Object.keys(SLOT_NAMES)) {
        const item = world.offerings[slot];
        rows.push(
            token(
                'offering-slot:' + slot,
                'offering',
                slot === 'special' ? 'interaction' : 'damage',
                { known: 1, observed: 1, occupied: Number(!!item), enabled: Number(!item) },
                null,
                item ? 'item:' + item : null,
            ),
        );
    }
    return rows;
}

function abilityDescriptors(view, ctx, legal, equippedWeapon) {
    const { h, phase } = ctx;
    const rows = [];
    const selected = new Set(legal.filter((r) => r.factors[0] === INTENT.combat).map((r) => r.factors[3]));
    for (const [button, id] of ABILITY_KEYS.entries()) {
        let spec = {};
        if (h && (button === 1 || button === 2 || button === 3)) {
            if (phase === 'shadow') {
                const pattern = button === 1 ? 'cleave' : 'smash';
                spec = attackSpec(
                    { shadow: true, pattern, variantId: offeredVariant(pattern, view.arena?.offerings) },
                    SHADOW_ATTACKS,
                );
            } else {
                const heavy = button !== 1;
                spec = weaponAttack(h, heavy, heavy ? h.follow || h.chain : (h.chain % 4) + 1);
            }
        } else if (phase === 'shadow' && button === 4 && h) {
            spec = attackSpec(
                { shadow: true, pattern: 'rush', variantId: offeredVariant('rush', view.arena?.offerings) },
                SHADOW_ATTACKS,
            );
        }
        const role =
            button === 1 || button === 2 || button === 3 ? 'damage' : button === 4 ? 'interaction' : 'movement';
        rows.push({
            id,
            role,
            enabled: selected.has(button),
            ...spec,
            cooldownMs:
                button === 6
                    ? h?.dodgeCooldownMs
                    : button === 4
                      ? phase === 'shadow'
                          ? h?.rushCooldownMs
                          : h?.parryCooldownMs
                      : 0,
            ownerKey: equippedWeapon ? prefixed('item', equippedWeapon) : null,
        });
    }
    for (let variant = 1; variant <= 3; variant++) {
        rows.push({
            id: 'variant:' + variant,
            role: 'damage',
            enabled: legal.some((r) => r.factors[0] === INTENT.variant && r.factors[5] === variant),
            ownerKey: equippedWeapon ? prefixed('item', equippedWeapon) : null,
        });
    }
    for (const item of ITEMS.filter((i) => i.slot === 'weapon')) {
        for (const [id, heavy] of [
            ['light', false],
            ['heavy', true],
        ]) {
            const spec = weaponAttack({ weapon: item.weapon }, heavy, heavy ? 0 : 1);
            rows.push({
                id: 'catalog:' + item.id + ':' + id,
                role: 'damage',
                enabled: false,
                ...spec,
                ownerKey: 'item:' + item.id,
            });
        }
    }
    return rows;
}

function landmarkDescriptors(ctx, legal) {
    const { world, phase, pos } = ctx;
    if (!pos) {
        return [];
    }
    const enabled = new Set(legal.map((row) => row.targetKey));
    const landmarks = [];
    const add = (key, x, y, radius) =>
        landmarks.push({ key, dx: x - pos.x, dy: y - pos.y, radius, enabled: enabled.has(key) });
    if (phase === 'village') {
        for (const l of LANDMARKS) {
            add(prefixed('village', l.region ?? l.id), l.x, l.y, l.radius);
        }
    } else if (phase === 'field') {
        for (const g of GATES) {
            add('field:gate:' + g.region, g.x, g.y, 86);
        }
        if (world.open.treasure && !world.open.claimed) {
            add('field:chest', CHEST.x, CHEST.y, 100);
        }
    }
    return landmarks;
}

function encode(rows) {
    assertDistinct(rows);
    const sorted = [...rows].sort(compare);
    const keys = sorted.map((r) => r.key);
    const pointers = new Map(keys.map((key, i) => [key, i]));
    const tokens = new Float32Array(keys.length * FEATURE_IDS.length);
    const mask = new Uint8Array(keys.length).fill(1);
    const links = new Int32Array(keys.length * 2).fill(-1);
    for (const [i, row] of sorted.entries()) {
        const out = tokens.subarray(i * FEATURE_IDS.length, (i + 1) * FEATURE_IDS.length);
        if (!KINDS.includes(row.kind) || !ROLES.includes(row.role)) {
            throw new Error('Unsupported semantic kind or role');
        }
        out[FIELD_INDEX.get('kind:' + row.kind)] = 1;
        out[FIELD_INDEX.get('role:' + row.role)] = 1;
        for (const [name, value] of Object.entries(row.fields)) {
            const index = FIELD_INDEX.get(name);
            if (index === undefined) {
                throw new Error('Unknown feature ID: ' + name);
            }
            out[index] = finite(Number(value));
        }
        for (const [j, key] of [row.ownerKey, row.targetKey].entries()) {
            if (key !== null) {
                if (!pointers.has(key)) {
                    throw new Error('Dangling descriptor relation: ' + key);
                }
                links[i * 2 + j] = pointers.get(key);
                out[FIELD_INDEX.get(j ? 'hasTarget' : 'hasOwner')] = 1;
            }
        }
        if (row.spatial) {
            if (row.spatial.length !== SPATIAL_FIELDS.length) {
                throw new Error('Invalid spatial descriptor');
            }
            out.set(row.spatial, GENERIC_FIELDS.length);
        }
    }
    return { keys, tokens, mask, links };
}

export class ContentSpace {
    static schema = 'catalog-ragged-1';
    static featureIds = FEATURE_IDS;
    static tokenWidth = FEATURE_IDS.length;
    static selfFeatureIds = SELF_IDS;
    static selfCount = SELF_IDS.length;

    /** Synthetic or actual visible catalogs share this exact descriptor schema. */
    static describeCatalog(catalog, inventory = {}, itemStats = false) {
        return encode(catalogRows(catalog, inventory, itemStats));
    }

    static prepare(view, state, memory = {}, itemStats = false, combatOptions = false) {
        const { spatial, legal } = WorldPolicySpace.prepareRagged(view, state);
        const observation = this.#observe(view, memory, spatial, legal, itemStats);
        const rows = this.#mapChoices(observation, legal);
        if (combatOptions) {
            // Movement already has all three duration factors. Give each
            // legal button the same support without adding new actions.
            const count = rows.length;
            for (let i = 0; i < count; i++) {
                const row = rows[i];
                if (row.intent === INTENT.combat && row.abilityKey !== 'ability:move') {
                    rows.push({ ...row, durationTicks: 4 }, { ...row, durationTicks: 8 });
                }
            }
        }
        return { observation, rows };
    }

    static observe(view, state, memory = {}, itemStats = false) {
        const { spatial, legal } = WorldPolicySpace.prepareRagged(view, state);
        return this.#observe(view, memory, spatial, legal, itemStats);
    }

    static #observe(view, memory, spatial, legal, itemStats) {
        const ctx = ownContext(view);
        const { p } = ctx;
        const enabledTargets = new Set(legal.map((row) => row.targetKey));
        const equippedWeapon = ITEMS.find((item) => item.slot === 'weapon' && item.weapon === p.weapon)?.id;
        const catalog = {
            items: ITEMS.map((item) => ({
                ...item,
                offerable: Object.hasOwn(POWERS, item.id) && !ctx.world.offerings[POWERS[item.id].slot],
            })),
            materials: {
                ...MATERIALS,
                ...Object.fromEntries(
                    spatial.contentLinks
                        .filter((k) => k?.startsWith('resource:'))
                        .map((k) => [k.slice('resource:'.length), {}]),
                ),
            },
            slots: SLOTS,
            stats: gearStats(p),
            abilities: abilityDescriptors(view, ctx, legal, equippedWeapon),
            landmarks: landmarkDescriptors(ctx, legal),
        };
        const rows = catalogRows(
            catalog,
            {
                bag: p.bag,
                levels: p.gear.levels,
                equippedBySlot: { ...p.gear.worn, weapon: equippedWeapon ?? null },
            },
            itemStats,
        );
        rows.push(...contextualDescriptors(view, ctx, spatial, legal, memory));
        for (const [i, key] of spatial.keys.entries()) {
            const t = spatial.entities.slice(i * WorldPolicySpace.entityWidth, (i + 1) * WorldPolicySpace.entityWidth);
            // V3.1's visibleKind is a catalog ordinal. The content schema
            // uses only semantic relation pointers; ordinal must never leak.
            t[SPATIAL_FIELDS.indexOf('visibleKind')] = 0;
            rows.push(
                token(
                    key,
                    'entity',
                    'interaction',
                    { observed: 1, known: 1, enabled: Number(enabledTargets.has(key)) },
                    null,
                    spatial.contentLinks[i] ?? null,
                    t,
                ),
            );
        }
        const seen = new Set(rows.map((r) => r.key));
        for (const choice of legal) {
            if (!seen.has(choice.targetKey)) {
                seen.add(choice.targetKey);
                rows.push(token(choice.targetKey, 'control', 'interaction', { known: 1, enabled: 1 }));
            }
        }
        for (const item of rows.filter((r) => r.kind === 'item')) {
            item.fields.enabled = Number(enabledTargets.has(item.key));
        }
        return { ...encode(rows), self: coreTensor(view, ctx, memory) };
    }

    /** Current engine adapter only; synthetic catalog descriptors do not create authority permissions. */
    static choices(view, state, observation = ContentSpace.observe(view, state)) {
        const { legal } = WorldPolicySpace.prepareRagged(view, state);
        return this.#mapChoices(observation, legal);
    }

    static #mapChoices(observation, legal) {
        const index = new Map(observation.keys.map((k, i) => [k, i]));
        return legal.map((row) => {
            const [intent, , direction, button, , variant] = row.factors;
            const abilityKey =
                intent === INTENT.combat
                    ? prefixed('ability', ABILITY_KEYS[button])
                    : intent === INTENT.variant
                      ? prefixed('ability', 'variant:' + variant)
                      : null;
            if (!index.has(row.targetKey) || (abilityKey && !index.has(abilityKey))) {
                throw new Error('Stale content decision pointer');
            }
            return {
                intent,
                targetIndex: index.get(row.targetKey),
                targetKey: row.targetKey,
                abilityIndex: abilityKey === null ? -1 : index.get(abilityKey),
                abilityKey,
                direction,
                variant,
                durationTicks: row.durationTicks,
                command: row.command,
            };
        });
    }
}
