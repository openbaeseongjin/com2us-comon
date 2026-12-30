import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { ARENA, clampToArena } from './core.js';
import { STEP_MS } from './frame.js';
import { contactOf } from './contacts.js';
import { diskHits, sweptHits, waveHits } from './attack-shapes.js';

export const SHADOW_ATTACKS = {
    cleave: { windupMs: 400, activeMs: 200, recoveryMs: 400, radius: 84, halfAngle: 1.14, damage: 5, parryable: true },
    smash: { windupMs: 850, activeMs: 150, recoveryMs: 650, radius: 68, range: 86, damage: 12, parryable: false },
    rush: { windupMs: 550, activeMs: 350, recoveryMs: 600, radius: 18, range: 210, damage: 8, parryable: true },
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
    const base = attacks[actor.pattern];
    const a =
        actor.shadow && actor.pattern === 'smash' && actor.finisher ? { ...base, windupMs: 650, damage: 16 } : base;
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
            return { ...a, range: actor.shadow ? 300 : 780, recoveryMs: a.recoveryMs + 200 };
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
const SHADOW_SPAWN_MS = 1500;
const SHADOW_ACTIVE_MS = 20000;
export const SHADOW_BUFFER_MS = 150;
export const SHADOW_BUTTONS = Object.freeze(['dodge', 'heavyPressed', 'attackPressed']);
const CHAIN_MS = 1000;
const LINK_RECOVERY_MS = 150;
const STEP_IN_MS = 200;
const STEP_IN_PX = 16;
const CHAIN_BUFFER_MS = SHADOW_ATTACKS.cleave.activeMs - STEP_MS + LINK_RECOVERY_MS;
const SHADOW_SPEED = 225;

export const SHADOW_RUSH_COOLDOWN_MS = 4500;
export const SHADOW_DODGE_COOLDOWN_MS = 1200;

export function createShadow(battle, id, seat, tick) {
    // Start one rush from the challenger even at the far wall. Maximise
    // clearance from the wall, the warden and earlier summons in seat order.
    const range = SHADOW_ATTACKS.rush.range;
    const obstacles = [battle.boss, ...battle.shadows];
    let x,
        y,
        best = -Infinity;
    for (let i = 0; i < 12; i++) {
        const angle = ((seat * 3 + i) * M.PI) / 6;
        const px = battle.hero.x + M.cos(angle) * range,
            py = battle.hero.y + M.sin(angle) * range;
        const gap = M.min(
            ARENA.radius - M.hypot(px - ARENA.x, py - ARENA.y),
            ...obstacles.map((a) => M.hypot(px - a.x, py - a.y) - a.radius),
        );
        if (gap > best) {
            best = gap;
            x = px;
            y = py;
        }
    }
    const spawnUntil = tick + SHADOW_SPAWN_MS / STEP_MS;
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
        chain: 0,
        chainMs: 0,
        finisher: false,
        stepIn: 0,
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
        spawnUntil,
        endTick: spawnUntil + SHADOW_ACTIVE_MS / STEP_MS,
        spawning: true,
        lastInput: tick,
        buffered: null,
        input: {},
    };
}

function phase(s, state, ms) {
    s.state = state;
    s.durationMs = s.timerMs = ms;
}

// Resolve distance at the start of the windup, including for queued
// presses. Once the warning appears its target and branch are immutable.
export function shadowHeavyPattern(s, hero) {
    const smash = SHADOW_ATTACKS.smash;
    const reach = smash.range + smash.radius + hero.radius;
    return M.hypot(hero.x - s.x, hero.y - s.y) > reach ? 'rush' : 'smash';
}
export function clearShadowChain(s) {
    s.chain = 0;
    s.chainMs = 0;
}
export function validShadowChain(s) {
    return (
        Number.isInteger(s.chain) &&
        s.chain >= 0 &&
        s.chain <= 2 &&
        Number.isFinite(s.chainMs) &&
        s.chainMs >= 0 &&
        s.chainMs <= CHAIN_MS &&
        Number.isFinite(s.stepIn) &&
        s.stepIn >= 0 &&
        s.stepIn <= STEP_IN_PX &&
        typeof s.finisher === 'boolean'
    );
}

function windup(s, pattern, offerings, hero) {
    s.pattern = pattern;
    s.variantId = offeredVariant(pattern, offerings);
    const previous = s.chainMs > 0 ? s.chain : 0;
    s.finisher = pattern === 'smash' && previous === 2;
    clearShadowChain(s);
    s.second = 0;
    s.stepIn = 0;
    if (pattern === 'cleave') {
        s.chain = previous === 1 ? 2 : 1;
        // The offered double cut already has its own second strike.
        s.second = Number(s.chain === 2 && !s.variantId);
        const gap = M.hypot(hero.x - s.x, hero.y - s.y);
        if (gap <= SHADOW_ATTACKS.cleave.radius + hero.radius + STEP_IN_PX) {
            s.stepIn = M.min(STEP_IN_PX, M.max(0, gap - (SHADOW_ATTACKS.cleave.radius - STEP_IN_PX)));
        }
    }
    const a = attackSpec(s, SHADOW_ATTACKS);
    s.evaded = s.attackHit = s.parried = false;
    s.originX = s.x;
    s.originY = s.y;
    if (s.stepIn) {
        const foot = { x: s.x + M.cos(s.angle) * s.stepIn, y: s.y + M.sin(s.angle) * s.stepIn, radius: s.radius };
        clampToArena(foot);
        s.originX = foot.x;
        s.originY = foot.y;
        s.stepIn = M.min(s.stepIn, M.hypot(foot.x - s.x, foot.y - s.y));
    }
    const range = a.range ?? a.radius;
    const at = {
        x: s.originX + M.cos(s.angle) * range,
        y: s.originY + M.sin(s.angle) * range,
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

// The hit area stays fixed throughout the warning and strike. During
// recovery the feet unlock before another swing can start.
export function shadowCanMove(s) {
    if (s.spawning || s.reaction || s.dodgeMs || s.parried || !s.hp) {
        return false;
    }
    const lockMs = s.pattern === 'cleave' ? 100 : 200;
    return s.state === 'idle' || (s.state === 'recovery' && s.durationMs - s.timerMs >= lockMs);
}
export function validShadowBuffer(buffer) {
    return (
        buffer === null ||
        (SHADOW_BUTTONS.includes(buffer?.key) &&
            Number.isFinite(buffer.remainingMs) &&
            buffer.remainingMs >= 0 &&
            buffer.remainingMs <= (buffer.key === 'dodge' ? SHADOW_BUFFER_MS : CHAIN_BUFFER_MS))
    );
}
function consumePress(s, dt, hero) {
    const key = SHADOW_BUTTONS.find((k) => s.input[k]);
    s.input.attackPressed = s.input.heavyPressed = s.input.parryPressed = s.input.dodge = false;
    if (s.reaction || s.parried) {
        clearShadowChain(s);
        s.buffered = null;
    } else if (key) {
        // A normal strike pressed at release can link as soon as the
        // first swing recovers. Long offered swings keep their full warning.
        const striking = s.state === 'active' || (s.state === 'windup' && !s.timerMs);
        const following =
            striking &&
            s.pattern === 'cleave' &&
            !s.variantId &&
            key !== 'dodge' &&
            (s.chain === 1 || key === 'heavyPressed');
        const windowMs = following ? CHAIN_BUFFER_MS : SHADOW_BUFFER_MS;
        const unavailable =
            key === 'heavyPressed' && shadowHeavyPattern(s, hero) === 'rush' && s.rushCooldownMs > SHADOW_BUFFER_MS;
        s.buffered = unavailable ? null : { key, remainingMs: windowMs };
    } else if (s.buffered) {
        s.buffered.remainingMs -= dt;
        if (s.buffered.remainingMs < 0) {
            s.buffered = null;
        }
    }
    return s.buffered?.key;
}

export function updateShadow(s, hero, dt, motor, offerings) {
    const { moveX = 0, moveY = 0, heading, aimBoss } = s.input;
    if (s.chainMs > 0) {
        s.chainMs = M.max(0, s.chainMs - dt);
        if (!s.chainMs) {
            clearShadowChain(s);
        }
    }
    s.hurtMs = M.max(0, s.hurtMs - dt);
    s.dodgeCooldownMs = M.max(0, s.dodgeCooldownMs - dt);
    s.rushCooldownMs = M.max(0, s.rushCooldownMs - dt);
    s.shieldMs = M.max(0, s.shieldMs - dt);
    s.shieldCooldownMs = M.max(0, s.shieldCooldownMs - dt);
    s.dodgeMs = M.max(0, s.dodgeMs - dt);
    s.timerMs = M.max(0, s.timerMs - dt);
    if (!s.reaction && s.state === 'recovery' && !s.timerMs) {
        s.parried = false;
        phase(s, 'idle', 0);
    }
    const press = consumePress(s, dt, hero);
    if (s.reaction) {
        return;
    }
    if (s.state === 'windup' && s.stepIn && !(s.second && s.variantId === 1)) {
        const elapsed = s.durationMs - s.timerMs;
        if (elapsed <= STEP_IN_MS) {
            // Ease in and out along the original heading. Rapier resolves walls
            // and collisions. A moving target cannot pull the blade sideways.
            const speed =
                ((M.cos(((elapsed - dt) * M.PI) / STEP_IN_MS) - M.cos((elapsed * M.PI) / STEP_IN_MS)) *
                    s.stepIn *
                    500) /
                dt;
            motor.x = M.cos(s.angle) * speed;
            motor.y = M.sin(s.angle) * speed;
        }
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
    const length = M.hypot(moveX, moveY);
    if (shadowCanMove(s)) {
        const facing = aimBoss
            ? M.atan2(hero.y - s.y, hero.x - s.x)
            : Number.isFinite(heading)
              ? heading - M.PI / 2
              : s.angle;
        if (length) {
            s.angle = M.atan2(moveY, moveX);
        }
        if (press === 'dodge' && !s.dodgeCooldownMs) {
            phase(s, 'idle', 0);
            s.buffered = null;
            clearShadowChain(s);
            s.dodgeMs = 250;
            s.dodgeCooldownMs = SHADOW_DODGE_COOLDOWN_MS;
            if (!length) {
                s.angle = facing;
            }
            s.dodgeX = length ? moveX / length : M.cos(s.angle);
            s.dodgeY = length ? moveY / length : M.sin(s.angle);
        } else if (press && press !== 'dodge') {
            const link =
                s.state === 'recovery' &&
                s.chainMs > 0 &&
                s.durationMs - s.timerMs >= LINK_RECOVERY_MS &&
                (s.chain === 1 || press === 'heavyPressed');
            const pattern = press === 'attackPressed' ? 'cleave' : shadowHeavyPattern(s, hero);
            if ((s.state === 'idle' || link) && (pattern !== 'rush' || !s.rushCooldownMs)) {
                s.buffered = null;
                s.angle = facing;
                windup(s, pattern, offerings, hero);
            }
        }
    }
    if (s.dodgeMs) {
        motor.x = s.dodgeX * 510;
        motor.y = s.dodgeY * 510;
    } else if (length && shadowCanMove(s)) {
        const speed = s.state === 'recovery' ? SHADOW_SPEED * 0.75 : SHADOW_SPEED;
        motor.x = (moveX / length) * speed;
        motor.y = (moveY / length) * speed;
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
            if (s.pattern === 'cleave' && s.chain) {
                if (s.variantId === 1 && s.second) {
                    s.chain = 2;
                }
                s.chainMs = CHAIN_MS;
            }
            phase(s, 'recovery', attackSpec(s, SHADOW_ATTACKS).recoveryMs);
        }
    }
}
