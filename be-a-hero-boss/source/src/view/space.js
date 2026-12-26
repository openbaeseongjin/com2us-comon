// 전투 좌표(px, y는 아래)를 3D 장면(m, 화면 안쪽이 -z)으로 옮기는 변환과 작은 수학 도구입니다.
import * as THREE from 'three';
import { ARENA } from '../sim/core.js';

const PIXELS_PER_METRE = 40;
const DEGREES = 180 / Math.PI;

export const metres = (pixels) => pixels / PIXELS_PER_METRE;
export const placeInto = (out, x, y, height = 0) => out.set(metres(x - ARENA.x), height, metres(y - ARENA.y));
export const place = (x, y, height = 0) => placeInto(new THREE.Vector3(), x, y, height);
export const toBattle = (point) => ({
    x: point.x * PIXELS_PER_METRE + ARENA.x,
    y: point.z * PIXELS_PER_METRE + ARENA.y,
});

/** 전투 각도를 캐릭터의 방향(도)으로 바꿉니다. 0은 화면 안쪽, 90은 오른쪽입니다. */
export const headingOf = (angle) => Math.atan2(Math.cos(angle), -Math.sin(angle)) * DEGREES;

export const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (t) => t * t * (3 - 2 * t);
/** 초당 rate의 속도로 목표에 다가가는 비율. 프레임 속도가 달라도 같은 움직임이 됩니다. */
export const approach = (rate, dt) => 1 - Math.exp(-rate * dt);
export function deltaAngle(from, to) {
    const DELTA = (((to - from) % 360) + 360) % 360;
    return DELTA > 180 ? DELTA - 360 : DELTA;
}
export const lerpAngle = (from, to, t) => from + deltaAngle(from, to) * t;

const EULER = new THREE.Euler();
/**
 * 자세 표는 Unity 판의 각도(왼손 좌표계, 도)를 그대로 씁니다. 여기서만 three.js 회전으로 바꿉니다.
 * pitch는 앞으로 숙임, yaw는 오른쪽으로 돌기, roll은 옆으로 기울기입니다.
 */
export function turn(pitch, yaw = 0, roll = 0, out = new THREE.Quaternion()) {
    EULER.set(-pitch / DEGREES, -yaw / DEGREES, roll / DEGREES, 'YXZ');
    return out.setFromEuler(EULER);
}

/** Unity가 재질 색을 선형으로 바꾸는 식. 1보다 밝은 값은 2.2 제곱으로 더 밝아집니다. */
export function toLinear(value) {
    if (value <= 0.04045) {
        return value / 12.92;
    }
    return value < 1 ? ((value + 0.055) / 1.055) ** 2.4 : value ** 2.2;
}

/** 효과가 모양마다 늘 같은 값을 쓰도록 하는 고정 난수(0~1). */
export function noise(n) {
    const VALUE = Math.sin(n * 127.1 + 311.7) * 43758.547;
    return VALUE - Math.floor(VALUE);
}

/** 연출용 난수. 고정 장면에서 같은 그림이 나오게 씨앗을 정할 수 있습니다. */
export function createRandom(seed) {
    let state = seed >>> 0;
    const next = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return { next, range: (low, high) => low + (high - low) * next() };
}

/** 모델 파일의 자리 값 12개(축 셋과 원점)를 행렬로 옮깁니다. */
export const matrixOf = ([a, b, c, d, e, f, g, h, i, x, y, z]) =>
    new THREE.Matrix4().set(a, d, g, x, b, e, h, y, c, f, i, z, 0, 0, 0, 1);

export function matrixPose(values) {
    const [position, quaternion, scale] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
    matrixOf(values).decompose(position, quaternion, scale);
    return { position, quaternion };
}
/** 양 끝에서 느려지는 0~1. 범위를 벗어난 값은 0이나 1이 됩니다. */
export const ease = (t) => smooth(clamp01(t));
