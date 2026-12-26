// 마을 사람입니다. 숨을 쉬고, 가까이 온 용사를 바라보고, 부딪히면 한 걸음 비켜섭니다.
import * as THREE from 'three';
import { approach, turn } from './space.js';

const PERSONAL_SPACE = 0.8;
const NOTICE_DISTANCE = 2.6;
const DEGREES = 180 / Math.PI;

const OFFSET = new THREE.Vector3();
const TARGET = new THREE.Vector3();
const LOOK = new THREE.Quaternion();

/** 방향 벡터를 인물이 바라보는 각도(도)로 바꿉니다. */
export const headingToward = ({ x, z }) => Math.atan2(x, -z) * DEGREES;

export class NpcView {
    #home = new THREE.Vector3();
    #facing = new THREE.Quaternion();

    /** @param {THREE.Group} root 발밑이 원점인 몸 @param {THREE.Group} waist 숨 쉴 때 움직이는 윗몸 */
    constructor(root, waist) {
        this.root = root;
        this.waist = waist;
        this.waistScale = waist.scale.clone();
    }

    /** 서 있을 자리를 정합니다. heading은 바라보는 각도(도)입니다. */
    settle(position, heading) {
        this.#home.copy(position);
        turn(0, heading, 0, this.#facing);
        this.root.position.copy(position);
        this.root.quaternion.copy(this.#facing);
    }

    tick(hero, time, dt) {
        const { root: ROOT } = this;
        const DISTANCE = OFFSET.subVectors(this.#home, hero).setY(0).length();
        TARGET.copy(this.#home);
        if (DISTANCE < PERSONAL_SPACE) {
            if (DISTANCE > 0.02) {
                OFFSET.divideScalar(DISTANCE);
            } else {
                OFFSET.set(0, 0, 1);
            }
            TARGET.copy(hero).addScaledVector(OFFSET, PERSONAL_SPACE);
        }
        ROOT.position.lerp(TARGET, approach(12, dt));
        const AWAY = OFFSET.subVectors(hero, ROOT.position).setY(0).length();
        LOOK.copy(this.#facing);
        if (AWAY < NOTICE_DISTANCE && AWAY > 0.05) {
            turn(0, headingToward(OFFSET), 0, LOOK);
        }
        ROOT.quaternion.slerp(LOOK, approach(6, dt));
        this.breathe(time);
    }

    breathe(time) {
        this.waist.scale.copy(this.waistScale).multiplyScalar(1 + Math.sin(time * 1.9 + this.#home.x) * 0.012);
    }
}
