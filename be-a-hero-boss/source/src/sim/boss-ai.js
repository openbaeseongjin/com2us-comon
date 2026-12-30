import { BOSS_ATTACKS } from './core.js';
import { UNARMED } from './gear.js';
import { STEP_MS } from './frame.js';
import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { SHADOW_ATTACKS, attackSpec } from './shadow-combat.js';

// Read the announced direction, not future contacts. Leave stamina for the
// guardian if its attack is about to land.
function avoidShadow(hero, shadows) {
    if (!shadows?.length || hero.invulnerableMs) {
        return null;
    }
    for (const s of shadows) {
        if (s.spawning || !s.hp || s.reaction || s.state !== 'windup' || s.timerMs > 150) {
            continue;
        }
        const dx = hero.x - s.x,
            dy = hero.y - s.y;
        const x = M.cos(s.angle),
            y = M.sin(s.angle);
        const forward = dx * x + dy * y,
            side = x * dy - y * dx;
        const attack = attackSpec(s, SHADOW_ATTACKS);
        if (s.pattern === 'wave' || s.variantId === 2) {
            const gap = s.pattern === 'wave' ? M.hypot(hero.x - s.originX, hero.y - s.originY) : M.hypot(dx, dy);
            const reach =
                s.pattern === 'wave' ? (attack.speed * attack.activeMs) / 1000 + attack.radius : attack.radius;
            if (gap > reach + hero.radius) {
                continue;
            }
            if (hero.stamina >= 12 && !hero.attack?.heavy && !hero.landingMs) {
                return { aimBoss: true, moveX: 0, moveY: 0, jump: true };
            }
        }
        if (s.timerMs > STEP_MS || hero.dodgeCooldownMs || hero.stamina < 45) {
            continue;
        }
        if (s.pattern === 'smash') {
            if (M.hypot(hero.x - s.targetX, hero.y - s.targetY) > attack.radius + hero.radius) {
                continue;
            }
        } else if (s.pattern === 'rush') {
            if (forward < 0 || forward > attack.range || Math.abs(side) > attack.radius + hero.radius) {
                continue;
            }
        } else if (
            s.pattern !== 'wave' &&
            ((s.variantId !== 2 && forward < 0) || M.hypot(dx, dy) > attack.radius + hero.radius)
        ) {
            continue;
        }
        const direction = side < 0 ? -1 : 1;
        return { aimBoss: true, moveX: -y * direction, moveY: x * direction, dodge: true };
    }
    return null;
}

// A transferred seat can decide on the very first tick. Use the current telegraph
// rather than private counters, wall time or a second random stream.
export function bossDecision(seat, { battle, hitStopMs }) {
    if (hitStopMs >= STEP_MS) {
        return { aimBoss: true, moveX: 0, moveY: 0, heavyHeld: !!battle.hero.charging };
    }
    const { turn, combo } = battle.boss;
    // The first rival commits to attacks more often. The last is conservative.
    // A failed read of one attack never disables defence for the entire chain.
    const commit =
        !battle.boss.second &&
        combo === 0 &&
        turn > 0 &&
        (seat === 1 ? turn % 4 === 0 : seat === 3 ? false : turn % 7 === 0);
    return bossInput(battle, !commit);
}

export function bossInput({ hero: h, boss: b, shadows }, defend, hypot = M.hypot) {
    const key = { aimBoss: true, moveX: 0, moveY: 0 };
    const active = b.state === 'active';
    if (h.reaction || h.dodgeMs || h.parryRecoveryMs) {
        return key;
    }
    const dx = b.x - h.x,
        dy = b.y - h.y,
        d = hypot(dx, dy);
    const w = h.weapon,
        range = b.radius + [36, 45, 87, 37, 31, 14][w];
    const approach = (distance = range) => {
        if (d > distance) {
            key.moveX = dx / d;
            key.moveY = dy / d;
        }
        return key;
    };
    const windup = b.state === 'windup';
    const imminent = windup && b.timerMs <= STEP_MS;
    const danger = active && !b.attackHit && !b.evaded;
    const waveDistance = b.variantId === 3 && b.second ? hypot(h.x - b.originX, h.y - b.originY) : d;
    if (h.charging) {
        return { ...key, heavyHeld: !windup && h.chargeMs < 750 };
    }
    if (h.air) {
        // Keep clear for the full rotating sweep and the expanding ring.
        if (
            (active && (b.variantId === 2 || (b.pattern === 'wave' && b.second))) ||
            shadows?.some((s) => s.state === 'active' && (s.variantId === 2 || s.pattern === 'wave'))
        ) {
            return key;
        }
        if (
            h.air === 5 ||
            (h.air === 1 &&
                h.moveTimeMs >= 300 &&
                (!active || b.pattern !== 'wave' || b.waveRadius > waveDistance + 120))
        ) {
            key.heavyPressed = true;
        }
        return key;
    }
    if (defend && (danger || imminent)) {
        if (b.pattern === 'wave' && waveDistance > b.waveRadius + 54) {
            return approach();
        }
        const block =
            BOSS_ATTACKS[b.pattern].parryable && (w === 0 || (w === UNARMED && b.pattern === 'cleave' && h.hp > 55));
        if (block && !h.parryCooldownMs && h.stamina >= 20 && d < b.radius + 117) {
            key.parryPressed = true;
            return key;
        }
        if (h.stamina >= 30 && !h.dodgeCooldownMs) {
            key.dodge = true;
            if (b.pattern === 'rush') {
                key.moveX = -dy / (d || 1);
                key.moveY = dx / (d || 1);
                if (b.variantId === 4) {
                    key.moveX = M.sin(b.angle);
                    key.moveY = -M.cos(b.angle);
                }
            } else {
                approach(0);
            }
            return key;
        }
        return approach();
    }
    if (windup && b.timerMs <= 300 && defend) {
        // Spear and hammer roll through the wave to stay in range for their next ground combo.
        if (
            (b.variantId === 2 || (((w !== 2 && w !== 4) || b.second) && b.pattern === 'wave')) &&
            b.timerMs <= 150 &&
            h.stamina >= 12
        ) {
            key.jump = true;
        }
        return approach();
    }
    if (!windup || b.timerMs > 550) {
        const evade = avoidShadow(h, shadows);
        if (evade) {
            return evade;
        }
    }
    if (w === 1 && d > b.radius + 107 && h.stamina > 70 && !h.parryCooldownMs && !windup) {
        key.parryPressed = true;
    }
    if (w === 2 && ((!h.shortGrip && d < b.radius + 27) || (h.shortGrip && d > b.radius + 47))) {
        key.parryPressed = true;
    }
    if (w === 3 && h.rage === 100 && !h.berserkMs) {
        key.parryPressed = true;
    }
    if (w === 4 && h.impactMs > STEP_MS && h.stamina >= 55 && !windup && !b.steady && b.reaction < 2) {
        key.parryPressed = true;
    }
    approach();
    if (b.shieldMs > 0 && d > 0 && d <= range + 32 && -dx * M.cos(b.angle) - dy * M.sin(b.angle) > d * 0.5) {
        // Move tangentially past the shield rather than spend stamina on the blocked front.
        const side = dx * M.sin(b.angle) - dy * M.cos(b.angle) > 0 ? -1 : 1;
        key.moveX = (-dy * side) / d;
        key.moveY = (dx * side) / d;
        if (d < range && !h.attack && !key.parryPressed) {
            key.attackPressed = true;
        }
        return key;
    }
    if (key.parryPressed || d > range + 32) {
        return key;
    }
    const a = h.attack;
    if (a && a.timeMs < (a.heavy ? a.weapon.endMs : a.hit ? a.weapon.linkMs : a.weapon.missMs)) {
        return key;
    }
    const reserve = b.state === 'recovery' && b.timerMs > 700 ? 25 : 40;
    const chain = w === 2 && !h.shortGrip ? 2 : 4;
    const smash = h.stamina >= reserve + 20 && !windup && (h.bounceMs || h.counterMs || h.follow || h.chain === chain);
    if (smash) {
        key.heavyPressed = true;
        if (w === 1 && h.chain === 4 && b.state === 'recovery' && b.timerMs > 1000) {
            key.heavyHeld = true;
        }
    } else {
        key.attackPressed = true;
    }
    return key;
}
