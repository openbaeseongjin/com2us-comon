import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { STEP_MS } from './frame.js';
import { SCALE } from './world-map.js';

export const LEAP_CHARGE_MS = 3000;
const TAP_MS = 150;

// Only a fresh field press can start charging. A held sample after a hit
// or lost connection must never restart it.
export function prepareLeap(h, value) {
    if (value.jumpCancel) {
        h.leapMs = 0;
        value.jump = false;
        return;
    }
    if (!h.leapMs && !(value.jump && value.jumpHeld)) {
        return;
    }
    value.jump = false;
    if (
        h.air ||
        h.z ||
        h.attack ||
        h.charging ||
        h.reaction ||
        h.dodgeMs ||
        h.landingMs ||
        h.parryRecoveryMs ||
        h.recoveryMs >= 320 ||
        h.stamina < 12
    ) {
        h.leapMs = 0;
        return;
    }
    value.attackPressed = value.heavyPressed = value.parryPressed = value.dodge = false;
    h.dodgeBufferMs = h.parryBufferMs = 0;
    if (value.jumpHeld) {
        h.leapMs = M.min(LEAP_CHARGE_MS, (h.leapMs || 0) + STEP_MS);
        value.moveX = value.moveY = 0;
        return;
    }
    value.jump = true;
    const held = h.leapMs;
    h.leapMs = 0;
    if (held > TAP_MS) {
        const t = (held - TAP_MS) / (LEAP_CHARGE_MS - TAP_MS);
        value.leapPower = t * t * t;
    }
}

// Prescribe the launch arc in metres. Rapier still sweeps every substep
// against the terrain and obstacles, so slopes change the landing time.
const flightSeconds = (power) => 0.88 + 2.12 * M.sqrt(power);
export function launchLeap(h, power, mx, my) {
    h.leapPower = power;
    const speed = ((5.4 + (300 - 5.4) * power) * SCALE) / flightSeconds(power);
    h.vx = mx * speed;
    h.vy = my * speed;
    if (mx || my) {
        h.angle = M.atan2(my, mx);
    }
}

export function steerLeap(h, mx, my, dtMs) {
    // Average vertical speed across the tick for y = 4H * t * (1 - t).
    // The motor supplies gravity here, independently of the equipped weapon's mass.
    const duration = flightSeconds(h.leapPower);
    const height = 2.9 + (150 - 2.9) * h.leapPower;
    const mid = (h.moveTimeMs - dtMs / 2) / (1000 * duration);
    h.vz = (4 * height * (1 - 2 * mid)) / duration;
    // Limit the turn rate; releasing the stick preserves momentum.
    const speed = M.hypot(h.vx, h.vy);
    if (!speed || !(mx || my)) {
        return;
    }
    const limit = (0.28 * dtMs) / 1000;
    const turn = M.atan2(h.vx * my - h.vy * mx, h.vx * mx + h.vy * my);
    h.angle += M.max(-limit, M.min(limit, turn));
    h.vx = M.cos(h.angle) * speed;
    h.vy = M.sin(h.angle) * speed;
}
