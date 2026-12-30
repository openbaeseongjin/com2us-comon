import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { ARENA, clampToArena } from './core.js';
import { contactOf } from './contacts.js';
import { diskHits, sweptHits, waveHits } from './attack-shapes.js';

export const SHADOW_ATTACKS = {
    cleave: { windupMs: 400, activeMs: 200, recoveryMs: 600, radius: 84, halfAngle: 1.14, damage: 5, parryable: true },
    smash: { windupMs: 850, activeMs: 150, recoveryMs: 950, radius: 68, range: 86, damage: 12, parryable: false },
    rush: { windupMs: 550, activeMs: 350, recoveryMs: 900, radius: 18, range: 210, damage: 8, parryable: true },
    wave: { windupMs: 600, activeMs: 500, recoveryMs: 1100, radius: 12, speed: 280, damage: 6, parryable: false },
};
export function offeredVariant(pattern, offerings) {
    if (pattern === 'cleave') {
        return offerings?.normal === 'greatsword' ? 1 : offerings?.normal === 'axe' ? 2 : 0;
    }
    if (pattern === 'smash' && offerings?.heavy === 'hammer') {
        return 3;
    }
    if (pattern === 'rush' && offerings?.special === 'spear') {
        return 4;
    }
    return 0;
}
// Read only the version locked at windup, including on the second strike.
export function attackSpec(actor, attacks) {
    const a = attacks[actor.pattern];
    switch (actor.variantId) {
        case 1:
            return actor.second ? { ...a, windupMs: 550, recoveryMs: a.recoveryMs + 250 } : a;
        case 2:
            return { ...a, activeMs: 350, halfAngle: M.PI, windupMs: a.windupMs + 200, recoveryMs: a.recoveryMs + 250 };
        case 3:
            return actor.second && !actor.shadow
                ? { ...a, windupMs: 600, activeMs: 500, recoveryMs: 1250, radius: 12, damage: 12 }
                : a;
        case 4:
            return { ...a, range: actor.shadow ? 300 : 520, recoveryMs: a.recoveryMs + 200 };
        default:
            return a;
    }
}
export function followUp(actor, hero) {
    if (actor.second || (actor.variantId !== 1 && actor.variantId !== 3)) {
        return false;
    }
    actor.second = 1;
    actor.attackHit = actor.evaded = false;
    if (actor.variantId === 3) {
        actor.pattern = 'wave';
        actor.originX = actor.targetX;
        actor.originY = actor.targetY;
        actor.waveRadius = 0;
    } else {
        actor.originX = actor.x;
        actor.originY = actor.y;
        actor.angle = M.atan2(hero.y - actor.y, hero.x - actor.x);
    }
    phase(actor, 'windup', actor.variantId === 3 ? 600 : 550);
    return true;
}
export const SHADOW_RUSH_COOLDOWN_MS = 4500;
export const SHADOW_DODGE_COOLDOWN_MS = 1200;

export function createShadow(battle, id, seat, tick) {
    // Maximise clearance from the actual challenger and earlier summons. Seat
    // order resolves ties, including simultaneous requests in the same tick.
    let x,
        y,
        best = -1;
    for (let i = 0; i < 12; i++) {
        const angle = ((seat * 3 + i) * M.PI) / 6;
        const px = ARENA.x + M.cos(angle) * 210,
            py = ARENA.y + M.sin(angle) * 210;
        const gap = M.min(...[battle.hero, ...battle.shadows].map((a) => M.hypot(px - a.x, py - a.y)));
        if (gap > best) {
            best = gap;
            x = px;
            y = py;
        }
    }
    return {
        id,
        seat,
        shadow: true,
        x,
        y,
        z: 0,
        radius: 18,
        angle: M.atan2(battle.hero.y - y, battle.hero.x - x),
        walk: 0,
        hp: 180,
        maxHp: 180,
        hits: 0,
        damageDealt: 0,
        poise: 40,
        maxPoise: 40,
        hurtMs: 0,
        state: 'idle',
        pattern: 'cleave',
        variantId: 0,
        second: 0,
        shieldMs: 0,
        shieldCooldownMs: 0,
        waveRadius: 0,
        timerMs: 0,
        durationMs: 0,
        attackHit: false,
        evaded: false,
        parried: false,
        originX: x,
        originY: y,
        targetX: x,
        targetY: y,
        dodgeMs: 0,
        dodgeCooldownMs: 0,
        dodgeX: 0,
        dodgeY: 0,
        rushCooldownMs: 0,
        reaction: 0,
        reactionTimeMs: 0,
        pushX: 0,
        pushY: 0,
        pushZ: 0,
        spawnUntil: tick + 30,
        endTick: tick + 430,
        spawning: true,
        lastInput: tick,
        input: {},
    };
}

function phase(s, state, ms) {
    s.state = state;
    s.durationMs = s.timerMs = ms;
}

function windup(s, pattern, offerings) {
    s.pattern = pattern;
    s.variantId = offeredVariant(pattern, offerings);
    s.second = 0;
    const a = attackSpec(s, SHADOW_ATTACKS);
    s.evaded = s.attackHit = s.parried = false;
    s.originX = s.x;
    s.originY = s.y;
    const range = a.range ?? a.radius;
    const at = {
        x: s.x + M.cos(s.angle) * range,
        y: s.y + M.sin(s.angle) * range,
        radius: pattern === 'rush' ? s.radius : 0,
    };
    clampToArena(at);
    s.targetX = at.x;
    s.targetY = at.y;
    if (pattern === 'rush') {
        s.rushCooldownMs = SHADOW_RUSH_COOLDOWN_MS;
        if (offerings?.special === 'sword') {
            s.shieldMs = 2000;
            s.shieldCooldownMs = SHADOW_RUSH_COOLDOWN_MS;
        }
    }
    phase(s, 'windup', a.windupMs);
}

export function updateShadow(s, hero, dt, motor, offerings) {
    const { attackPressed, heavyPressed, parryPressed, dodge, moveX = 0, moveY = 0, heading, aimBoss } = s.input;
    s.input.attackPressed = s.input.heavyPressed = s.input.parryPressed = s.input.dodge = false;
    s.hurtMs = M.max(0, s.hurtMs - dt);
    s.dodgeCooldownMs = M.max(0, s.dodgeCooldownMs - dt);
    s.rushCooldownMs = M.max(0, s.rushCooldownMs - dt);
    s.shieldMs = M.max(0, s.shieldMs - dt);
    s.shieldCooldownMs = M.max(0, s.shieldCooldownMs - dt);
    s.dodgeMs = M.max(0, s.dodgeMs - dt);
    s.timerMs = M.max(0, s.timerMs - dt);
    if (s.reaction) {
        return;
    }
    if (s.state === 'recovery' && !s.timerMs) {
        s.parried = false;
        phase(s, 'idle', 0);
    }
    if (s.state === 'windup' && !s.timerMs) {
        phase(s, 'active', attackSpec(s, SHADOW_ATTACKS).activeMs);
    }
    if (s.state === 'active' && s.pattern === 'rush') {
        s.lastX = s.x;
        s.lastY = s.y;
        motor.x = ((s.targetX - s.originX) * 1000) / s.durationMs;
        motor.y = ((s.targetY - s.originY) * 1000) / s.durationMs;
    }
    if (s.state === 'active' && s.pattern === 'wave') {
        s.prevWave = { dx: s.originX - hero.x, dy: s.originY - hero.y, waveRadius: s.waveRadius };
        s.waveRadius += (SHADOW_ATTACKS.wave.speed * dt) / 1000;
    }
    if (s.state !== 'idle') {
        return;
    }
    const length = M.hypot(moveX, moveY);
    if (!s.dodgeMs) {
        if (aimBoss) {
            s.angle = M.atan2(hero.y - s.y, hero.x - s.x);
        } else if (Number.isFinite(heading)) {
            s.angle = heading - M.PI / 2;
        }
        if (dodge && !s.dodgeCooldownMs) {
            s.dodgeMs = 250;
            s.dodgeCooldownMs = SHADOW_DODGE_COOLDOWN_MS;
            s.dodgeX = length ? moveX / length : M.cos(s.angle);
            s.dodgeY = length ? moveY / length : M.sin(s.angle);
        } else if (parryPressed && !s.rushCooldownMs) {
            windup(s, 'rush', offerings);
        } else if (heavyPressed) {
            windup(s, 'smash', offerings);
        } else if (attackPressed) {
            windup(s, 'cleave', offerings);
        }
    }
    if (s.dodgeMs) {
        motor.x = s.dodgeX * 510;
        motor.y = s.dodgeY * 510;
    } else if (length && s.state === 'idle') {
        motor.x = (moveX / length) * 175;
        motor.y = (moveY / length) * 175;
        s.walk += dt * 0.011;
    }
}

export function shadowStrike(s, hero, impacts) {
    if (s.pattern === 'wave') {
        return waveHits({ x: s.originX, y: s.originY }, s.prevWave, s.waveRadius, SHADOW_ATTACKS.wave.radius, hero);
    }
    if (s.pattern === 'smash') {
        return diskHits(s.targetX, s.targetY, SHADOW_ATTACKS.smash.radius, hero);
    }
    if (s.pattern === 'rush') {
        if (s.variantId === 4) {
            return sweptHits({ x: s.lastX, y: s.lastY }, s, s.radius, hero);
        }
        return impacts.get(s) === hero;
    }
    return !!contactOf(s, hero);
}

export function finishShadow(s, dt, impacts, hero) {
    if (s.timerMs <= dt || (s.pattern === 'rush' && impacts.has(s))) {
        if (!followUp(s, hero)) {
            phase(s, 'recovery', attackSpec(s, SHADOW_ATTACKS).recoveryMs);
        }
    }
}
