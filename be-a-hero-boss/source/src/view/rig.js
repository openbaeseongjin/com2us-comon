// 관절로 움직이는 캐릭터입니다. 관절마다 붙은 부품을 게임킷 RigidBatch로 재질당 한 번에 그립니다.
import * as THREE from 'three';
import { RigidBatch } from '../../vendor/gamekit/three-kit.js';
import { approach, lerp, turn } from './space.js';

const DEGREES = 180 / Math.PI;
const DOWN = new THREE.Vector3(0, -1, 0);
const POSE_JOINTS = ['body', 'torso', 'head', 'armR', 'armL', 'weapon', 'legR', 'legL', 'cape'];
const JOINT_NAMES = {
    body: 'Body',
    hips: 'Hips',
    torso: 'Torso',
    head: 'Head',
    cape: 'Cape',
    weapon: 'Weapon',
    armR: 'Arm R',
    armL: 'Arm L',
    foreR: 'Forearm R',
    foreL: 'Forearm L',
    legR: 'Leg R',
    legL: 'Leg L',
    shinR: 'Shin R',
    shinL: 'Shin L',
    footR: 'Foot R',
    footL: 'Foot L',
};

function createPose() {
    const POSE = { offset: new THREE.Vector3() };
    for (const NAME of POSE_JOINTS) {
        POSE[NAME] = new THREE.Quaternion();
    }
    return POSE;
}

/** 자세 하나를 각도로 적는 도구. 각도의 뜻은 space.js의 turn과 같습니다. */
export class PoseWriter {
    pose = createPose();
    speed = 8;

    /** 앞(forward)은 캐릭터가 보는 방향입니다. */
    offset(x, up, forward = 0) {
        this.pose.offset.set(x, up, -forward);
        return this;
    }

    set(joint, pitch, yaw = 0, roll = 0) {
        turn(pitch, yaw, roll, this.pose[joint]);
        return this;
    }
}

const ALONG = new THREE.Vector3();
const POINT = new THREE.Vector3();
const BEND = new THREE.Quaternion();
const LIFT = new THREE.Quaternion();

export class CharacterRig {
    /**
     * @param {{ joints: { name: string, parent: number, position: number[] }[] }} source
     * @param {{ geometry: THREE.BufferGeometry, material: THREE.Material, order?: number }[]} parts
     * @param {number} sole 발목에서 발바닥까지의 높이(m)
     */
    constructor(source, parts, sole) {
        this.root = new THREE.Group();
        this.sole = sole;
        this.batch = new RigidBatch(THREE);
        this.nodes = source.joints.map(({ position }) => {
            const NODE = new THREE.Group();
            NODE.position.fromArray(position);
            this.batch.add();
            return NODE;
        });
        source.joints.forEach(({ parent }, i) => (this.nodes[parent] ?? this.root).add(this.nodes[i]));
        this.joints = Object.fromEntries(
            Object.entries(JOINT_NAMES).map(([key, name]) => [
                key,
                this.nodes[source.joints.findIndex((joint) => joint.name === name)],
            ]),
        );
        this.hipHeight = this.joints.hips.position.y;
        for (const { geometry, material, order = 0, shadow = true } of parts) {
            const MESH = this.batch.mesh(geometry, material);
            MESH.renderOrder = order;
            MESH.castShadow = shadow;
            MESH.receiveShadow = shadow;
        }
        for (const BONE of this.batch.bones) {
            BONE.matrixAutoUpdate = false;
        }
        this.current = createPose();
        this.ready = false;
    }

    addTo(scene) {
        scene.add(this.root, this.batch.root);
    }

    reset() {
        this.ready = false;
    }

    apply({ pose, speed }, dt) {
        const { current: CURRENT, joints: J } = this;
        const BLEND = this.ready ? approach(speed, dt) : 1;
        this.ready = true;
        CURRENT.offset.lerp(pose.offset, BLEND);
        for (const NAME of POSE_JOINTS) {
            CURRENT[NAME].slerp(pose[NAME], BLEND);
        }
        J.body.position.copy(CURRENT.offset);
        J.body.quaternion.copy(CURRENT.body);
        J.torso.quaternion.copy(CURRENT.torso);
        J.head.quaternion.copy(CURRENT.head);
        J.cape.quaternion.copy(CURRENT.cape);
        this.#arm(J.armL, J.foreL, CURRENT.armL);
        const BENT = this.#arm(J.armR, J.foreR, CURRENT.armR);
        J.weapon.quaternion.copy(turn(BENT / 2, 0, 0, LIFT)).multiply(CURRENT.weapon);
        // 몸을 낮추면 무릎이 더 굽습니다.
        const CROUCH = (Math.max(0, -CURRENT.offset.y) / this.hipHeight) * 60;
        this.#leg(J.legR, J.shinR, J.footR, CURRENT.legR, CROUCH);
        this.#leg(J.legL, J.shinL, J.footL, CURRENT.legL, CROUCH);
        this.root.updateMatrixWorld(true);
        const UPRIGHT = 2 * Math.acos(Math.min(1, Math.abs(CURRENT.body.w))) * DEGREES < 40;
        if (UPRIGHT) {
            this.#ground();
        }
        this.nodes.forEach((node, i) => {
            const BONE = this.batch.bone(i);
            BONE.matrix.copy(node.matrixWorld);
            BONE.matrixWorldNeedsUpdate = true;
        });
    }

    // 자세는 곧게 뻗은 팔다리로 적습니다. 손과 발은 그 선 위에 두고 사이의 관절만 굽힙니다.
    #arm(upper, fore, pose) {
        ALONG.copy(DOWN).applyQuaternion(pose);
        const RAISED = Math.acos(Math.min(1, Math.max(-1, -ALONG.y))) * DEGREES;
        const ANGLE = lerp(34, 9, Math.min(1, RAISED / 75));
        upper.quaternion.copy(pose).multiply(turn(ANGLE / 2, 0, 0, BEND));
        turn(-ANGLE, 0, 0, fore.quaternion);
        return ANGLE;
    }

    #leg(thigh, shin, foot, pose, crouch) {
        ALONG.copy(DOWN).applyQuaternion(pose);
        const PITCH = Math.atan2(ALONG.z, -ALONG.y) * DEGREES;
        const ANGLE = Math.min(125, Math.max(0, 10 + crouch + (PITCH < 0 ? -PITCH * 0.8 : PITCH * 0.55)));
        thigh.quaternion.copy(pose).multiply(turn(-ANGLE / 2, 0, 0, BEND));
        turn(ANGLE, 0, 0, shin.quaternion);
        turn(Math.min(50, Math.max(-55, -(PITCH + ANGLE / 2) * 0.9)), 0, 0, foot.quaternion);
    }

    // 더 낮은 발, 또는 꿇은 무릎이 땅에 닿게 합니다.
    #ground() {
        const { sole: SOLE, joints: J } = this;
        let low = Infinity;
        for (const FOOT of [J.footR, J.footL]) {
            low = Math.min(low, FOOT.localToWorld(POINT.set(0, -SOLE, -SOLE)).y);
            low = Math.min(low, POINT.setFromMatrixPosition(FOOT.parent.matrixWorld).y - SOLE * 1.6);
        }
        J.body.position.y += Math.max(0, this.current.offset.y) * 0.5 - low;
        this.root.updateMatrixWorld(true);
    }
}
