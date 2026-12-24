// 예고, 검의 궤적, 갈라진 땅을 그리는 색칠 면입니다. 매 프레임 새로 채워 한 번에 그립니다.
import * as THREE from 'three';
import { lerp, toLinear } from './space.js';

const MAX_VERTICES = 16384;
const UP = new THREE.Vector3(0, 1, 0);
const BOOST = toLinear(1.7);

/** 화면에 보이는 색(0~1)을 그리기용 선형 색으로 바꿉니다. */
export const paintColor = (r, g, b, a = 1) => ({ r: toLinear(r), g: toLinear(g), b: toLinear(b), a });
export const withAlpha = (color, a) => ({ ...color, a });
const faded = (color, amount) => ({ ...color, a: color.a * amount });

export const directionOf = (angle) => new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));

export class Paint {
    constructor() {
        this.positions = new Float32Array(MAX_VERTICES * 3);
        this.colors = new Float32Array(MAX_VERTICES * 4);
        this.count = 0;
        this.dropped = 0;
        const INDEX = new Uint16Array((MAX_VERTICES / 4) * 6);
        for (let i = 0, v = 0; i < INDEX.length; i += 6, v += 4) {
            INDEX.set([v, v + 1, v + 2, v, v + 2, v + 3], i);
        }
        const GEOMETRY = new THREE.BufferGeometry();
        GEOMETRY.setIndex(new THREE.BufferAttribute(INDEX, 1));
        GEOMETRY.setAttribute(
            'position',
            new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage),
        );
        GEOMETRY.setAttribute('color', new THREE.BufferAttribute(this.colors, 4).setUsage(THREE.DynamicDrawUsage));
        const MATERIAL = new THREE.MeshBasicMaterial({
            color: new THREE.Color(BOOST, BOOST, BOOST),
            vertexColors: true,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            forceSinglePass: true,
            fog: false,
        });
        this.mesh = new THREE.Mesh(GEOMETRY, MATERIAL);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 20;
    }

    begin() {
        this.count = 0;
    }

    end() {
        const { geometry: GEOMETRY } = this.mesh;
        for (const NAME of ['position', 'color']) {
            const ATTRIBUTE = GEOMETRY.getAttribute(NAME);
            ATTRIBUTE.clearUpdateRanges();
            ATTRIBUTE.addUpdateRange(0, this.count * ATTRIBUTE.itemSize);
            ATTRIBUTE.needsUpdate = true;
        }
        GEOMETRY.setDrawRange(0, (this.count / 4) * 6);
    }

    #vertex(point, color) {
        const I = this.count++;
        point.toArray(this.positions, I * 3);
        this.colors.set([color.r, color.g, color.b, color.a], I * 4);
    }

    quad(a, b, c, d, colorA, colorB, colorC, colorD) {
        if (this.count + 4 > MAX_VERTICES) {
            this.dropped++;
            return;
        }
        this.#vertex(a, colorA);
        this.#vertex(b, colorB);
        this.#vertex(c, colorC);
        this.#vertex(d, colorD);
    }

    /** 각도는 전투 규칙과 같습니다. startAlpha로 칼날 뒤쪽의 궤적을 흐리게 합니다. */
    arc(center, inner, outer, from, to, innerColor, outerColor = innerColor, startAlpha = 1) {
        const STEPS = Math.min(96, Math.max(2, Math.ceil(Math.abs(to - from) * Math.max(6, outer * 5))));
        const at = (t, radius) =>
            directionOf(from + (to - from) * t)
                .multiplyScalar(radius)
                .add(center);
        for (let i = 0; i < STEPS; i++) {
            const [T0, T1] = [i / STEPS, (i + 1) / STEPS];
            const [A0, A1] = [lerp(startAlpha, 1, T0), lerp(startAlpha, 1, T1)];
            this.quad(
                at(T0, inner),
                at(T0, outer),
                at(T1, outer),
                at(T1, inner),
                faded(innerColor, A0),
                faded(outerColor, A0),
                faded(outerColor, A1),
                faded(innerColor, A1),
            );
        }
    }

    circle(center, inner, outer, color) {
        this.arc(center, Math.max(0, inner), outer, 0, Math.PI * 2, color);
    }

    line(a, b, width, start, end = start) {
        const SIDE = new THREE.Vector3().subVectors(b, a).normalize();
        SIDE.crossVectors(UP, SIDE).multiplyScalar(width / 2);
        this.quad(
            a.clone().sub(SIDE),
            a.clone().add(SIDE),
            b.clone().add(SIDE),
            b.clone().sub(SIDE),
            start,
            start,
            end,
            end,
        );
    }

    /** 양 끝이 둥근 띠. 돌진과 십자 베기의 실제 판정 모양입니다. */
    capsule(a, b, radius, fill, outline) {
        const LINE = 0.07;
        const HALF = Math.PI / 2;
        const FORWARD = new THREE.Vector3().subVectors(b, a).normalize();
        const ANGLE = Math.atan2(FORWARD.z, FORWARD.x);
        const LIFT = new THREE.Vector3(0, 0.01, 0);
        const EDGE = new THREE.Vector3().crossVectors(UP, FORWARD).multiplyScalar(radius - LINE / 2);
        const raised = (point, side) => point.clone().addScaledVector(EDGE, side).add(LIFT);
        this.line(a, b, radius * 2, fill);
        this.arc(b, 0, radius, ANGLE - HALF, ANGLE + HALF, fill);
        this.arc(a, 0, radius, ANGLE + HALF, ANGLE + HALF * 3, fill);
        this.line(raised(a, 1), raised(b, 1), LINE, outline);
        this.line(raised(a, -1), raised(b, -1), LINE, outline);
        this.arc(raised(b, 0), radius - LINE, radius, ANGLE - HALF, ANGLE + HALF, outline);
        this.arc(raised(a, 0), radius - LINE, radius, ANGLE + HALF, ANGLE + HALF * 3, outline);
    }
}
