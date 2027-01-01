import { Vector3, Quaternion, Matrix4, MathUtils } from 'three';
import { weaponTarget, gripSpacing } from '../sim/weapon-target.js';
import { UNARMED } from '../sim/gear.js';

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

const inverseRoot = Q(),
    torso = Q(),
    targetQ = Q(),
    offset = V(),
    leftShoulder = V(),
    rightShoulder = V();

// Smooth 20 Hz grip samples without feeding corrections back into physics. A wider
// head has a longer settling time; the actual inertia is solved in the worker.
const responseRate = [54, 43, 50, 39, 37, 92];
export class WeaponMotion {
    #position = V();
    #rotation = Q();
    #weapon = -1;
    #slopeLean = 0;
    #elbows = [V(), V()];
    #support = V();
    apply(rig, h, dt, applyLean) {
        const w = h.weapon,
            j = rig.joints;
        const weight = MathUtils.clamp(h.rigWeight ?? 0, 0, 1);
        const airStrike = weight > 0 && [2, 3, 4, 6].includes(h.air);
        if (!Number.isInteger(w) || h.reaction || h.dodgeMs > 0 || (h.air && !airStrike) || h.landingMs > 0) {
            this.#weapon = -1;
            this.#slopeLean = 0;
            applyLean?.();
            return;
        }
        const reset = w !== this.#weapon;
        this.#weapon = w;
        const span = gripSpacing[w];
        const { local: pose } = weaponTarget(h);
        hand.fromArray(pose.grip);
        support.fromArray(pose.support);
        rPole.fromArray(pose.rPole);
        lPole.fromArray(pose.lPole);
        basis(face.fromArray(pose.face), shaft.fromArray(pose.shaft), targetQ);
        if (pose.influence && !h.leapMs) {
            basis(tmp.fromArray(pose.torsoX), other.fromArray(pose.torsoY), torso);
            j.torso.quaternion.slerp(torso, pose.influence * 0.9);
            j.head.quaternion.slerp(local.copy(torso).invert(), pose.influence * 0.54);
        }
        const dip = w === UNARMED && h.attack ? (h.guardDrop ?? 0) : 0;
        this.#slopeLean += (dip - this.#slopeLean) * (1 - Math.exp(-dt * 43));
        if (this.#slopeLean > 0.001) {
            j.torso.rotateX(-this.#slopeLean * 1.42);
            j.head.rotateX(this.#slopeLean * 0.53);
        }
        applyLean?.();
        // The body can turn independently from the target aim direction. Undo its
        // displayed heading and actual pelvis displacement before solving in torso space.
        if (weight > 0) {
            inverseRoot.copy(rig.root.quaternion).invert();
            shaft.set(h.rigShaftX, h.rigShaftY, h.rigShaftZ).applyQuaternion(inverseRoot);
            face.set(h.rigFaceX, h.rigFaceY, h.rigFaceZ).applyQuaternion(inverseRoot);
            if (shaft.lengthSq() > 1e-8 && tmp.crossVectors(face, shaft).lengthSq() > 1e-8) {
                basis(face, shaft.normalize(), world);
                targetQ.slerp(world, weight);
                tmp.set(h.rigGripX, h.rigGripY, h.rigGripZ)
                    .applyQuaternion(inverseRoot)
                    .sub(j.body.position)
                    .sub(j.torso.position);
                tmp.y += 0.85;
                hand.lerp(tmp, weight);
                if ((w === 0 || w === UNARMED) && h.rigGuardX !== undefined) {
                    tmp.set(h.rigGuardX, h.rigGuardY, h.rigGuardZ)
                        .applyQuaternion(inverseRoot)
                        .sub(j.body.position)
                        .sub(j.torso.position);
                    tmp.y += 0.85;
                    support.lerp(tmp, weight);
                }
            }
        }
        const a = h.attack;
        const response = MathUtils.lerp(a ? 104 : 26, responseRate[w], weight);
        const blend = reset ? 1 : 1 - Math.exp(-response * dt);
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
