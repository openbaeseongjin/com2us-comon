// 후처리: 번짐, 비네트, 노출, 톤매핑, 대비, 채도. Unity(URP) 판의 셰이더 식과 순서를 따릅니다.
import * as THREE from 'three';

const LOOK = {
    bloomThreshold: 1.05 ** 2.2,
    bloomIntensity: 0.75,
    bloomScatter: 0.05 + 0.9 * 0.62,
    exposure: 2 ** 0.25,
    contrast: 1.12,
    vignetteIntensity: 0.3 * 3,
    vignetteSmoothness: 0.55 * 5,
};
const MAX_MIPS = 6;

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const PREFILTER = /* glsl */ `
uniform sampler2D uSource;
uniform float uThreshold;
varying vec2 vUv;
void main() {
    vec3 color = min(vec3(65472.0), texture2D(uSource, vUv).rgb);
    float brightness = max(color.r, max(color.g, color.b));
    float knee = uThreshold * 0.5;
    float softness = clamp(brightness - uThreshold + knee, 0.0, 2.0 * knee);
    softness = softness * softness / (4.0 * knee + 1e-4);
    color *= max(brightness - uThreshold, softness) / max(brightness, 1e-4);
    gl_FragColor = vec4(max(color, 0.0), 1.0);
}`;

const BLUR = /* glsl */ `
uniform sampler2D uSource;
uniform vec2 uStep;
uniform bool uWide;
varying vec2 vUv;
vec3 at(float offset) { return texture2D(uSource, vUv + uStep * offset).rgb; }
void main() {
    vec3 color;
    if (uWide) {
        color = (at(-8.0) + at(8.0)) * 0.01621622 + (at(-6.0) + at(6.0)) * 0.05405405
            + (at(-4.0) + at(4.0)) * 0.12162162 + (at(-2.0) + at(2.0)) * 0.19459459 + at(0.0) * 0.22702703;
    } else {
        color = (at(-3.23076923) + at(3.23076923)) * 0.07027027
            + (at(-1.38461538) + at(1.38461538)) * 0.31621622 + at(0.0) * 0.22702703;
    }
    gl_FragColor = vec4(color, 1.0);
}`;

const UPSAMPLE = /* glsl */ `
uniform sampler2D uSource;
uniform sampler2D uLow;
uniform float uScatter;
varying vec2 vUv;
void main() {
    gl_FragColor = vec4(mix(texture2D(uSource, vUv).rgb, texture2D(uLow, vUv).rgb, uScatter), 1.0);
}`;

const FINAL = /* glsl */ `
uniform sampler2D uSource;
uniform sampler2D uBloom;
uniform float uBloomIntensity, uExposure, uContrast, uSaturation, uVignetteIntensity, uVignetteSmoothness;
varying vec2 vUv;
vec3 neutralCurve(vec3 x) {
    const float a = 0.2, b = 0.29, c = 0.24, d = 0.272, e = 0.02, f = 0.3;
    return ((x * (a * x + c * b) + d * e) / (x * (a * x + b) + d * f)) - e / f;
}
vec3 neutral(vec3 x) {
    vec3 whiteScale = 1.0 / neutralCurve(vec3(5.3));
    return neutralCurve(x * whiteScale) * whiteScale;
}
vec3 toLog(vec3 x) {
    return 0.244161 * log2(5.555556 * x + 0.047996) / 3.321928 + 0.386036;
}
vec3 fromLog(vec3 x) {
    return (pow(vec3(10.0), (x - 0.386036) / 0.244161) - 0.047996) / 5.555556;
}
void main() {
    vec3 color = texture2D(uSource, vUv).rgb + texture2D(uBloom, vUv).rgb * uBloomIntensity;
    vec2 away = abs(vUv - 0.5) * uVignetteIntensity;
    color *= pow(clamp(1.0 - dot(away, away), 0.0, 1.0), uVignetteSmoothness);
    color = clamp(neutral(color * uExposure), 0.0, 1.0);
    color = max(fromLog((toLog(color) - 0.4135884) * uContrast + 0.4135884), 0.0);
    float luma = dot(color, vec3(0.2126729, 0.7151522, 0.0721750));
    color = clamp(luma + uSaturation * (color - luma), 0.0, 1.0);
    gl_FragColor = vec4(mix(color * 12.92, 1.055 * pow(max(color, 1e-6), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, color)), 1.0);
}`;

const pass = (fragmentShader, uniforms) =>
    new THREE.ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader,
        uniforms: Object.fromEntries(Object.entries(uniforms).map(([name, value]) => [name, { value }])),
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });

const createTarget = (options) =>
    new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, ...options });

export class PostProcess {
    /** @param {THREE.WebGLRenderer} renderer @param {{ samples: number }} options */
    constructor(renderer, { samples }) {
        this.renderer = renderer;
        this.scene = createTarget({
            depthBuffer: true,
            stencilBuffer: true,
            samples,
            // 색만 필요합니다. Windows에서 깊이·스텐실까지 합치면 매 프레임 몇 ms를 잃습니다.
            resolveDepthBuffer: false,
            resolveStencilBuffer: false,
        });
        this.down = Array.from({ length: MAX_MIPS }, () => createTarget());
        this.side = Array.from({ length: MAX_MIPS }, () => createTarget());
        this.mips = 1;
        this.prefilter = pass(PREFILTER, { uSource: null, uThreshold: LOOK.bloomThreshold });
        this.blur = pass(BLUR, { uSource: null, uStep: new THREE.Vector2(), uWide: true });
        this.upsample = pass(UPSAMPLE, { uSource: null, uLow: null, uScatter: LOOK.bloomScatter });
        this.final = pass(FINAL, {
            uSource: null,
            uBloom: null,
            uBloomIntensity: LOOK.bloomIntensity,
            uExposure: LOOK.exposure,
            uContrast: LOOK.contrast,
            uSaturation: 1,
            uVignetteIntensity: LOOK.vignetteIntensity,
            uVignetteSmoothness: LOOK.vignetteSmoothness,
        });
        this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.final);
        this.quad.frustumCulled = false;
    }

    set saturation(value) {
        this.final.uniforms.uSaturation.value = value;
    }

    dispose() {
        this.quad.geometry.dispose();
        for (const resource of [
            this.scene,
            ...this.down,
            ...this.side,
            this.prefilter,
            this.blur,
            this.upsample,
            this.final,
        ]) {
            resource.dispose();
        }
    }

    setSize(width, height) {
        this.scene.setSize(width, height);
        let [w, h] = [Math.max(1, width >> 1), Math.max(1, height >> 1)];
        this.mips = Math.min(MAX_MIPS, Math.max(1, Math.floor(Math.log2(Math.max(w, h)) - 1)));
        for (let i = 0; i < MAX_MIPS; i++) {
            this.down[i].setSize(w, h);
            this.side[i].setSize(w, h);
            [w, h] = [Math.max(1, w >> 1), Math.max(1, h >> 1)];
        }
    }

    #draw(material, target) {
        this.quad.material = material;
        this.renderer.setRenderTarget(target);
        this.renderer.render(this.quad, this.camera);
    }

    #blurInto(source, target, wide) {
        const { uSource, uStep, uWide } = this.blur.uniforms;
        uSource.value = source.texture;
        uStep.value.set(wide ? 1 / source.width : 0, wide ? 0 : 1 / source.height);
        uWide.value = wide;
        this.#draw(this.blur, target);
    }

    render() {
        const { down: DOWN, side: SIDE, mips: MIPS } = this;
        this.prefilter.uniforms.uSource.value = this.scene.texture;
        this.#draw(this.prefilter, DOWN[0]);
        for (let i = 1; i < MIPS; i++) {
            this.#blurInto(DOWN[i - 1], SIDE[i], true);
            this.#blurInto(SIDE[i], DOWN[i], false);
        }
        let low = DOWN[MIPS - 1];
        for (let i = MIPS - 2; i >= 0; i--) {
            this.upsample.uniforms.uSource.value = DOWN[i].texture;
            this.upsample.uniforms.uLow.value = low.texture;
            this.#draw(this.upsample, SIDE[i]);
            low = SIDE[i];
        }
        this.final.uniforms.uSource.value = this.scene.texture;
        this.final.uniforms.uBloom.value = low.texture;
        this.#draw(this.final, null);
    }
}
