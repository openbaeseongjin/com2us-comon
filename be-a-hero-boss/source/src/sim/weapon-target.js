import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { sampleWeapon } from './weapon-network.js';
import { UNARMED } from './gear.js';
import { STEP_MS } from './frame.js';

// Input and recovery are time-warped independently around the combat hit window.
// Columns: first sample, contact, last sample, heading in the capture camera.
const cuts = [
    [
        [0, 14, 29, -1.63],
        [29, 44, 56, -2.08],
        [56, 72, 83, -2.01],
        [83, 94, 151, -1.75],
    ],
    [[0, 36, 98, -2.11]],
    [[0, 26, 80, -1.98]],
    [[0, 23, 37, -0.22]],
    [[0, 22, 34, 1.0]],
];
const last = [177, 98, 80, 37, 34];
export const gripSpacing = [0, -0.14, 0.295, 0.49, -0.275, 0];
const planes = [
    [0, 0, 0, 0, 0, 0, 0.24, 0, 0, 0, 0, 0],
    [0, 0.5, -0.73, 1.12, 1.24, 0, 0.08, -0.72, 0.35, 0, -0.18, 0],
    [0, 0, 0, 0, 0, 0, 0.28, 0, 0, 0, 0, 0],
    [0.38, -0.5, 0.16, 0.99, 1.04, 0.6, 0, -0.73, 0.79, 0.2, 0, 0],
    [0, -0.83, 0.66, 0, 0, -0.84, -1.08, 0.75, 0, 0.83, -1.12, 0],
];
const guard = [
    [0.34, 0.17, -0.31, 0.5, 0.45, -0.7],
    [0.18, 0.37, -0.35, 0.64, 0.75, -0.26],
    [0.18, 0.22, -0.22, -0.36, 0.18, -0.93],
    [0.22, 0.23, -0.27, -0.74, 0.64, -0.24],
    [0.11, 0.46, -0.34, 0.58, 0.8, -0.28],
];

const clamp = (x, a, b) => M.max(a, M.min(x, b));
const raw = new Float32Array(45);
const point = (a, i = 0) => [a[i], a[i + 1], a[i + 2]];
const add = (a, b, f = 1) => [a[0] + f * b[0], a[1] + f * b[1], a[2] + f * b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => {
    const n = M.hypot(...a);
    return a.map((x) => x / n);
};
const plane = (v, s) => unit(add(v, s, -dot(v, s)));
const mix = (a, b, t) => a + (b - a) * t;
const blend = (a, b, t) => a.map((x, i) => mix(x, b[i], t));
const ease = (x, a, b) => {
    const t = M.min(1, M.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};
function rotateY([x, y, z], c, s) {
    return [c * x + s * z, y, c * z - s * x];
}
function rotateZ([x, y, z], angle) {
    const c = M.cos(angle),
        s = M.sin(angle);
    return [c * x - s * y, c * y + s * x, z];
}
function rotateX([x, y, z], angle) {
    const c = M.cos(angle),
        s = M.sin(angle);
    return [x, c * y - s * z, s * y + c * z];
}

// Rotate the full frame along the shortest arc so the edge stays perpendicular
// to the shaft even when the rest pose and the cut point opposite ways.
function rotation(x, y) {
    const z = cross(x, y);
    const t = x[0] + y[1] + z[2];
    if (t > 0) {
        const k = 2 * M.sqrt(t + 1);
        return [(y[2] - z[1]) / k, (z[0] - x[2]) / k, (x[1] - y[0]) / k, 0.25 * k];
    }
    if (x[0] > y[1] && x[0] > z[2]) {
        const k = 2 * M.sqrt(1 + x[0] - y[1] - z[2]);
        return [0.25 * k, (y[0] + x[1]) / k, (z[0] + x[2]) / k, (y[2] - z[1]) / k];
    }
    if (y[1] > z[2]) {
        const k = 2 * M.sqrt(1 + y[1] - x[0] - z[2]);
        return [(y[0] + x[1]) / k, 0.25 * k, (z[1] + y[2]) / k, (z[0] - x[2]) / k];
    }
    const k = 2 * M.sqrt(1 + z[2] - x[0] - y[1]);
    return [(z[0] + x[2]) / k, (z[1] + y[2]) / k, 0.25 * k, (x[1] - y[0]) / k];
}
function slerp(a, b, t) {
    const d = dot(a, b) + a[3] * b[3];
    if (d < 0) {
        b = b.map((n) => -n);
    }
    if (M.abs(d) > 0.99999) {
        return unit(blend(a, b, t));
    }
    const theta = M.acos(M.abs(d)),
        den = M.sin(theta);
    const first = M.sin(theta * (1 - t)) / den,
        second = M.sin(theta * t) / den;
    return a.map((v, i) => v * first + b[i] * second);
}
// Lead with the left hand, cross with the right, then hook and alternate.
// A flurry has one physical strike per damage window, including on a miss.
export function strikingRight(h, beat) {
    return h.attack.heavy ? h.reach !== 2 && h.reach !== 5 : (h.chain + beat) % 2 === 0;
}
function fists(h, time) {
    const a = h.attack;
    const guardUp = h.parryMs || h.parryFlashMs;
    const bob = M.sin((h.walk ?? 0) * 1.35) * 0.014;
    let grip = guardUp ? [0.09, 0.6, -0.38] : [0.19, 0.44 + bob, -0.29];
    let support = guardUp ? [-0.09, 0.6, -0.38] : [-0.2, 0.41 - bob, -0.42];
    let turn = -0.26,
        lean = 0.12;
    const rPole = [0.43, 0.02, -0.13];
    const lPole = [-0.43, 0.02, -0.13];
    if (h.air === 2) {
        // Height survives display interpolation and keeps the downswing tied to landing.
        const fall = 1 - ease(h.z, 0.1, 1.45);
        grip = [0.09, mix(0.91, -0.15, fall), mix(-0.14, -0.53, fall)];
        support = [-grip[0], grip[1], grip[2]];
        turn = 0;
        lean = mix(-0.18, 0.85, fall);
    } else if (a) {
        const hits = M.max(1, h.strikeHits);
        // The second punch peaks on the first tick of its own active window.
        const interval = Math.ceil((h.strikeEnd - h.strikeStart + 1) / (hits * STEP_MS)) * STEP_MS;
        const beat = clamp(M.floor((time - h.strikeStart) / interval + 0.5), 0, hits - 1);
        const peak = h.strikeStart + beat * interval;
        const from = beat ? peak - interval * 0.5 : 0;
        const until = beat + 1 === hits ? a.durationMs : peak + interval * 0.5;
        const thrust = ease(time, from, peak) * (1 - ease(time, peak, until));
        const right = strikingRight(h, beat);
        const side = right ? 1 : -1;
        const hook = a.heavy ? h.reach === 5 : h.chain === 3;
        const hand = right ? grip : support;
        const strike = blend(hand, [side * 0.055, 0.205, hook ? -0.58 : -0.68], thrust);
        if (hook) {
            strike[0] -= 0.29 * M.sin(M.PI * ease(time, from, peak));
            strike[0] += 0.24 * thrust * ease(time, peak, until);
            lPole[0] -= 0.18 * thrust;
            lPole[1] += 0.25 * thrust;
        } else if (a.heavy && h.reach === 2) {
            strike[1] -= 0.19 * thrust;
        } else if (a.heavy && h.reach === 4) {
            strike[2] += 0.22 * M.sin(M.PI * ease(time, from, peak));
        } else if (a.heavy) {
            strike[1] -= 0.38 * M.sin(M.PI * ease(time, from, peak));
            strike[1] += 0.35 * M.sin(M.PI * ease(time, peak, until));
        }
        if (right) {
            grip = strike;
        } else {
            support = strike;
        }
        turn = mix(turn, side * 0.68, thrust);
        lean += thrust * 0.24;
    }
    const torsoX = [M.cos(turn), 0, -M.sin(turn)];
    const torsoY = [0, M.cos(lean), -M.sin(lean)];
    const local = { grip, support, rPole, lPole, torsoX, torsoY, influence: 1, face: [1, 0, 0], shaft: [0, 1, 0] };
    const yaw = -(a?.angle ?? h.angle) - M.PI / 2;
    const c = M.cos(yaw),
        s = M.sin(yaw);
    return {
        local,
        grip: rotateY(grip, c, s),
        support: rotateY(support, c, s),
        face: rotateY(local.face, c, s),
        shaft: local.shaft,
    };
}

// Right hand at the weapon origin. Coordinates are metres from the capsule
// centre (+Y up, +X and +Z follow the two ground coordinates).
export function weaponTarget(h, timeMs = h.attack?.timeMs ?? 0) {
    if (h.weapon === UNARMED) {
        return fists(h, timeMs);
    }
    const w = h.weapon ?? 0,
        a = h.attack,
        span = gripSpacing[w],
        reverse = span < 0;
    let grip = point(guard[w]),
        shaft = unit(point(guard[w], 3));
    grip[1] += M.sin((h.walk ?? 0) * 1.35) * 0.018;
    if (h.charging || h.bounceMs) {
        const t = h.bounceMs ? 1 : M.min(1, h.chargeMs / 750);
        grip = [0.19, 0.5 + 0.15 * t, -0.3];
        shaft = unit([0.36, 0.94, 0.15 + 0.47 * t]);
    } else if (w === 2 && h.shortGrip) {
        shaft = unit([-0.81, 0.43, -0.39]);
    } else if (w === 3 && h.berserkMs) {
        shaft = unit([0.64, 0.73, -0.27]);
    }
    let face = plane([0, -1, -0.25], shaft);
    let support = h.parryMs || h.parryFlashMs || h.parryRecoveryMs ? [-0.09, 0.52, -0.5] : [-0.36, 0.23, -0.36];
    let rPole = [0.55, 0.07, 0.09],
        lPole = [-0.55, 0.07, 0.09];
    let influence = 0,
        torsoX,
        torsoY;
    if (a) {
        // Each active sub-window gets a complete approach and recoil, including whiffs.
        const hits = M.max(1, h.strikeHits || 1);
        const interval = (h.strikeEnd - h.strikeStart + 1) / hits;
        const beat = clamp(M.floor((timeMs - h.strikeStart) / interval + 0.5), 0, hits - 1);
        const from = beat === 0 ? 0 : h.strikeStart + interval * (beat - 0.5);
        const until = beat === hits - 1 ? a.durationMs : h.strikeStart + interval * (beat + 0.5);
        const series = cuts[w];
        const variant = M.max(0, (a.heavy ? h.reach : h.chain) - 1) + beat;
        const [start, hit, end, heading] = series[variant % series.length];
        const time = timeMs - from,
            total = until - from;
        const contact = M.max(1, M.min(total - 1, h.strikeStart + interval * beat - from));
        const sample =
            time <= contact ? mix(start, hit, time / contact) : mix(hit, end, (time - contact) / (total - contact));

        influence =
            ease(time, 0, M.min(75, contact)) * (1 - ease(time, total - M.min(120, (total - contact) * 0.42), total));
        const values = sampleWeapon(w, sample / last[w], raw);
        const c = M.cos(heading),
            sn = M.sin(heading);
        const at = (k) => rotateY(point(values, k), c, sn);
        let axis = unit(at(3)),
            edge = plane(at(6), axis);
        const cut = planes[w][a.heavy ? 4 + h.reach : M.max(0, h.chain - 1)] || 0;
        const roll = (cut + (beat % 2 && w === 3 ? -0.65 : 0)) * influence;
        edge = rotateZ(edge, -roll);
        axis = rotateZ(axis, -roll);
        if (w === 2 && !a.heavy && (h.chain === 2 || h.chain === 3)) {
            const pitch = h.chain === 2 ? 0.18 : -0.16;
            axis = rotateX(axis, pitch);
            edge = rotateX(edge, pitch);
        }
        const [x, y, z, q] = slerp(rotation(face, shaft), rotation(edge, axis), influence);
        face = [1 - 2 * (y * y + z * z), 2 * (x * y + z * q), 2 * (x * z - y * q)];
        shaft = [2 * (x * y - z * q), 1 - 2 * (x * x + z * z), 2 * (y * z + x * q)];
        let hand = reverse ? add(at(0), axis, -span) : at(0);
        hand[1] -= 0.32;
        hand = rotateZ(hand, -roll * 0.55);
        hand[1] += 0.32;
        grip = blend(grip, hand, influence);
        rPole = blend(rPole, at(reverse ? 12 : 9), influence);
        lPole = blend(lPole, at(reverse ? 9 : 12), influence);
        if (!span) {
            support = blend(support, at(42), influence);
        }
        if (w === 0 && a.heavy && [0, 1, 3].includes(h.reach)) {
            support = blend(support, [-0.09, h.reach === 3 ? 0.65 : 0.45, -0.58], influence);
            grip = blend(grip, [0.43, 0.29, -0.19], influence * 0.86);
        }
        torsoX = reverse ? add(at(24), at(21), -1) : add(at(21), at(24), -1);
        torsoY = unit(at(27));
    }
    const yaw = -(a?.angle ?? h.angle ?? -M.PI / 2) - M.PI / 2;
    const c = M.cos(yaw),
        sn = M.sin(yaw);
    return {
        grip: rotateY(grip, c, sn),
        shaft: rotateY(shaft, c, sn),
        face: rotateY(face, c, sn),
        local: { grip, face, shaft, support, rPole, lPole, torsoX, torsoY, influence },
    };
}
