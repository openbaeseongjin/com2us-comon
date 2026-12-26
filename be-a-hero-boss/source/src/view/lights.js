// 해와 달, 주변광, 등불입니다. 등불은 개수가 정해진 자리에 장면마다 옮겨 달아, 장면이 바뀌어도 셰이더를 다시 만들지 않습니다.
import * as THREE from 'three';
import { replaceShaderChunk } from '../../vendor/gamekit/three-kit.js';
import { turn } from './space.js';

/** 마을 등불 13개와 불길 4개가 함께 켜지는 장면이 가장 많습니다. */
const LAMP_SLOTS = 17;
const SHADOW_SIZE = 2048;
/** three.js 조명은 Unity보다 π배 큰 단위를 씁니다. */
export const LIGHT_SCALE = Math.PI;

export const srgb = (rgb) => new THREE.Color().setRGB(...rgb, THREE.SRGBColorSpace);

// 화소마다 닿지 않는 등불은 거리만 재고 넘어갑니다. 켜진 등불이 앞쪽 자리에 모여 있어, 빈 자리를 만나면 멈춥니다.
const POINT_LOOP = /for \( int i = 0; i < NUM_POINT_LIGHTS; i \+\+ \) \{\s*pointLight = pointLights\[ i \];/;
function skipFarLamps() {
    const CHUNK = THREE.ShaderChunk.lights_fragment_begin;
    const FROM = CHUNK.search(POINT_LOOP);
    const START = CHUNK.lastIndexOf('#pragma unroll_loop_start', FROM);
    const END = CHUNK.indexOf('#pragma unroll_loop_end', FROM);
    if (FROM < 0 || START < 0 || END < 0) {
        throw new Error('three.js의 등불 계산 자리를 찾지 못했습니다');
    }
    const LOOP = /* glsl */ `
    for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
        float reach = pointLights[i].distance;
        if (reach <= 0.0) break;
        vec3 toLamp = pointLights[i].position - geometryPosition;
        if (dot(toLamp, toLamp) >= reach * reach) continue;
        pointLight = pointLights[i];
        getPointLightInfo(pointLight, geometryPosition, directLight);
        RE_Direct(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
    }
`;
    const OLD = CHUNK.slice(START, END + '#pragma unroll_loop_end'.length);
    THREE.ShaderChunk.lights_fragment_begin = replaceShaderChunk(CHUNK, OLD, LOOP);
}
skipFarLamps();

export class Lights {
    #center = new THREE.Vector3();

    /** @param {THREE.Scene} scene @param {object} source assets/models.json의 lights */
    constructor(scene, { flash, ember, crown }) {
        const lamp = (range = 0) => new THREE.PointLight(0xffffff, 0, range, 2);
        this.flash = lamp(flash.range);
        this.flash.position.fromArray(flash.position);
        this.ember = lamp(ember.range);
        this.ember.color.copy(srgb(ember.color));
        this.lamps = Array.from({ length: LAMP_SLOTS }, () => lamp());
        this.sun = new THREE.DirectionalLight();
        this.rim = new THREE.DirectionalLight();
        this.crown = new THREE.SpotLight(srgb(crown.color), 0, crown.range, (crown.angle * Math.PI) / 360);
        this.crown.penumbra = 1 - crown.innerAngle / crown.angle;
        this.crown.position.fromArray(crown.position);
        this.crown.target.position.fromArray(crown.forward).add(this.crown.position);
        this.ambient = new THREE.LightProbe();
        scene.add(this.flash, this.ember, ...this.lamps, this.sun, this.sun.target, this.rim, this.rim.target);
        scene.add(this.crown, this.crown.target, this.ambient);
        const { shadow: SHADOW } = this.sun;
        this.sun.castShadow = true;
        SHADOW.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
        SHADOW.bias = -0.0006;
        SHADOW.normalBias = 0.03;
        SHADOW.radius = 2;
        this.distance = 30;
    }

    /** @param {import('./looks.js').Look} look */
    dress({ sun, rim, sky, equator, ground, shadow }) {
        for (const [LIGHT, { color, power, angles }] of [
            [this.sun, sun],
            [this.rim, rim],
        ]) {
            LIGHT.color.copy(srgb(color));
            LIGHT.intensity = power * LIGHT_SCALE;
            LIGHT.position
                .set(0, 0, 1)
                .applyQuaternion(turn(...angles))
                .multiplyScalar(30);
            LIGHT.target.position.set(0, 0, 0);
        }
        this.#fillAmbient(...[sky, equator, ground].map(srgb));
        const { shadow: SHADOW } = this.sun;
        const { reach: REACH, strength: STRENGTH } = shadow;
        // 해가 낮은 장면에서도 범위 안의 물체가 빛 뒤로 빠지지 않게 거리를 넉넉히 둡니다.
        this.distance = Math.max(30, REACH * 2);
        SHADOW.intensity = STRENGTH;
        Object.assign(SHADOW.camera, { left: -REACH, right: REACH, top: REACH, bottom: -REACH });
        SHADOW.camera.near = 5;
        SHADOW.camera.far = this.distance * 2;
        SHADOW.camera.updateProjectionMatrix();
        this.sunTurn = turn(...sun.angles);
        this.texel = (REACH * 2) / SHADOW_SIZE;
        this.aimShadow(this.#center.set(0, 0, 0));
    }

    /** 그림자를 그릴 범위의 가운데를 옮깁니다. 가장자리가 떨리지 않게 그림자 화소 단위로만 움직입니다. */
    aimShadow(center) {
        const AT = this.#center.copy(center).applyQuaternion(this.sunTurn.clone().invert());
        AT.x = Math.round(AT.x / this.texel) * this.texel;
        AT.y = Math.round(AT.y / this.texel) * this.texel;
        AT.applyQuaternion(this.sunTurn);
        this.sun.target.position.copy(AT);
        this.sun.position.set(0, 0, this.distance).applyQuaternion(this.sunTurn).add(AT);
    }

    /** @param {{ color: number[], intensity: number, range: number, position: number[] }[]} lamps 이 장면에서 켤 등불 */
    hang(lamps) {
        if (lamps.length > LAMP_SLOTS) {
            throw new Error(`등불이 자리보다 많습니다: ${lamps.length}`);
        }
        this.lamps.forEach((light, i) => {
            const LAMP = lamps[i];
            light.distance = LAMP?.range ?? 0;
            light.intensity = (LAMP?.intensity ?? 0) * LIGHT_SCALE;
            if (LAMP) {
                light.color.copy(srgb(LAMP.color));
                light.position.fromArray(LAMP.position);
            }
        });
        this.flash.intensity = this.ember.intensity = this.crown.intensity = 0;
    }

    /** 위·옆·아래 세 색의 주변광을 구면 조화 함수로 옮깁니다. */
    #fillAmbient(sky, equator, ground) {
        const C = this.ambient.sh.coefficients;
        for (const [CHANNEL, AXIS] of [
            ['r', 'x'],
            ['g', 'y'],
            ['b', 'z'],
        ]) {
            // 높이 y에 대한 2차식 a + b·y + c·y² 이 세 색을 모두 지나게 합니다.
            const A = equator[CHANNEL];
            const B = (sky[CHANNEL] - ground[CHANNEL]) / 2;
            const D = (sky[CHANNEL] + ground[CHANNEL]) / 2 - A;
            C[1][AXIS] = (B * Math.PI) / 1.023328;
            C[6][AXIS] = (-D / 2 / 0.743125) * Math.PI;
            C[8][AXIS] = (-D / 2 / 0.429043) * Math.PI;
            C[0][AXIS] = ((A + D / 2) * Math.PI + C[6][AXIS] * 0.247708) / 0.886227;
        }
    }
}
