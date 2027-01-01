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
        value.leapPower = leapPower(held);
    }
}

// Prescribe the launch arc in metres. Rapier still sweeps every substep
// against the terrain and obstacles, so slopes change the landing time.
export function leapPower(held) {
    const t = (held - TAP_MS) / (LEAP_CHARGE_MS - TAP_MS);
    return t * t * t;
}
export const flightSeconds = (power) => 0.88 + 2.12 * M.sqrt(power);
export const leapRange = (power) => 5.4 + (300 - 5.4) * power;
export const leapHeight = (power) => 2.9 + (150 - 2.9) * power;
export function launchLeap(h, power, mx, my) {
    h.leapPower = power;
    const speed = (leapRange(power) * SCALE) / flightSeconds(power);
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
    const height = leapHeight(h.leapPower);
    const mid = (h.moveTimeMs - dtMs / 2) / (1000 * duration);
    h.vz = (4 * height * (1 - 2 * mid)) / duration;
    // Limit the turn rate; releasing the stick preserves momentum.
    let speed = M.hypot(h.vx, h.vy);
    if (!(mx || my)) {
        return;
    }
    // A vertical takeoff has no heading. The first directional input
    // establishes a small drift, never the full forward launch speed.
    const driftLimit = M.min(12, leapRange(h.leapPower) / duration) * SCALE;
    if (!speed) {
        h.angle = M.atan2(my, mx);
    } else {
        const limit = (0.65 * dtMs) / 1000;
        const turn = M.atan2(h.vx * my - h.vy * mx, h.vx * mx + h.vy * my);
        h.angle += M.max(-limit, M.min(limit, turn));
    }
    if (speed < driftLimit) {
        speed = M.min(driftLimit, speed + (30 * SCALE * dtMs) / 1000);
    }
    h.vx = M.cos(h.angle) * speed;
    h.vy = M.sin(h.angle) * speed;
}
