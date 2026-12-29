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
    sectorHits,
    segmentDistance,
    canParry,
    parryBoss,
    REACTION,
} from './core.js';
import { STEP_MS } from './frame.js';
import { REGIONS, SPAWNS, clampField, hasLine } from './world-map.js';

export const HUNT_TYPES = {
    wolf: {
        name: '잿빛 늑대',
        item: 'fang',
        amount: 2,
        hp: 200,
        damage: 8,
        pattern: 'rush',
        radius: 24,
        range: 26,
        halfAngle: 0,
        windupMs: 1150,
        activeMs: 400,
        recoveryMs: 1250,
        aggro: 220,
        engage: 185,
        speed: 115,
    },
    challenger: {
        name: '이름 잃은 도전자',
        item: 'shard',
        amount: 2,
        hp: 280,
        damage: 10,
        pattern: 'cleave',
        radius: 20,
        range: 104,
        halfAngle: 1.12,
        windupMs: 1000,
        activeMs: 200,
        recoveryMs: 1200,
        aggro: 210,
        engage: 87,
        speed: 90,
    },
    ember: {
        name: '잉걸 바위',
        item: 'heart',
        amount: 1,
        hp: 400,
        damage: 16,
        pattern: 'smash',
        radius: 32,
        range: 86,
        halfAngle: M.PI,
        windupMs: 1400,
        activeMs: 250,
        recoveryMs: 1600,
        aggro: 230,
        engage: 200,
        speed: 40,
    },
};
const distance = (a, b) => M.hypot(a.x - b.x, a.y - b.y);
const pos = (actor) => ({ x: actor.x, y: actor.y });
const spawnById = new Map(SPAWNS.map((s) => [s.id, s]));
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
    const hp = M.round(((spec.hp * dropCount(spec, level)) / spec.amount) * (1 + 0.3 * (level - 1)));
    return {
        ...site,
        z: 0,
        angle: M.PI / 2,
        hp,
        maxHp: hp,
        level,
        damage: spec.damage + level - 1,
        pattern: spec.pattern,
        radius: spec.radius,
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
export function createHunt() {
    return {
        monsters: SPAWNS.map((site) => spawn(site, 1)),
        drops: [],
        serial: 0,
        regions: Object.fromEntries(REGIONS.map(({ id }) => [id, { level: 1, kills: 0, lastKill: 0 }])),
    };
}
function phase(m, state, ms = 0) {
    m.state = state;
    m.timerMs = m.durationMs = ms;
}
function reward(hunt, m, id, tick, open) {
    const spec = HUNT_TYPES[m.kind],
        region = hunt.regions[m.region];
    const amount = dropCount(spec, m.level);
    for (let i = 0; i < amount; i++) {
        const angle = (i * M.PI * 2) / amount + 1.2;
        const dest = { x: m.x + M.cos(angle) * 52, y: m.y + M.sin(angle) * 52, radius: 6 };
        clampField(dest, open, m);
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
function collect(hunt, hunters, tick, emit, open) {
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
                (age >= CLAIM_MS || id === drop.owner) &&
                distance(hero, drop) <= 60 &&
                hasLine(hero, drop, open),
        );
        if (!owner) {
            return true;
        }
        owner.bag[drop.item]++;
        emit({ type: 'hunt-pickup', id: owner.id, item: drop.item, drop: drop.id, x: drop.x, y: drop.y });
        return false;
    });
}

// Free flight on a flat field has no persistent contact manifold. The three
// fixed substeps only depend on the actor's saved velocity and position.
function flight(body, open) {
    const pushed = body.reaction === REACTION.hit || body.reaction === REACTION.knock;
    if (!pushed && !body.air) {
        return;
    }
    const dt = STEP_MS / 3000;
    for (let i = 0; i < 3; i++) {
        if (pushed) {
            const from = pos(body);
            body.x += body.pushX * 40 * dt;
            body.y += body.pushY * 40 * dt;
            clampField(body, open, from);
            body.pushZ -= 30 * dt;
            body.z = M.max(0, body.z + body.pushZ * dt);
            const damping = M.exp(-(body.z > 0 ? 1.5 : 12) * dt);
            body.pushX *= damping;
            body.pushY *= damping;
        } else {
            body.vz -= body.gravity * dt;
            body.z = M.max(0, body.z + body.vz * dt);
        }
    }
}
function advanceHunter(hunt, hunter, tick, emit, open) {
    const { battle, id, input } = hunter;
    const h = battle.hero;
    battle.timeMs += STEP_MS;
    battle.events = [];
    if (!h.hp) {
        return;
    }
    const near = hunt.monsters
        .filter((m) => m.hp && hasLine(h, m, open))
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
    if (moving || input.jump || input.dodge || input.parryPressed || h.charging || h.reaction) {
        battle.queued = null;
    } else if (input.heavyPressed || input.attackPressed) {
        battle.queued = { key: input.heavyPressed ? 'heavyPressed' : 'attackPressed', until: tick * STEP_MS + 140 };
    }
    if (battle.queued && tick * STEP_MS <= battle.queued.until) {
        value[battle.queued.key] = true;
    } else {
        battle.queued = null;
    }
    const from = pos(h);
    battle.boss.reaction = target && distance(target, h) < 145 ? target.reaction : 0;
    updateHero(battle, value, STEP_MS, (actor) => clampField(actor, open, from));
    flight(h, open);
    const candidates = near.filter((m) => hasLine(h, m, open));
    if (!h.dodgeMs && h.air !== 3 && !h.reaction) {
        for (const m of candidates) {
            const d = distance(h, m),
                r = h.radius + m.radius;
            if ((m.victim && m.victim !== id) || d >= r || (m.pattern === 'rush' && m.state === 'active')) {
                continue;
            }
            const angle = d ? M.atan2(h.y - m.y, h.x - m.x) : h.angle + M.PI;
            h.x = m.x + M.cos(angle) * r;
            h.y = m.y + M.sin(angle) * r;
            clampField(h, open, from);
        }
    }
    resolveHero(battle, candidates, (b, amount, heavy, move, m) => {
        const damage = damageTarget(b, amount, heavy, move, m);
        m.hurtMs = 180;
        emit({ type: 'hunt-hit', id, monster: m.id, x: m.x, y: m.y, damage, heavy });
        if (!m.hp) {
            reward(hunt, m, id, tick, open);
            emit({ type: 'hunt-kill', id, monster: m.id, x: m.x, y: m.y, item: HUNT_TYPES[m.kind].item });
        }
    });
    if (!h.attack || h.charging || h.tiredMs || battle.events.some((e) => e.type === 'swing')) {
        battle.queued = null;
    }
}
function moveToward(m, target, speed, open) {
    const prev = pos(m);
    m.angle = M.atan2(target.y - m.y, target.x - m.x);
    const delta = M.min(distance(target, m), (speed * STEP_MS) / 1000);
    m.x += M.cos(m.angle) * delta;
    m.y += M.sin(m.angle) * delta;
    clampField(m, open, prev);
}
function windup(m, hero, spec, open) {
    m.originX = m.x;
    m.originY = m.y;
    m.attackHit = false;
    m.angle = M.atan2(hero.y - m.y, hero.x - m.x);
    const aim =
        m.pattern === 'rush'
            ? { x: m.x + M.cos(m.angle) * 215, y: m.y + M.sin(m.angle) * 215, radius: m.radius }
            : pos(hero);
    clampField(aim, open, m);
    m.targetX = aim.x;
    m.targetY = aim.y;
    phase(m, 'windup', spec.windupMs);
}
function strike(m, hunter, open, emit) {
    const { id, battle } = hunter,
        h = battle.hero;
    const before = pos(m);
    if (m.pattern === 'rush') {
        const t = 1 - m.timerMs / m.durationMs;
        m.x = m.originX + (m.targetX - m.originX) * t;
        m.y = m.originY + (m.targetY - m.originY) * t;
        const x = m.x,
            y = m.y;
        clampField(m, open, before);
        if (m.x !== x || m.y !== y) {
            m.timerMs = 0;
        }
    }
    if (m.attackHit || !h.hp || !hasLine(m, h, open)) {
        return;
    }
    const zone =
        m.pattern === 'cleave'
            ? sectorHits(m, h, m.range, m.halfAngle, m.angle)
            : m.pattern === 'rush'
              ? segmentDistance(h, before, m) <= m.range + h.radius
              : M.hypot(h.x - m.targetX, h.y - m.targetY) <= m.range + h.radius;
    if (!zone || h.z > (m.pattern === 'smash' ? 5 : 1.45)) {
        return;
    }
    if (m.pattern !== 'smash' && canParry(h, m)) {
        parryBoss(battle, m);
        emit({ type: 'hunt-parry', id, monster: m.id, x: m.x, y: m.y });
    } else if (hurtHero(battle, m.damage, m.pattern, m)) {
        m.attackHit = true;
        battle.queued = null;
        emit({ type: 'hunt-hurt', id, monster: m.id, x: h.x, y: h.y, damage: m.damage });
    }
}
function advanceMonster(m, hunters, open, emit) {
    const spec = HUNT_TYPES[m.kind],
        home = spawnById.get(m.id);
    m.hurtMs = M.max(0, m.hurtMs - STEP_MS);
    m.timerMs = M.max(0, m.timerMs - STEP_MS);
    advanceReaction(m, STEP_MS);
    if (m.reaction) {
        flight(m, open);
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
            if (hero.hp && d < closest && distance(home, hero) <= spec.aggro && hasLine(m, hero, open)) {
                closest = d;
                hunter = h;
            }
        }
        if (!hunter) {
            m.victim = null;
            phase(m, 'idle');
            if (distance(m, home) > 1) {
                moveToward(m, home, 130, open);
            }
            return;
        }
        m.victim = hunter.id;
        if (closest > spec.engage) {
            phase(m, 'chase');
            moveToward(m, hunter.battle.hero, spec.speed, open);
        } else {
            windup(m, hunter.battle.hero, spec, open);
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
    if (m.state === 'active') {
        strike(m, target, open, emit);
        if (!m.timerMs) {
            phase(m, 'recovery', spec.recoveryMs);
        }
    }
}

export function stepHunt(hunt, hunters, tick, emit, open) {
    for (const region of Object.values(hunt.regions)) {
        if (region.level > 1 && (tick - region.lastKill) * STEP_MS >= REST_MS) {
            region.level--;
            region.lastKill = tick;
        }
    }
    for (const hunter of hunters) {
        advanceHunter(hunt, hunter, tick, emit, open);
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
                hunt.monsters[i] = spawn(spawnById.get(m.id), hunt.regions[m.region].level);
            }
        } else {
            advanceMonster(m, hunters, open, emit);
        }
    }
    collect(hunt, hunters, tick, emit, open);
}
