import { contactOf } from './contacts.js';
// Open-field combat shares the boss game's weapon, hit, dodge and poise paths.
// Each spawn owns its territory and its target. An attack cannot be dragged
// across a bystander to turn a PvE enemy into a PvP projectile.
import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import {
    updateHero,
    resolveHero,
    damageTarget,
    hurtHero,
    advanceReaction,
    canParry,
    guardAttack,
    parryBoss,
} from './core.js';
import { createCombatSpace } from './physics.js';
import { diskHits } from './attack-shapes.js';
import { STEP_MS } from './frame.js';
import { prepareLeap } from './leap.js';
import { REGIONS, fieldLayout, clampField, hasLine } from './world-map.js';

export const HUNT_TYPES = {
    wolf: {
        name: '잿빛 늑대',
        item: 'fang',
        amount: 2,
        hp: 85,
        damage: 22,
        pattern: 'rush',
        radius: 24,
        halfLength: 22,
        range: 26,
        halfAngle: 0,
        windupMs: 600,
        activeMs: 400,
        recoveryMs: 700,
        aggro: 220,
        engage: 185,
        speed: 115,
    },
    challenger: {
        name: '이름 잃은 도전자',
        item: 'shard',
        amount: 2,
        hp: 110,
        damage: 26,
        pattern: 'cleave',
        radius: 20,
        range: 104,
        halfAngle: 1.12,
        windupMs: 600,
        activeMs: 200,
        recoveryMs: 800,
        aggro: 210,
        engage: 87,
        speed: 90,
    },
    ember: {
        name: '잉걸 바위',
        item: 'heart',
        amount: 1,
        hp: 130,
        damage: 36,
        pattern: 'smash',
        radius: 32,
        range: 86,
        halfAngle: M.PI,
        windupMs: 800,
        activeMs: 250,
        recoveryMs: 1100,
        aggro: 230,
        engage: 200,
        speed: 40,
    },
};
const distance = (a, b) => M.hypot(a.x - b.x, a.y - b.y);
const pos = (actor) => ({ x: actor.x, y: actor.y });
const MAX_LEVEL = 6;
const REST_MS = 30000;
const SCATTER_MS = 350;
const CLAIM_MS = 500;
function dropCount(spec, level) {
    return spec.amount + M.floor((level - 1) / 2);
}
function spawn(site, level) {
    const spec = HUNT_TYPES[site.kind];
    // Extra material can never outpace the increase in health per item.
    const hp = M.round(((spec.hp * dropCount(spec, level)) / spec.amount) * (1 + 0.05 * (level - 1)));
    return {
        ...site,
        z: 0,
        angle: M.PI / 2,
        hp,
        maxHp: hp,
        level,
        damage: spec.damage + 3 * (level - 1),
        pattern: spec.pattern,
        radius: spec.radius,
        halfLength: spec.halfLength ?? 0,
        range: spec.range,
        halfAngle: spec.halfAngle,
        originX: site.x,
        originY: site.y,
        targetX: site.x,
        targetY: site.y,
        state: 'idle',
        timerMs: 0,
        durationMs: 0,
        hurtMs: 0,
        victim: null,
        parried: false,
        attackHit: false,
        poise: 145,
        maxPoise: 145,
        reaction: 0,
        reactionTimeMs: 0,
        pushX: 0,
        pushY: 0,
        pushZ: 0,
    };
}
export function createHunt(seed = 1) {
    return {
        seed,
        monsters: fieldLayout(seed).spawns.map((site) => spawn(site, 1)),
        drops: [],
        serial: 0,
        regions: Object.fromEntries(REGIONS.map(({ id }) => [id, { level: 1, kills: 0, lastKill: 0 }])),
    };
}
function phase(m, state, ms = 0) {
    m.state = state;
    m.timerMs = m.durationMs = ms;
}
function reward(hunt, m, id, tick, seed) {
    const spec = HUNT_TYPES[m.kind],
        region = hunt.regions[m.region];
    const amount = dropCount(spec, m.level);
    for (let i = 0; i < amount; i++) {
        const angle = (i * M.PI * 2) / amount + 1.2;
        const dest = { x: m.x + M.cos(angle) * 52, y: m.y + M.sin(angle) * 52, radius: 6 };
        clampField(dest, seed, m);
        hunt.drops.push({
            id: ++hunt.serial,
            item: spec.item,
            owner: id,
            born: tick,
            x: m.x,
            y: m.y,
            z: 0.45,
            originX: m.x,
            originY: m.y,
            targetX: dest.x,
            targetY: dest.y,
        });
    }
    region.kills++;
    region.lastKill = tick;
    region.level = M.min(MAX_LEVEL, region.level + 1);
    phase(m, 'dead', 15000);
}
function collect(hunt, hunters, tick, emit, seed) {
    hunt.drops = hunt.drops.filter((drop) => {
        const age = (tick - drop.born) * STEP_MS;
        if (age >= 45000) {
            return false;
        }
        const t = M.min(age / SCATTER_MS, 1);
        drop.x = drop.originX + (drop.targetX - drop.originX) * t;
        drop.y = drop.originY + (drop.targetY - drop.originY) * t;
        drop.z = (1 - t) * (0.45 + 3.4 * t);
        if (t < 1) {
            return true;
        }
        const owner = hunters.find(
            ({ id, battle: { hero } }) =>
                hero.hp > 0 &&
                !hero.leapPower &&
                (age >= CLAIM_MS || id === drop.owner) &&
                distance(hero, drop) <= 60 &&
                hasLine(hero, drop, seed),
        );
        if (!owner) {
            return true;
        }
        owner.bag[drop.item]++;
        emit({ type: 'hunt-pickup', id: owner.id, item: drop.item, drop: drop.id, x: drop.x, y: drop.y });
        return false;
    });
}

function planHunter(hunt, hunter, tick, seed, motor) {
    const { battle, input } = hunter;
    const h = battle.hero;
    battle.timeMs += STEP_MS;
    battle.events = [];
    if (!h.hp) {
        return;
    }
    const near = hunt.monsters
        .filter((m) => m.hp && distance(h, m) < 1100 && hasLine(h, m, seed))
        .sort((a, b) => distance(a, h) - distance(b, h));
    const target = near[0];
    const value = { ...input };
    if (input.aimBoss && target) {
        value.aimX = target.x;
        value.aimY = target.y;
    } else if (Number.isFinite(input.heading)) {
        value.aimX = h.x + M.sin(input.heading) * 300;
        value.aimY = h.y - M.cos(input.heading) * 300;
    }
    const moving = input.moveX || input.moveY;
    if (
        moving ||
        input.jump ||
        h.leapMs ||
        h.leapPower ||
        input.dodge ||
        input.parryPressed ||
        h.charging ||
        h.reaction
    ) {
        battle.queued = null;
    } else if (input.heavyPressed || input.attackPressed) {
        battle.queued = { key: input.heavyPressed ? 'heavyPressed' : 'attackPressed', until: tick * STEP_MS + 140 };
    }
    if (battle.queued && tick * STEP_MS <= battle.queued.until) {
        value[battle.queued.key] = true;
    } else {
        battle.queued = null;
    }

    battle.boss.reaction = target && distance(target, h) < 145 ? target.reaction : 0;
    prepareLeap(h, value);
    updateHero(battle, value, STEP_MS, motor);
}
function resolveHunter(hunt, hunter, tick, emit, seed) {
    const { id, battle } = hunter;
    const h = battle.hero;
    const candidates = hunt.monsters.filter((m) => m.hp && distance(h, m) < 1100 && hasLine(h, m, seed));
    resolveHero(battle, candidates, (b, amount, heavy, move, m) => {
        const damage = damageTarget(b, amount, heavy, move, m);
        m.hurtMs = 180;
        emit({
            ...b.events.findLast((e) => e.type === 'hit'),
            type: 'hunt-hit',
            id,
            monster: m.id,
            x: m.x,
            y: m.y,
            damage,
            heavy,
        });
        if (!m.hp) {
            reward(hunt, m, id, tick, seed);
            emit({ type: 'hunt-kill', id, monster: m.id, x: m.x, y: m.y, item: HUNT_TYPES[m.kind].item });
        }
    });
    if (!h.attack || h.charging || h.tiredMs || battle.events.some((e) => e.type === 'swing')) {
        battle.queued = null;
    }
}
function moveToward(m, target, speed, motor) {
    m.angle = M.atan2(target.y - m.y, target.x - m.x);
    const delta = M.min((distance(target, m) * 1000) / STEP_MS, speed);
    motor.x = M.cos(m.angle) * delta;
    motor.y = M.sin(m.angle) * delta;
}
function windup(m, hero, spec, seed) {
    m.originX = m.x;
    m.originY = m.y;
    m.attackHit = false;
    m.angle = M.atan2(hero.y - m.y, hero.x - m.x);
    const aim =
        m.pattern === 'rush'
            ? { x: m.x + M.cos(m.angle) * 215, y: m.y + M.sin(m.angle) * 215, radius: m.radius }
            : pos(hero);
    clampField(aim, seed, m);
    m.targetX = aim.x;
    m.targetY = aim.y;
    phase(m, 'windup', spec.windupMs);
}
function strike(m, hunter, seed, emit, impacts) {
    const { id, battle } = hunter,
        h = battle.hero;
    if (m.attackHit || !h.hp || !hasLine(m, h, seed)) {
        return;
    }
    const zone =
        m.pattern === 'cleave'
            ? !!contactOf(m, h)
            : m.pattern === 'rush'
              ? impacts.get(m) === h
              : diskHits(m.targetX, m.targetY, m.range, h);
    if (!zone || h.z > (m.pattern === 'smash' ? 5 : 1.45)) {
        return;
    }
    if (m.pattern !== 'smash' && canParry(h, m)) {
        parryBoss(battle, m);
        emit({ type: 'hunt-parry', id, monster: m.id, x: m.x, y: m.y });
    } else if (m.pattern !== 'smash' && guardAttack(battle, m)) {
        m.attackHit = true;
        battle.queued = null;
        phase(m, 'recovery', HUNT_TYPES[m.kind].recoveryMs);
        emit({ type: 'hunt-guard', id, monster: m.id, x: m.x, y: m.y, guarded: true });
    } else if (hurtHero(battle, m.damage, m.pattern, m)) {
        m.attackHit = true;
        battle.queued = null;
        emit({
            ...battle.events.findLast((e) => e.type === 'hurt'),
            type: 'hunt-hurt',
            id,
            monster: m.id,
            x: h.x,
            y: h.y,
        });
    }
}
function planMonster(m, hunters, seed, motor) {
    const spec = HUNT_TYPES[m.kind],
        home = fieldLayout(seed).spawnById.get(m.id);
    m.hurtMs = M.max(0, m.hurtMs - STEP_MS);
    const remainingMs = m.timerMs;
    m.timerMs = M.max(0, m.timerMs - STEP_MS);
    advanceReaction(m, STEP_MS);
    if (m.reaction) {
        return;
    }
    if (m.state === 'recovery') {
        if (m.timerMs) {
            return;
        }
        m.parried = false;
        phase(m, 'idle');
    }
    if (m.state === 'idle' || m.state === 'chase') {
        let hunter,
            closest = Infinity;
        for (const h of hunters) {
            const hero = h.battle.hero;
            const d = distance(m, hero);
            if (hero.hp && d < closest && distance(home, hero) <= spec.aggro && hasLine(m, hero, seed)) {
                closest = d;
                hunter = h;
            }
        }
        if (!hunter) {
            m.victim = null;
            phase(m, 'idle');
            if (distance(m, home) > 1) {
                moveToward(m, home, 130, motor);
            }
            return;
        }
        m.victim = hunter.id;
        if (closest > spec.engage) {
            phase(m, 'chase');
            moveToward(m, hunter.battle.hero, spec.speed, motor);
        } else {
            windup(m, hunter.battle.hero, spec, seed);
        }
        return;
    }
    const target = hunters.find((h) => h.id === m.victim && h.battle.hero.hp);
    if (!target) {
        phase(m, 'recovery', spec.recoveryMs);
        return;
    }
    if (m.state === 'windup' && m.timerMs === 0) {
        phase(m, 'active', spec.activeMs);
    }
    if (m.state === 'active' && m.pattern === 'rush') {
        const t = (M.min(remainingMs, STEP_MS) * 1000) / (m.durationMs * STEP_MS);
        motor.x = (m.targetX - m.originX) * t;
        motor.y = (m.targetY - m.originY) * t;
    }
}
function resolveMonster(m, hunters, seed, emit, impacts) {
    if (!m.hp || m.reaction || m.state !== 'active') {
        return;
    }
    const target = hunters.find((h) => h.id === m.victim && h.battle.hero.hp);
    if (target) {
        strike(m, target, seed, emit, impacts);
    }
    if (m.state === 'active' && (!target || !m.timerMs || impacts.has(m))) {
        phase(m, 'recovery', HUNT_TYPES[m.kind].recoveryMs);
    }
}

// Rapier rebuilds contact maps in a different iteration order on restore. Use
// the sealed end-of-tick snapshot for *every* next step, including uninterrupted
// play. Saving a HUD frame or joining a room never changes the next input state.
const solvers = new WeakMap();
export function disposeHunt(hunt) {
    solvers.get(hunt)?.prepared?.free();
    solvers.delete(hunt);
}
export function saveHunt(hunt) {
    return structuredClone(solvers.get(hunt)?.snapshot ?? null);
}
export function loadHunt(hunt, checkpoint) {
    if (checkpoint) {
        const prepared = createCombatSpace(true, checkpoint, hunt.seed);
        disposeHunt(hunt);
        solvers.set(hunt, { prepared, snapshot: structuredClone(checkpoint) });
    } else {
        disposeHunt(hunt);
    }
}
export function stepHunt(hunt, hunters, tick, emit) {
    const { seed } = hunt;
    const { spawnById } = fieldLayout(seed);
    for (const region of Object.values(hunt.regions)) {
        if (region.level > 1 && (tick - region.lastKill) * STEP_MS >= REST_MS) {
            region.level--;
            region.lastKill = tick;
        }
    }
    for (let i = 0; i < hunt.monsters.length; i++) {
        const m = hunt.monsters[i];
        const level = hunt.regions[m.region].level;
        if (m.level !== level && m.state === 'idle' && m.hp === m.maxHp && !m.reaction) {
            // Scale untouched prey immediately; never reset a hunter's progress.
            const fresh = spawn(spawnById.get(m.id), level);
            m.hp = m.maxHp = fresh.hp;
            m.damage = fresh.damage;
            m.level = level;
        }
        if (!m.hp) {
            m.timerMs -= STEP_MS;
            if (m.timerMs <= 0) {
                const home = spawnById.get(m.id);
                const occupied =
                    hunters.some(
                        (p) => distance(p.battle.hero, home) <= p.battle.hero.radius + m.radius + m.halfLength,
                    ) ||
                    hunt.monsters.some(
                        (other) =>
                            other.hp &&
                            distance(other, home) <= other.radius + other.halfLength + m.radius + m.halfLength,
                    );
                if (!occupied) {
                    hunt.monsters[i] = spawn(home, level);
                }
            }
        }
    }
    const living = hunt.monsters.filter((m) => m.hp > 0);
    if (
        !hunters.length &&
        living.every((m) => !m.reaction && m.state === 'idle' && distance(m, spawnById.get(m.id)) <= 1)
    ) {
        disposeHunt(hunt);
    } else {
        const state = solvers.get(hunt);
        const space = state?.prepared ?? createCombatSpace(true, state?.snapshot, seed);
        solvers.delete(hunt);
        try {
            const entries = [
                ...hunters.map((h) => ({ key: 'hero/' + h.id, kind: 'hero', actor: h.battle.hero })),
                ...living.map((m) => ({ key: 'monster/' + m.id, kind: m.kind, actor: m })),
            ];
            const motors = space.begin(entries);
            for (const hunter of hunters) {
                planHunter(hunt, hunter, tick, seed, motors.get(hunter.battle.hero));
            }
            for (const m of living) {
                planMonster(m, hunters, seed, motors.get(m));
            }
            const impacts = space.advance();
            for (const hunter of hunters) {
                resolveHunter(hunt, hunter, tick, emit, seed);
                for (const event of hunter.battle.events) {
                    if (event.type === 'leap' || event.type === 'leapLand') {
                        emit({ ...event, id: hunter.id });
                    }
                }
            }
            for (const m of living) {
                resolveMonster(m, hunters, seed, emit, impacts);
            }
            solvers.set(hunt, { snapshot: space.save() });
        } finally {
            space.free();
        }
    }
    collect(hunt, hunters, tick, emit, seed);
}
