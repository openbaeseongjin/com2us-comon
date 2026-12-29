import { Matrix4, Quaternion, Vector3 } from 'three';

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
export function alignEnemyBlade(actor, root, arm, fore, blade, centreHeight, bladeAlongZ = false) {
    const weight = Math.min(1, actor?.rigWeight ?? 0);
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
