// 닳은 금속·가죽·천 재질입니다. UV 없이 관절 좌표의 세 축으로 무늬를 입힙니다(Unity 판 Character 셰이더와 같은 식).
// 정점 색: r 닳은 모서리, g 이끼, b 그늘, a 바람에 흔들리는 정도
import * as THREE from 'three';
import { replaceShaderChunk } from '../../vendor/gamekit/three-kit.js';

/** 용사가 그려진 화소에 남기는 표시. 비침 그림이 용사 자신을 덮지 않게 합니다. */
const HERO_STENCIL = 8;
const MAIN = 'void main() {';

const SURFACE_VERTEX = /* glsl */ `
attribute vec4 surface;
uniform float uSway;
uniform float uTime;
varying vec3 vLocal;
varying vec3 vLocalNormal;
varying vec4 vSurface;
varying mat3 vTurn;
varying float vHeight;
void main() {`;

const SURFACE_PLACE = /* glsl */ `#include <skinning_vertex>
    vLocal = position;
    vLocalNormal = normal;
    vSurface = surface;
    vTurn = normalMatrix * mat3(skinMatrix);
    if (uSway > 0.0) {
        vec3 wave = vec3(
            sin(uTime * 1.9 + transformed.y * 3.1 + transformed.x * 1.7),
            0.35 * sin(uTime * 2.7 + transformed.x * 4.0),
            sin(uTime * 2.3 + transformed.y * 2.6 + transformed.z * 1.9 + 1.3)
        );
        transformed += wave * surface.a * uSway;
    }
    vHeight = transformed.y;`;

const SURFACE_FRAGMENT = /* glsl */ `
uniform sampler2D uDetail;
uniform sampler2D uSlope;
uniform vec3 uBase, uDeep, uStainColor, uEdgeColor, uMossColor, uGlow;
uniform float uStain, uEdge, uMetallic, uSmoothness, uScale, uBump, uRim, uReveal;
varying vec3 vLocal;
varying vec3 vLocalNormal;
varying vec4 vSurface;
varying mat3 vTurn;
varying float vHeight;
vec4 detailAt(vec3 p, vec3 w) {
    return texture2D(uDetail, p.zy) * w.x + texture2D(uDetail, p.xz) * w.y + texture2D(uDetail, p.xy) * w.z;
}
vec2 slopeAt(vec2 uv) {
    return (texture2D(uSlope, uv).xy * 2.0 - 1.0) * uBump;
}
void main() {`;

const SURFACE_COLOR = /* glsl */ `
    if (vHeight > uReveal) discard;
    // 무늬는 Unity 좌표(z가 반대)로 만들어져 있어 여기서만 되돌립니다.
    vec3 localNormal = normalize(vLocalNormal) * vec3(1.0, 1.0, -1.0);
    vec3 at = vLocal * vec3(1.0, 1.0, -1.0) * uScale;
    vec3 weight = pow(abs(localNormal), vec3(5.0));
    weight /= weight.x + weight.y + weight.z;
    vec4 near = detailAt(at, weight);
    vec4 far = detailAt(at * 0.31 + 0.37, weight);
    vec2 sx = slopeAt(at.zy), sy = slopeAt(at.xz), sz = slopeAt(at.xy);
    localNormal = normalize(localNormal
        - (vec3(0.0, sx.y, sx.x) * weight.x + vec3(sy.x, 0.0, sy.y) * weight.y + vec3(sz.x, sz.y, 0.0) * weight.z));
    float shade = smoothstep(0.28, 0.72, far.r * 0.6 + near.r * 0.4);
    vec3 albedo = mix(uDeep, uBase, shade) * (0.72 + 0.56 * near.g);
    float stain = smoothstep(1.0 - uStain, 1.18 - uStain, far.g * 0.62 + near.r * 0.5) * (1.0 - vSurface.r * 0.7);
    albedo = mix(albedo, uStainColor * (0.6 + 0.7 * near.r), stain * 0.85);
    albedo = mix(albedo, uDeep * 0.55, near.a * 0.7);
    float worn = clamp(smoothstep(0.38, 0.8, vSurface.r * (0.55 + 0.75 * near.r)) + near.b * 0.45 * uMetallic, 0.0, 1.0) * uEdge;
    albedo = mix(albedo, uEdgeColor, worn);
    float moss = smoothstep(0.5, 0.62, vSurface.g * 0.62 + (far.r - 0.5) * 0.9 + (near.g - 0.5) * 0.35) * step(0.02, vSurface.g);
    albedo = mix(albedo, uMossColor * (0.45 + 1.1 * near.g), moss * 0.92);
    albedo *= mix(0.35, 1.0, vSurface.b);
    float smoothSurface = clamp(uSmoothness * (0.65 + 0.6 * near.r) + worn * 0.12, 0.0, 1.0) * (1.0 - stain * 0.55) * (1.0 - moss * 0.8);
    vec4 diffuseColor = vec4(albedo, 1.0);`;

const SURFACE_NORMAL = /* glsl */ `#include <normal_fragment_begin>
    normal = normalize(vTurn * (localNormal * vec3(1.0, 1.0, -1.0)));`;

const SURFACE_LIGHT = /* glsl */ `
    float facing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
    float upward = clamp(inverseTransformDirection(normal, viewMatrix).y * 0.6 + 0.5, 0.0, 1.0);
    float rimLight = pow(1.0 - facing, 3.0) * upward;
    vec3 totalEmissiveRadiance = uGlow + (albedo + 0.06) * rimLight * uRim;
    // 석상은 빛나는 선을 따라 아래에서 위로 드러납니다.
    if (uReveal < 900.0) {
        float line = clamp(1.0 - (uReveal - vHeight) * 4.0, 0.0, 1.0);
        totalEmissiveRadiance += vec3(3.2, 1.7, 0.5) * line * line;
    }`;

const DIFFUSE = 'vec4 diffuseColor = vec4( diffuse, opacity );';
const EMISSIVE = 'vec3 totalEmissiveRadiance = emissive;';
/** 이 높이(m) 위는 그리지 않습니다. 평소에는 닿지 않을 만큼 높습니다. */
export const FULLY_SHOWN = 1000;
const ALWAYS_SHOWN = { value: FULLY_SHOWN };

const linear = (rgb) => new THREE.Color().setRGB(...rgb, THREE.SRGBColorSpace);

const inject = (source, pairs) =>
    pairs.reduce((text, [target, replacement]) => replaceShaderChunk(text, target, replacement), source);

/**
 * @param {object} values assets/models.json의 재질 값
 * @param {{ detail: THREE.Texture, slope: THREE.Texture }} maps
 * @param {{ time: { value: number }, glow: { value: THREE.Color }, reveal?: { value: number } }} shared 여러 재질이 함께 쓰는 값
 */
export function createSurfaceMaterial(values, maps, { time, glow, reveal = ALWAYS_SHOWN }) {
    const UNIFORMS = {
        uTime: time,
        uGlow: glow,
        uReveal: reveal,
        uDetail: { value: maps.detail },
        uSlope: { value: maps.slope },
        uBase: { value: linear(values.base) },
        uDeep: { value: linear(values.deep) },
        uStainColor: { value: linear(values.stainColor) },
        uEdgeColor: { value: linear(values.edgeColor) },
        uMossColor: { value: linear(values.mossColor) },
        uStain: { value: values.stain },
        uEdge: { value: values.edge },
        uMetallic: { value: values.metallic },
        uSmoothness: { value: values.smoothness },
        uScale: { value: values.scale },
        uBump: { value: values.bump },
        uRim: { value: values.rim },
        uSway: { value: values.sway },
    };
    const MATERIAL = new THREE.MeshStandardMaterial();
    MATERIAL.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, UNIFORMS);
        shader.vertexShader = inject(shader.vertexShader, [
            [MAIN, SURFACE_VERTEX],
            ['#include <skinning_vertex>', SURFACE_PLACE],
        ]);
        shader.fragmentShader = inject(shader.fragmentShader, [
            [MAIN, SURFACE_FRAGMENT],
            [DIFFUSE, SURFACE_COLOR],
            [EMISSIVE, ''],
            ['#include <roughnessmap_fragment>', 'float roughnessFactor = 1.0 - smoothSurface;'],
            [
                '#include <metalnessmap_fragment>',
                'float metalnessFactor = uMetallic * (1.0 - stain * 0.8) * (1.0 - moss);',
            ],
            ['#include <normal_fragment_begin>', SURFACE_NORMAL],
            ['#include <emissivemap_fragment>', SURFACE_LIGHT],
            [
                '#include <aomap_fragment>',
                'reflectedLight.indirectDiffuse *= mix(0.4, 1.0, vSurface.b);\nreflectedLight.indirectSpecular *= mix(0.4, 1.0, vSurface.b);',
            ],
        ]);
    };
    MATERIAL.customProgramCacheKey = () => 'bearo-surface';
    return MATERIAL;
}

/** 단색 재질(눈, 투구 속 어둠). 맞았을 때의 번쩍임만 더합니다. */
export function createPlainMaterial(values, glow) {
    const MATERIAL = new THREE.MeshStandardMaterial({
        color: linear(values.base),
        roughness: 1 - values.smoothness,
        metalness: values.metallic,
    });
    MATERIAL.onBeforeCompile = (shader) => {
        shader.uniforms.uGlow = glow;
        shader.fragmentShader = inject(shader.fragmentShader, [
            [MAIN, `uniform vec3 uGlow;\n${MAIN}`],
            [EMISSIVE, 'vec3 totalEmissiveRadiance = uGlow;'],
        ]);
    };
    MATERIAL.customProgramCacheKey = () => 'bearo-plain';
    return MATERIAL;
}

/** 배경 전체를 한 번에 그리는 재질. 정점 색의 rgb는 색의 제곱근, a는 금속성이고 gloss는 매끈함입니다. */
export function createWorldMaterial() {
    const MATERIAL = new THREE.MeshStandardMaterial();
    MATERIAL.onBeforeCompile = (shader) => {
        shader.vertexShader = inject(shader.vertexShader, [
            [
                MAIN,
                `attribute vec4 surface;\nattribute float gloss;\nvarying vec4 vSurface;\nvarying float vGloss;\n${MAIN}\n    vSurface = surface;\n    vGloss = gloss;`,
            ],
        ]);
        shader.fragmentShader = inject(shader.fragmentShader, [
            [MAIN, `varying vec4 vSurface;\nvarying float vGloss;\n${MAIN}`],
            [DIFFUSE, 'vec4 diffuseColor = vec4(vSurface.rgb * vSurface.rgb, 1.0);'],
            ['#include <metalnessmap_fragment>', 'float metalnessFactor = vSurface.a;'],
            ['#include <roughnessmap_fragment>', 'float roughnessFactor = 1.0 - vGloss;'],
        ]);
    };
    MATERIAL.customProgramCacheKey = () => 'bearo-world';
    return MATERIAL;
}

/** 불꽃, 등불, 창문처럼 스스로 빛나는 것. 밝기는 정점 색에 1보다 작은 값으로 나눠 담겨 있습니다. */
export function createGlowMaterial(limit) {
    const MATERIAL = new THREE.MeshBasicMaterial();
    MATERIAL.onBeforeCompile = (shader) => {
        shader.vertexShader = inject(shader.vertexShader, [
            [MAIN, `attribute vec4 surface;\nvarying vec3 vShine;\n${MAIN}\n    vShine = surface.rgb * surface.rgb;`],
        ]);
        shader.fragmentShader = inject(shader.fragmentShader, [
            [MAIN, `varying vec3 vShine;\n${MAIN}`],
            [DIFFUSE, `vec4 diffuseColor = vec4(vShine * ${limit.toFixed(1)}, 1.0);`],
        ]);
    };
    MATERIAL.customProgramCacheKey = () => 'bearo-glow';
    return MATERIAL;
}

const FIND_BONE = 'int j = int( i ) * 4;';
const SKINNING = THREE.ShaderChunk.skinning_pars_vertex;

/** 같은 뼈대의 인물 여럿을 한 번에 그리게 합니다. 인물마다 뼈 joints개를 차례로 씁니다. */
export function drawAsCrowd(material, joints) {
    const BASE = material.onBeforeCompile;
    const KEY = material.customProgramCacheKey();
    material.onBeforeCompile = (shader, renderer) => {
        BASE.call(material, shader, renderer);
        shader.vertexShader = replaceShaderChunk(
            shader.vertexShader,
            '#include <skinning_pars_vertex>',
            replaceShaderChunk(SKINNING, FIND_BONE, `int j = (int(i) + gl_InstanceID * ${joints}) * 4;`),
        );
    };
    material.customProgramCacheKey = () => `${KEY}:crowd:${joints}`;
    return material;
}

/** 드러나는 중인 석상의 그림자도 같은 높이에서 자릅니다. */
export function createRevealDepthMaterial(reveal) {
    const MATERIAL = new THREE.MeshDepthMaterial();
    MATERIAL.onBeforeCompile = (shader) => {
        shader.uniforms.uReveal = reveal;
        shader.vertexShader = inject(shader.vertexShader, [
            [MAIN, `varying float vHeight;\n${MAIN}`],
            ['#include <skinning_vertex>', '#include <skinning_vertex>\n    vHeight = transformed.y;'],
        ]);
        shader.fragmentShader = inject(shader.fragmentShader, [
            [MAIN, `uniform float uReveal;\nvarying float vHeight;\n${MAIN}\n    if (vHeight > uReveal) discard;`],
        ]);
    };
    MATERIAL.customProgramCacheKey = () => 'bearo-reveal-depth';
    return MATERIAL;
}

/** 단단한 물체에 가린 용사를 납작한 색으로 비춰 줍니다. */
export function createSilhouetteMaterial() {
    const MATERIAL = new THREE.MeshBasicMaterial({
        color: new THREE.Color().setRGB(0.45, 0.9, 0.68, THREE.SRGBColorSpace),
        opacity: 0.75,
        transparent: true,
        depthWrite: false,
        depthFunc: THREE.GreaterDepth,
        fog: false,
        stencilWrite: true,
        stencilRef: HERO_STENCIL,
        stencilFuncMask: HERO_STENCIL,
        stencilWriteMask: HERO_STENCIL,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilZPass: THREE.ReplaceStencilOp,
    });
    MATERIAL.onBeforeCompile = (shader) => {
        // 카메라 쪽으로 당겨서, 용사 자신의 팔이나 망토는 가리는 물체로 치지 않습니다.
        shader.vertexShader = inject(shader.vertexShader, [
            [
                '#include <skinning_vertex>',
                '#include <skinning_vertex>\n    transformed += normalize(cameraPosition - transformed) * 0.95;',
            ],
        ]);
    };
    MATERIAL.customProgramCacheKey = () => 'bearo-silhouette';
    return MATERIAL;
}

export function markAsHero(material) {
    material.stencilWrite = true;
    material.stencilRef = HERO_STENCIL;
    material.stencilWriteMask = HERO_STENCIL;
    material.stencilZPass = THREE.ReplaceStencilOp;
    return material;
}
