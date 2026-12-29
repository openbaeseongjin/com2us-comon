import { BOSS_ATTACKS } from '../../src/sim/core.js';
import { UNARMED } from '../../src/sim/gear.js';
import { STEP_MS } from '../../src/sim/frame.js';

// Only the last visible battle is read. A held frame during hit-stop is not a new cue.
export function createBossPilot({ missEvery = 0 } = {}) {
    let previousTime = -1;
    let releases = 0;
    let active = false;
    return ({ hero: h, boss: b, timeMs }) => {
        const key = { aimBoss: true, moveX: 0, moveY: 0 };
        if (timeMs === previousTime) {
            return { ...key, heavyHeld: !!h.charging };
        }
        previousTime = timeMs;
        if (b.state === 'active' && !active) {
            releases++;
        }
        active = b.state === 'active';
        const miss = !!missEvery && (releases + Number(!active)) % missEvery === 0;
        if (h.reaction || h.dodgeMs || h.parryRecoveryMs) {
            return key;
        }
        const dx = b.x - h.x,
            dy = b.y - h.y,
            d = Math.hypot(dx, dy);
        const w = h.weapon,
            range = [69, 78, 120, 70, 64, 47][w];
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
        if (h.charging) {
            return { ...key, heavyHeld: !windup && h.chargeMs < 750 };
        }
        if (h.air) {
            if (
                h.air === 5 ||
                (h.air === 1 && h.moveTimeMs >= 300 && (!active || b.pattern !== 'wave' || b.waveRadius > d + 120))
            ) {
                key.heavyPressed = true;
            }
            return key;
        }
        if (!miss && (danger || imminent)) {
            if (b.pattern === 'wave' && d > b.waveRadius + 54) {
                return approach();
            }
            const block =
                BOSS_ATTACKS[b.pattern].parryable &&
                (w === 0 || (w === UNARMED && b.pattern === 'cleave' && h.hp > 55));
            if (block && !h.parryCooldownMs && h.stamina >= 20 && d < 150) {
                key.parryPressed = true;
                return key;
            }
            if (h.stamina >= 30 && !h.dodgeCooldownMs) {
                key.dodge = true;
                if (b.pattern === 'rush') {
                    key.moveX = -dy / (d || 1);
                    key.moveY = dx / (d || 1);
                } else {
                    approach(0);
                }
                return key;
            }
            return approach();
        }
        if (windup && b.timerMs <= 300 && !miss) {
            // Spear and hammer roll through the wave to stay in range for their next ground combo.
            if (w !== 2 && w !== 4 && b.pattern === 'wave' && b.timerMs <= 150 && h.stamina >= 12) {
                key.jump = true;
            }
            return approach();
        }
        if (w === 1 && d > 140 && h.stamina > 70 && !h.parryCooldownMs && !windup) {
            key.parryPressed = true;
        }
        if (w === 2 && ((!h.shortGrip && d < 60) || (h.shortGrip && d > 80))) {
            key.parryPressed = true;
        }
        if (w === 3 && h.rage === 100 && !h.berserkMs) {
            key.parryPressed = true;
        }
        if (w === 4 && h.impactMs > STEP_MS && h.stamina >= 55 && !windup && !b.steady && b.reaction < 2) {
            key.parryPressed = true;
        }
        approach();
        if (key.parryPressed || d > range + 32) {
            return key;
        }
        const a = h.attack;
        if (a && a.timeMs < (a.heavy ? a.weapon.endMs : a.hit ? a.weapon.linkMs : a.weapon.missMs)) {
            return key;
        }
        const reserve = b.state === 'recovery' && b.timerMs > 700 ? 25 : 40;
        const chain = w === 2 && !h.shortGrip ? 2 : 4;
        const smash =
            h.stamina >= reserve + 20 && !windup && (h.bounceMs || h.counterMs || h.follow || h.chain === chain);
        if (smash) {
            key.heavyPressed = true;
            if (w === 1 && h.chain === 4 && b.state === 'recovery' && b.timerMs > 1000) {
                key.heavyHeld = true;
            }
        } else {
            key.attackPressed = true;
        }
        return key;
    };
}
