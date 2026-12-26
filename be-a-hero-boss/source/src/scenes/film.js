// 오프닝과 엔딩이 함께 쓰는 촬영 도구: 카메라 움직임, 흔들림, 공기 중의 빛과 연기입니다.
import * as THREE from 'three';
import { smooth } from '../view/space.js';

/** 장면 대본의 자리. 오른쪽, 위, 앞쪽(화면 안쪽)으로 몇 m인지 적습니다. */
export const spot = (right, up, ahead) => new THREE.Vector3(right, up, -ahead);

const FROM = new THREE.Vector3();
const TO = new THREE.Vector3();
const JITTER = new THREE.Vector3();
const SHAKE_FADE = 0.8;
/** 그림자 범위의 가운데를 카메라 앞 이만큼(범위에 대한 비율)에 둡니다. */
const SHADOW_AHEAD = 0.75;

export class Camera {
    shake = 0;
    #look = new THREE.Vector3();

    /** @param {import('../view/stage.js').Stage} stage @param {{ smoothness: number, shakeScale: number }} style */
    constructor(stage, { smoothness, shakeScale }) {
        this.stage = stage;
        this.smoothness = smoothness;
        this.shakeScale = shakeScale;
        this.at = new THREE.Vector3();
        this.target = new THREE.Vector3();
    }

    /** 두 자리 사이를 progress(0~1)만큼 움직인 곳에서 봅니다. */
    move([from, to], [lookFrom, lookTo], progress, lens = 40) {
        const EASED = smooth(progress) * this.smoothness + progress * (1 - this.smoothness);
        this.at.copy(FROM.copy(from).lerp(to, EASED));
        this.target.copy(TO.copy(lookFrom).lerp(lookTo, EASED));
        this.setLens(lens);
    }

    setLens(lens) {
        if (this.stage.lens !== lens) {
            this.stage.setLens(lens);
        }
    }

    /** @param {number} time 흔들림의 위상을 정하는 시각(초) */
    settle(time, dt) {
        const { camera: CAMERA, lights: LIGHTS } = this.stage;
        CAMERA.position.copy(this.at);
        CAMERA.lookAt(this.target);
        this.shake = Math.max(0, this.shake - dt * SHAKE_FADE);
        JITTER.set(Math.sin(time * 71), Math.cos(time * 97), 0).multiplyScalar(this.shake * this.shakeScale);
        CAMERA.position.add(JITTER.applyQuaternion(CAMERA.quaternion));
        CAMERA.updateMatrixWorld();
        this.#look.subVectors(this.target, this.at).setY(0).normalize();
        const AHEAD = LIGHTS.sun.shadow.camera.right * SHADOW_AHEAD;
        LIGHTS.aimShadow(this.#look.multiplyScalar(AHEAD).add(this.at).setY(0));
    }

    /** 카메라 앞쪽에 떠 있는 자리 하나를 고릅니다. */
    somewhereAhead(random, low, high) {
        const { camera: CAMERA } = this.stage;
        return spot(random.range(-7, 7), random.range(low, high), random.range(3, 15))
            .applyQuaternion(CAMERA.quaternion)
            .add(CAMERA.position);
    }
}

/** 초당 rate번 일어나는 일을 이번 dt 동안 몇 번 할지 정합니다. */
export function countOf(random, rate, dt) {
    const WANTED = rate * dt;
    return Math.floor(WANTED) + Number(random.next() < WANTED % 1);
}
