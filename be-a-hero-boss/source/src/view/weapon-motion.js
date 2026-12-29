import { Vector3, Quaternion, Matrix4, MathUtils } from 'three';
import { sampleWeapon } from './weapon-network.js';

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
const last = [177, 98, 80, 37, 34],
    spacing = [0, -0.14, 0.295, 0.49, -0.275];
const mass = [1.4, 3.4, 2.6, 4.2, 5.6];
// Rotation in radians about the forward vector for lights 1–4 and smashes 0–7.
const forward = new Vector3(0, 0, -1),
    lateral = new Vector3(1, 0, 0);
const planes = [
    [0, 0, 0, 0, 0, 0, 0.24, 0, 0, 0, 0, 0],
    [0, 0.5, -0.73, 1.12, 1.24, 0, 0.08, -0.72, 0.35, 0, -0.18, 0],
    [0, 0, 0, 0, 0, 0, 0.28, 0, 0, 0, 0, 0],
    [0.38, -0.5, 0.16, 0.99, 1.04, 0.6, 0, -0.73, 0.79, 0.2, 0, 0],
    [0, -0.83, 0.66, 0, 0, -0.84, -1.08, 0.75, 0, 0.83, -1.12, 0],
];
const V = () => new Vector3(),
    Q = () => new Quaternion();
const up = new Vector3(0, 1, 0),
    down = new Vector3(0, -1, 0);
const matrix = new Matrix4(),
    zAxis = V(),
    xAxis = V(),
    world = Q(),
    local = Q();
const base = V(),
    delta = V(),
    pole = V(),
    mid = V(),
    upperQ = Q(),
    foreQ = Q();
function basis(x, y, out) {
    zAxis.crossVectors(x, y).normalize();
    xAxis.crossVectors(y, zAxis).normalize();
    return out.setFromRotationMatrix(matrix.makeBasis(xAxis, y, zAxis));
}
function arm(j, right, target, elbow) {
    const upper = right ? j.armR : j.armL,
        fore = right ? j.foreR : j.foreL;
    base.copy(upper.position).applyQuaternion(j.torso.quaternion);
    delta.subVectors(target, base);
    const d = MathUtils.clamp(delta.length(), 0.022, 0.5998);
    delta.normalize();
    const along = (0.29 ** 2 - 0.31 ** 2 + d * d) / (2 * d);
    pole.subVectors(elbow, base);
    pole.addScaledVector(delta, -pole.dot(delta));
    if (pole.lengthSq() < 0.00001) {
        pole.crossVectors(delta, up);
    }
    mid.copy(base)
        .addScaledVector(delta, along)
        .addScaledVector(pole.normalize(), Math.sqrt(Math.max(0, 0.29 ** 2 - along ** 2)));
    upperQ.setFromUnitVectors(down, pole.subVectors(mid, base).normalize());
    foreQ.setFromUnitVectors(down, delta.multiplyScalar(d).add(base).sub(mid).normalize());
    upper.quaternion.copy(j.torso.quaternion).invert().multiply(upperQ);
    fore.quaternion.copy(upperQ).invert().multiply(foreQ);
}
const hand = V(),
    support = V(),
    shaft = V(),
    face = V(),
    rPole = V(),
    lPole = V(),
    tmp = V(),
    other = V();
const yaw = Q(),
    torso = Q(),
    targetQ = Q(),
    offset = V(),
    leftShoulder = V(),
    rightShoulder = V();
const guard = [
    [0.34, 0.17, -0.31, 0.5, 0.45, -0.7],
    [0.18, 0.37, -0.35, 0.64, 0.75, -0.26],
    [0.18, 0.22, -0.22, -0.36, 0.18, -0.93],
    [0.22, 0.23, -0.27, -0.74, 0.64, -0.24],
    [0.11, 0.46, -0.34, 0.58, 0.8, -0.28],
];
export class WeaponMotion {
    #values = new Float32Array(45);
    #position = V();
    #rotation = Q();
    #weapon = -1;
    #recoil = 0;
    #speed = 0;
    #contact = 0;
    #normal = V();
    #elbows = [V(), V()];
    #support = V();
    apply(rig, h, dt) {
        const w = h.weapon,
            j = rig.joints;
        if (!Number.isInteger(w) || h.reaction || h.dodgeMs > 0 || h.air || h.landingMs > 0) {
            this.#weapon = -1;
            return;
        }
        const reset = w !== this.#weapon;
        if (reset) {
            this.#recoil = this.#speed = this.#contact = 0;
            this.#weapon = w;
        }
        const a = h.attack,
            span = spacing[w],
            reverse = span < 0;
        const stride = Math.sin(h.walk * 1.35) * 0.018;
        hand.fromArray(guard[w]);
        hand.y += stride;
        shaft.fromArray(guard[w], 3).normalize();
        if (h.charging || h.bounceMs) {
            const t = h.bounceMs ? 1 : Math.min(1, h.chargeMs / 750);
            hand.set(0.19, 0.5 + 0.15 * t, -0.3);
            shaft.set(0.36, 0.94, 0.15 + 0.47 * t).normalize();
        } else if (w === 2 && h.shortGrip) {
            shaft.set(-0.81, 0.43, -0.39).normalize();
        } else if (w === 3 && h.berserkMs) {
            shaft.set(0.64, 0.73, -0.27).normalize();
        }
        face.set(0, -1, -0.25).projectOnPlane(shaft).normalize();
        basis(face, shaft, targetQ);
        support.set(-0.36, 0.23, -0.36);
        if (h.parryMs || h.parryFlashMs || h.parryRecoveryMs) {
            support.set(-0.09, 0.52, -0.5);
        }
        rPole.set(0.55, 0.07, 0.09);
        lPole.set(-0.55, 0.07, 0.09);
        if (a) {
            // Each active sub-window gets a complete approach and recoil, including whiffs.
            const hits = Math.max(1, h.strikeHits || 1);
            const interval = (h.strikeEnd - h.strikeStart + 1) / hits;
            const beat = MathUtils.clamp(Math.floor((a.timeMs - h.strikeStart) / interval + 0.5), 0, hits - 1);
            const from = beat === 0 ? 0 : h.strikeStart + interval * (beat - 0.5);
            const until = beat === hits - 1 ? a.durationMs : h.strikeStart + interval * (beat + 0.5);
            const series = cuts[w];
            const variant = Math.max(0, (a.heavy ? h.reach : h.chain) - 1) + beat;
            const [start, hit, end, heading] = series[variant % series.length];
            const time = a.timeMs - from,
                total = until - from;
            const contact = Math.max(1, Math.min(total - 1, h.strikeStart + interval * beat - from));
            const sample =
                time <= contact
                    ? MathUtils.lerp(start, hit, time / contact)
                    : MathUtils.lerp(hit, end, (time - contact) / (total - contact));
            const influence =
                MathUtils.smoothstep(time, 0, Math.min(75, contact)) *
                (1 - MathUtils.smoothstep(time, total - Math.min(120, (total - contact) * 0.42), total));
            const values = sampleWeapon(w, sample / last[w], this.#values);
            yaw.setFromAxisAngle(up, heading);
            const point = (out, k) => out.fromArray(values, k).applyQuaternion(yaw);
            point(shaft, 3).normalize();
            point(face, 6).projectOnPlane(shaft).normalize();
            // Rotate the swing plane around the aim line. Keep blade, shaft
            // and grip together, including the return of a two-sided swing.
            const plane = planes[w][a.heavy ? 4 + h.reach : Math.max(0, h.chain - 1)] || 0;
            const roll = (plane + (beat % 2 && w === 3 ? -0.65 : 0)) * influence;
            local.setFromAxisAngle(forward, roll);
            face.applyQuaternion(local);
            shaft.applyQuaternion(local);
            if (w === 2 && !a.heavy && (h.chain === 2 || h.chain === 3)) {
                local.setFromAxisAngle(lateral, h.chain === 2 ? 0.18 : -0.16);
                shaft.applyQuaternion(local);
                face.applyQuaternion(local);
            }
            basis(face, shaft, world);
            targetQ.slerp(world, influence);
            point(tmp, 0);
            if (reverse) {
                tmp.addScaledVector(shaft, -span);
            }
            tmp.y -= 0.32;
            tmp.applyAxisAngle(forward, roll * 0.55);
            tmp.y += 0.32;
            hand.lerp(tmp, influence);
            rPole.lerp(point(tmp, reverse ? 12 : 9), influence);
            lPole.lerp(point(tmp, reverse ? 9 : 12), influence);
            if (!span) {
                support.lerp(point(tmp, 42), influence);
            }
            if (w === 0 && a.heavy && [0, 1, 3].includes(h.reach)) {
                support.lerp(tmp.set(-0.09, h.reach === 3 ? 0.65 : 0.45, -0.58), influence);
                hand.lerp(other.set(0.43, 0.29, -0.19), influence * 0.86);
            }
            point(tmp, 21)
                .sub(point(other, 24))
                .multiplyScalar(reverse ? -1 : 1);
            basis(tmp, point(other, 27).normalize(), torso);
            // Root translation, feet and knockdowns stay on the 60 Hz physical rig.
            j.torso.quaternion.slerp(torso, influence * 0.9);
            j.head.quaternion.slerp(local.copy(torso).invert(), influence * 0.54);
        }
        // Impulse only on confirmed contact. The grip spring dissipates recoil
        // independently from the baked inertial lag on an unobstructed swing.
        if (h.contactMs > this.#contact) {
            this.#normal.set(w === 2 ? 0 : 1, w === 2 ? 1 : 0, 0).applyQuaternion(targetQ);
            this.#speed -= (h.contactForce * 9) / Math.sqrt(mass[w]);
        }
        this.#contact = h.contactMs;
        const steps = Math.ceil(Math.min(dt, 0.1) * 240);
        for (let i = 0; i < steps; i++) {
            const step = Math.min(dt, 0.1) / steps;
            this.#speed -= (step * (1450 * this.#recoil + 54 * this.#speed)) / mass[w];
            this.#recoil = MathUtils.clamp(this.#recoil + step * this.#speed, -0.15, 0.1);
        }
        hand.addScaledVector(this.#normal, this.#recoil);
        if (w !== 2) {
            tmp.set(0, 0, 1).applyQuaternion(targetQ);
            targetQ.premultiply(local.setFromAxisAngle(tmp, -this.#recoil * 1.6));
        }
        const blend = reset ? 1 : 1 - Math.exp(-(a ? 104 : 26) * dt);
        this.#rotation.slerp(targetQ, blend);
        this.#position.lerp(hand, blend);
        this.#support.lerp(support, blend);
        this.#elbows[0].lerp(rPole, blend);
        this.#elbows[1].lerp(lPole, blend);
        hand.copy(this.#position);
        shaft.copy(up).applyQuaternion(this.#rotation);
        offset.copy(shaft).multiplyScalar(span);
        rightShoulder.copy(j.armR.position).applyQuaternion(j.torso.quaternion);
        leftShoulder.copy(j.armL.position).applyQuaternion(j.torso.quaternion).sub(offset);
        for (let k = 0; k < 12; k++) {
            if (span) {
                hand.copy(tmp.subVectors(hand, leftShoulder).clampLength(0.022, 0.599)).add(leftShoulder);
            }
            hand.copy(tmp.subVectors(hand, rightShoulder).clampLength(0.022, 0.599)).add(rightShoulder);
        }
        if (span) {
            support.copy(hand).add(offset);
        } else {
            support.copy(this.#support);
        }
        arm(j, false, support, this.#elbows[1]);
        arm(j, true, hand, this.#elbows[0]);
        j.weapon.quaternion.copy(foreQ).invert().multiply(this.#rotation);
    }
}
