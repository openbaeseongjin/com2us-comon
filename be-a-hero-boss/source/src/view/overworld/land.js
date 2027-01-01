import { escarpment } from './crags.js';
import { roadUniforms, roadHeader, roadSurface } from './roads.js';
import { smooth } from '../../sim/overworld/ecology.js';
import { forest } from './forest.js';
import { meadow } from './meadow.js';
import { scree } from './scree.js';
import * as T from 'three';
import { N, STEP, R, clamp } from '../../sim/overworld/terrain.js';
const fog = `
vec3 air(vec3 rgb,vec3 delta){
 float d=length(delta);
 vec3 horizon=mix(vec3(.77,.83,.87),vec3(.99,.89,.73),pow(max(0.,dot(normalize(delta),normalize(vec3(-.74,.28,-.65)))),4.));
 float f=1.-exp(-d*.00069);
 return mix(rgb,mix(vec3(.49,.65,.77),horizon,smoothstep(0.,2700.,d)),f);
}
`;
function randomTexture() {
    const n = 256,
        a = new Uint8Array(n * n);
    let r = 97;
    for (let i = 0; i < a.length; i++) {
        r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
        a[i] = r >>> 24;
    }
    const tex = new T.DataTexture(a, n, n, T.RedFormat);
    tex.magFilter = T.LinearFilter;
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
}
const noise = randomTexture();
export function sky(scene) {
    const geo = new T.SphereGeometry(5000, 32, 16);
    const mat = new T.ShaderMaterial({
        side: T.BackSide,
        depthWrite: false,
        uniforms: { noise: { value: noise } },
        vertexShader: `varying vec3 dir;void main(){dir=position;gl_Position=projectionMatrix*viewMatrix*vec4(position+cameraPosition,1.);}`,
        fragmentShader: `varying vec3 dir;uniform sampler2D noise;
 void main(){
 vec3 d=normalize(dir);float h=max(0.,d.y);
 vec3 sky=mix(vec3(.9,.905,.88),vec3(.30,.51,.68),pow(smoothstep(0.,.65,h),.45));
 vec2 p=d.xz/(h+.055)*.024;
 float clouds=texture2D(noise,p).r*.57+texture2D(noise,p*2.3).r*.24+texture2D(noise,p*5.8).r*.12+texture2D(noise,p*13.).r*.07;
 sky=mix(sky,vec3(1.,.975,.93),.57*smoothstep(.46,.8,clouds)*smoothstep(.01,.26,h));
 float s=max(0.,dot(d,normalize(vec3(-.74,.28,-.65))));
 sky+=vec3(.23,.16,.08)*pow(s,6.)+vec3(.34,.31,.24)*pow(s,105.)+vec3(.6)*smoothstep(.99975,.99983,s);
 gl_FragColor=vec4(sky,1.);}`,
    });
    const mesh = new T.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -100;
    scene.add(mesh);
    return mesh;
}
const baseVertex = `varying vec3 wp;varying vec3 tint;attribute vec3 shade;void main(){tint=shade;wp=position;gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);}`;
function material(trees, w) {
    return new T.ShaderMaterial({
        uniforms: {
            ...roadUniforms(w),
            shadeMap: { value: trees.shadow.tex },
            shadowOrigin: { value: trees.shadow.origin },
            noise: { value: noise },
            person: { value: new T.Vector3() },
        },
        vertexShader: baseVertex,
        fragmentShader: `uniform sampler2D noise;varying vec3 wp;varying vec3 tint;uniform vec3 person;uniform sampler2D shadeMap;uniform vec2 shadowOrigin;
${roadHeader}
 ${fog}
 void main(){
 vec2 p=wp.xz+wp.y*vec2(.36,.58);
 float d=distance(wp,cameraPosition);
 float n=texture2D(noise,p*.00041).r*.12+texture2D(noise,p*.004).r*.07+texture2D(noise,p*.035).r*.07+texture2D(noise,p*.148).r*.084-.172;
 vec3 normal=normalize(cross(dFdx(wp),dFdy(wp)));
  float m=smoothstep(.015,.38,1.-abs(normal.y));
  // Warp large fracture faces before adding the much smaller mineral bands.
  vec2 flow=vec2(texture2D(noise,p*.000055).r,texture2D(noise,p*.000098+vec2(.2,.7)).r);
  vec2 rock=vec2(wp.x*.78+wp.z*.59,wp.y+wp.x*.14-wp.z*.08)+flow*57.;
  float seam=texture2D(noise,rock*vec2(.00019,.000065)).r;
  float edge=abs(2.*texture2D(noise,rock*vec2(.00045,.00018)+seam*.006).r-1.);
  float face=texture2D(noise,rock*vec2(.00029,.00023)+edge*.003).r;
  float strata=texture2D(noise,rock*vec2(.001,.0016)).r;
  float lines=texture2D(noise,rock*vec2(.00036,.012)+strata*.01).r;
  float grit=texture2D(noise,wp.xz*.047).r;
  float stones=smoothstep(.75,.88,grit);
  vec3 rgb=tint+vec3(n)*smoothstep(0.,.8,tint.r)+m*((strata-.55)*.08+(lines-.55)*.03+(face-.47)*.22+(seam-.5)*.16+(edge-.46)*.135)-.055*stones;
  float leaves=texture2D(noise,wp.xz*.0026).r;
  rgb+=vec3(.092,.063,.013)*(leaves-.5)*(1.-m);
  ${roadSurface}
 vec2 offset=(wp.xz-shadowOrigin)/192.;
  float shade=(1.-texture2D(shadeMap,offset+.5).r)*(1.-smoothstep(.33,.48,max(abs(offset.x),abs(offset.y))));
  rgb*=1.-shade*vec3(1.01,.88,.70);
 vec3 q=wp-person;float t=clamp(dot(q.xz,vec2(.71,.71)),0.,2.85);
 float sh=length((q.xz-t*vec2(.71,.71))*vec2(1.,1.));
 float dark=1.-.27*(1.-smoothstep(.075,.32+t*.085,sh))*(1.-smoothstep(2.35,2.85,t))-.25*exp(-dot(q.xz,q.xz)*5.);
 gl_FragColor=vec4(air(rgb*dark,wp-cameraPosition),1.);}`,
    });
}
// Each tile always retains all edge vertices, even for its coarse interior.
const D = 64,
    B = D + 1,
    levels = [1, 2, 4, 8];
const idx = levels.map((s) => {
    const a = [];
    for (let z = 0; z < D; z += s) {
        for (let x = 0; x < D; x += s) {
            const l = z * B + x,
                r = l + s,
                b = l + B * s,
                t = b + s;
            if (s === 1 || (x > 0 && z > 0 && x + s < D && z + s < D)) {
                a.push(l, b, r, r, b, t);
                continue;
            }
            const mid = l + ((B + 1) * s) / 2;
            for (const [i, j, stride] of [
                [l, b, x === 0 ? B : s * B],
                [b, t, z + s === D ? 1 : s],
                [t, r, x + s === D ? -B : -B * s],
                [r, l, z === 0 ? -1 : -s],
            ]) {
                for (let p = i; p !== j; p += stride) {
                    a.push(mid, p, p + stride);
                }
            }
        }
    }
    return new T.Uint16BufferAttribute(a, 1);
});
function shades(H, eco) {
    const colors = new Uint8Array(3 * N * N);
    for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
            const k = j * N + i,
                h = H[k],
                dx = (H[k + (i < N - 1 ? 1 : 0)] - H[k - (i ? 1 : 0)]) / 8,
                dz = (H[k + (j < N - 1 ? N : 0)] - H[k - (j ? N : 0)]) / 8;
            let oc = 0,
                shadow = -2;
            for (let r = 2; r < Math.min(i, j, N - i, N - j, 150); r *= 2) {
                const span = 4 * r;
                const v = (H[k - r] + H[k + r] + H[k - r * N] + H[k + r * N] - 4 * h) / (4 * span);
                oc += clamp(v, 0, 0.5);
                shadow = Math.max(shadow, (H[k - r * (N + 1)] - h) / (span * 1.414));
            }
            const steep = Math.sqrt(dx * dx + dz * dz),
                rock = clamp((steep - 0.28) * 1.8);
            const facing = (0.78 * dx + 0.59 * dz + 0.49) / Math.sqrt(1 + steep * steep);
            const sun = clamp(facing) * clamp((0.41 - shadow) * 5);
            const amb = 1.02 - 0.19 * clamp(oc, 0, 1.5) - rock * 0.225;
            const f = eco.forest[k],
                d = eco.dry[k],
                m = eco.wet[k],
                bank = eco.shore[k],
                stone = eco.rock[k],
                cold = smooth(350, 515, h - steep * 100);
            const r = 0.55 + 0.22 * d - 0.2 * m,
                g = 0.63 + 0.02 * d - 0.045 * m,
                b = 0.3 - 0.035 * m + 0.05 * d;
            const soil = (meadow, woods, shore, cliff) => {
                const grass = meadow + (woods - meadow) * f;
                const base = grass + (shore - grass) * bank;
                return (base + (cliff - base) * stone) * (1 - cold) + 0.91 * cold;
            };
            colors[3 * k] = 255 * clamp(soil(r, 0.29, 0.7, 0.59) * (0.74 * amb + 0.57 * sun));
            colors[3 * k + 1] = 255 * clamp(soil(g, 0.4, 0.63, 0.56) * (0.8 * amb + 0.46 * sun));
            colors[3 * k + 2] = 255 * clamp(soil(b, 0.215, 0.47, 0.52) * (0.89 * amb + 0.28 * sun) + 0.037 * (1 - sun));
        }
    }
    const ash = eco.basalt;
    for (let i = 0; i < ash.length; i++) {
        if (ash[i] <= 0) {
            continue;
        }
        const t = ash[i],
            soil = colors[i * 3 + 1],
            rubble = eco.rock[i];
        const warm = t * (1 - t) * 4;
        colors[i * 3] = clamp(colors[i * 3] * (1 - t) + (0.32 * soil + 22 - rubble * 9) * t + warm * 26, 0, 255);
        colors[i * 3 + 1] = clamp(soil * (1 - t) + (0.28 * soil + 18 - rubble * 8) * t - warm * 12, 0, 255);
        colors[i * 3 + 2] = clamp(colors[i * 3 + 2] * (1 - t) + (0.35 * soil + 24) * t, 0, 255);
    }
    return colors;
}
export function createLand(w) {
    const eco = w.eco,
        trees = forest(w, fog),
        groundCover = meadow(w, eco, trees.shadow),
        stones = scree(w),
        group = new T.Group(),
        tiles = [],
        mat = material(trees, w),
        shade = shades(w.H, eco);
    for (let j = 0; j < N - 1; j += D) {
        for (let i = 0; i < N - 1; i += D) {
            const geo = new T.BufferGeometry(),
                pos = new Float32Array(B * B * 3),
                col = new Uint8Array(pos.length);
            let k = 0;
            for (let z = j; z <= j + D; z++) {
                for (let x = i; x <= i + D; x++) {
                    const o = z * N + x;
                    pos[k] = x * STEP - R;
                    col[k++] = shade[o * 3];
                    pos[k] = w.H[o];
                    col[k++] = shade[o * 3 + 1];
                    pos[k] = z * STEP - R;
                    col[k++] = shade[o * 3 + 2];
                }
            }
            geo.setAttribute('position', new T.BufferAttribute(pos, 3));
            geo.setAttribute('shade', new T.BufferAttribute(col, 3, true));
            geo.setIndex(idx[0]);
            geo.computeBoundingSphere();
            const tile = new T.Mesh(geo, mat);
            tiles.push(tile);
            group.add(tile);
        }
    }
    const water = new T.ShaderMaterial({
        vertexShader: baseVertex,
        uniforms: { time: { value: 0 }, noise: { value: noise } },
        side: T.DoubleSide,
        fragmentShader: `
 varying vec3 wp;varying vec3 tint;uniform sampler2D noise;uniform float time;
 ${fog}
 void main(){
  vec3 v=normalize(cameraPosition-wp);vec2 uv=wp.xz;float a=time*sign(wp.z);
  float n=texture2D(noise,uv*vec2(.005,.034)-vec2(0.,a*.013)).r;
  float rip=texture2D(noise,uv*vec2(.018,.085)+vec2(n*.008,-a*.04)).r;
  float f=pow(1.-min(1.,abs(v.y)+.15*rip),3.);
  vec3 color=mix(vec3(.075,.35,.34),vec3(.53,.75,.79),f*.79);
  color+=.2*(n+rip-1.)+.32*smoothstep(.69,.98,rip)*n;
  color=mix(color,vec3(.87,.94,.91),smoothstep(.68,.99,tint.x+(.5-n)*.28)*.73);
  gl_FragColor=vec4(air(color,wp-cameraPosition),1.);
 }`,
    });
    const p = [],
        c = [],
        ix = [];
    for (let z = -R; z <= R; z += 2) {
        const mid = w.channel(z),
            rad = w.radius(z),
            width = rad + Math.min(4, rad),
            y = Math.max(0, w.water(z));
        const start = p.length / 3;
        for (let k = -2; k <= 2; k++) {
            p.push(mid + width * k * 0.5, y, z);
            c.push((Math.abs(k) * width * 0.5) / Math.max(rad, 0.01), 0, 0);
        }
        if (z > -R) {
            for (let k = 0; k < 4; k++) {
                const i = start + k;
                ix.push(i - 5, i, i - 4, i - 4, i, i + 1);
            }
        }
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(p, 3));
    g.setAttribute('shade', new T.Float32BufferAttribute(c, 3));
    g.setIndex(ix);
    group.add(new T.Mesh(g, water));
    const plane = new T.PlaneGeometry(12000, 12000);
    plane.rotateX(-Math.PI / 2);
    plane.setAttribute('shade', new T.Float32BufferAttribute(new Float32Array(12), 3));
    const crags = escarpment(w, fog);
    group.add(new T.Mesh(plane, water), crags, stones.group, trees.group, groundCover.group);
    return {
        group,
        shade,
        eco,
        update(player, time, camera) {
            trees.update(player, time, camera);
            groundCover.update(player, time);
            stones.update(player);
            mat.uniforms.person.value.copy(player);
            water.uniforms.time.value = time;
            for (const { geometry: g } of tiles) {
                const o = g.boundingSphere.center;
                const d = Math.max(Math.abs(o.x - player.x), Math.abs(o.z - player.z)) - 128;
                // Keep the foundation and steep spurs in contact with their rock meshes from the village.
                const c = w.journey.castle;
                const ridge = Math.abs(o.x - c.x) < 420 && Math.abs(o.z - c.z) < 435;
                const selected = idx[d < 90 || ridge ? 0 : d < 365 ? 1 : d < 900 ? 2 : 3];
                if (g.index !== selected) {
                    g.setIndex(selected);
                }
            }
        },
        dispose() {
            group.traverse((o) => o.geometry?.dispose());
            crags.material.dispose();
            trees.dispose();
            groundCover.dispose();
            stones.dispose();
            mat.uniforms.pathData.value.dispose();
            mat.uniforms.townShade.value.dispose();
            mat.dispose();
            water.dispose();
        },
    };
}
