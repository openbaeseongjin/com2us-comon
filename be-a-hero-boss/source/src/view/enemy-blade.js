import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { WARDEN_HALF_HEIGHT } from '../sim/arena.js';

const bend = new Quaternion(),
    xAxis = new Vector3(1, 0, 0);

// 낮은 횡베기에서는 무릎과 허리를 먼저 굽힌다. 정강이와 허벅지의 길이를
// 유지하면서 발목이 발바닥 높이에 오도록 두 각도를 구한다.
function plant(thigh, shin, foot, ankleDistance, weight) {
    const upper = shin.position.length(),
        lower = foot.position.length();
    const angle = (a, b) =>
        Math.acos(MathUtils.clamp((a * a + ankleDistance * ankleDistance - b * b) / (2 * a * ankleDistance), -1, 1));
    const hip = angle(upper, lower);
    const ankle = angle(lower, upper);
    thigh.quaternion.slerp(bend.setFromAxisAngle(xAxis, hip), weight);
    shin.quaternion.slerp(bend.setFromAxisAngle(xAxis, -hip - ankle), weight);
    foot.quaternion.slerp(bend.setFromAxisAngle(xAxis, ankle), weight);
}

export function alignWardenBlade(actor, rig) {
    if (rig.root.scale.y === 1 || actor?.pattern !== 'cleave' || actor.hp <= 0 || actor.reaction || actor.parried) {
        return;
    }
    const { body, armR, foreR, weapon, torso, legR, shinR, footR, legL, shinL, footL } = rig.joints;
    const weight =
        actor.state === 'windup'
            ? MathUtils.smoothstep(actor.durationMs - actor.timerMs, 0, Math.min(actor.durationMs, 230))
            : actor.state === 'active'
              ? 1
              : actor.state === 'recovery'
                ? 1 - MathUtils.smoothstep(actor.durationMs - actor.timerMs, 0, 220)
                : 0;
    if (!weight) {
        return;
    }
    const height = 0.87;
    plant(legR, shinR, footR, height - rig.sole, weight);
    plant(legL, shinL, footL, height - rig.sole, weight);
    // 보간 중에는 회전과 높이가 같은 비율로 바뀌지 않으므로 낮은 발에 맞춘다.
    const left = footL.getWorldPosition(direction).y;
    const right = footR.getWorldPosition(direction).y;
    const low = (Math.min(left, right) - rig.root.position.y) / rig.root.scale.y;
    body.position.y += Math.max(0, rig.sole - low) + weight * Math.min(0, rig.sole - low);
    torso.rotateX(-0.38 * weight);
    // 몸통을 비튼 끝 자세에서 손이 닿지 않는 경우에만 어깨를 손잡이 쪽으로 더 돌린다.
    if (actor.rigWeight > 0) {
        rig.root.getWorldPosition(direction);
        direction.add(pole.set(actor.rigGripX, actor.rigGripY + WARDEN_HALF_HEIGHT, actor.rigGripZ));
        torso.worldToLocal(direction);
        const a = armR.position.length(),
            b = direction.length();
        const span = foreR.position.length() + weapon.position.length();
        if (b > 1e-5 && direction.distanceTo(armR.position) > span) {
            const limit = Math.acos(MathUtils.clamp((a * a + b * b - span * span) / (2 * a * b), -1, 1));
            const delta = armR.position.angleTo(direction) - limit;
            pole.crossVectors(armR.position, direction).normalize();
            if (pole.lengthSq() > 0) {
                torso.rotateOnAxis(pole, delta * weight);
            }
        }
    }
    alignEnemyBlade(actor, rig.root, armR, foreR, weapon, WARDEN_HALF_HEIGHT, false, weight);
}

// The combat position is in metres relative to the centre of a vertical cylinder.
// Solve in the animated chest's coordinates, so the result includes crouch,
// heading and the lean produced by a collision.
const direction = new Vector3(),
    elbow = new Vector3(),
    pole = new Vector3(),
    shaft = new Vector3(),
    edge = new Vector3(),
    normal = new Vector3();
const parentInverse = new Quaternion(),
    upperTarget = new Quaternion(),
    foreTarget = new Quaternion(),
    desired = new Quaternion(),
    basis = new Matrix4();
export function alignEnemyBlade(actor, root, arm, fore, blade, centreHeight, bladeAlongZ = false, blend = 1) {
    const weight = blend * Math.min(1, actor?.rigWeight ?? 0);
    if (!(weight > 0) || actor.pattern !== 'cleave' || actor.hp <= 0) {
        return;
    }
    shaft.set(actor.rigShaftX, actor.rigShaftY, actor.rigShaftZ).normalize();
    edge.set(actor.rigFaceX, actor.rigFaceY, actor.rigFaceZ).projectOnPlane(shaft).normalize();
    if (!(shaft.lengthSq() > 0.99 && edge.lengthSq() > 0.99)) {
        return;
    }
    normal.crossVectors(edge, shaft);
    desired.setFromRotationMatrix(
        bladeAlongZ ? basis.makeBasis(normal, edge, shaft) : basis.makeBasis(edge, shaft, normal),
    );
    const chest = arm.parent;
    root.getWorldPosition(direction);
    direction.x += actor.rigGripX;
    direction.y += actor.rigGripY + centreHeight;
    direction.z += actor.rigGripZ;
    chest.worldToLocal(direction).sub(arm.position);
    const distance = direction.length();
    if (!(distance > 1e-5)) {
        return;
    }
    direction.divideScalar(distance);
    const a = fore.position.length(),
        b = blade.position.length();
    const reach = Math.min(a + b, Math.max(Math.abs(a - b) + 1e-5, distance));
    const along = (a * a - b * b + reach * reach) / (2 * reach);
    // Keep the bend side of the reference elbow for close contacts.
    pole.copy(fore.position).applyQuaternion(arm.quaternion);
    pole.addScaledVector(direction, -pole.dot(direction));
    if (pole.lengthSq() < 1e-6) {
        pole.set(1, 0, 0);
        if (Math.abs(direction.x) > 0.99) {
            pole.set(0, -1, 0);
        }
        pole.addScaledVector(direction, -pole.dot(direction));
    }
    elbow
        .copy(direction)
        .multiplyScalar(along)
        .addScaledVector(pole.normalize(), Math.sqrt(Math.max(0, a * a - along * along)));
    const upperAxis = pole.copy(fore.position).normalize().applyQuaternion(arm.quaternion);
    upperTarget.setFromUnitVectors(upperAxis, normal.copy(elbow).normalize()).multiply(arm.quaternion);
    foreTarget.multiplyQuaternions(arm.quaternion, fore.quaternion);
    pole.copy(blade.position).normalize().applyQuaternion(foreTarget);
    normal.copy(direction).multiplyScalar(reach).sub(elbow).normalize();
    foreTarget.premultiply(parentInverse.setFromUnitVectors(pole, normal));
    // Preserve the solver orientation even if the grip is temporarily out of reach.
    chest.getWorldQuaternion(parentInverse).invert();
    desired.premultiply(parentInverse);
    arm.quaternion.slerp(upperTarget, weight);
    fore.quaternion.slerp(foreTarget.premultiply(parentInverse.copy(upperTarget).invert()), weight);
    parentInverse.multiplyQuaternions(arm.quaternion, fore.quaternion).invert();
    blade.quaternion.slerp(desired.premultiply(parentInverse), weight);
}
