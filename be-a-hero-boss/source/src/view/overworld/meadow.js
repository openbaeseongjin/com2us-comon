import * as T from 'three';

// Eight hand-shaped silhouettes in a single local atlas. All coordinates are
// relative to the root so both planes of a clump meet the same patch of soil.
function makeAtlas() {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 512;
    const c = canvas.getContext('2d');
    let h = 919;
    const rnd = () => ((h = Math.imul(h, 1664525) + 1013904223) >>> 0) / 4294967296;
    const pick = (p) => p[Math.floor(rnd() * p.length)];
    const green = ['#9fa951', '#808e3c', '#829648', '#707e34', '#b1ae5d'];
    const dark = ['#455d30', '#627832', '#647f45', '#759546', '#abc261'];
    const dry = ['#a29753', '#ceba6d', '#958c48', '#b8ad62', '#9a9e4d'];
    const oval = (x, y, a, b, angle, fill) => {
        c.beginPath();
        c.ellipse(x, y, a, b, angle, 0, Math.PI * 2);
        c.fillStyle = fill;
        c.fill();
    };
    function stem(x, y, dx, dy, color, width) {
        c.beginPath();
        c.moveTo(x, y);
        c.quadraticCurveTo(x + dx * 0.24, y + dy * 0.68, x + dx, y + dy);
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke();
    }
    function blade(x, y, dx, dy, width, color) {
        const bend = dx * 0.19 + (rnd() - 0.5) * 11;
        c.fillStyle = color;
        c.beginPath();
        c.moveTo(x - width * 0.5, y);
        c.quadraticCurveTo(x + bend - width * 0.45, y + dy * 0.81, x + dx, y + dy);
        c.quadraticCurveTo(x + bend + width * 0.8, y + dy * 0.64, x + width * 0.5, y);
        c.fill();
    }
    for (let k = 0; k < 8; k++) {
        c.save();
        c.translate((k % 4) * 256, Math.floor(k / 4) * 256);
        c.beginPath();
        c.rect(4, 5, 248, 246);
        c.clip();
        c.translate(128, 248);
        c.scale(1, -1);
        const leaves = k === 3 || k === 6 ? dark : k === 1 || k === 2 ? dry : green;
        const n = k === 6 ? 8 : k === 7 ? 36 : k === 3 ? 22 : 25;
        for (let i = 0; i < n; i++) {
            const side = rnd() * 2 - 1;
            const x = side * (k === 7 ? 73 : 60);
            const tip = Math.max(-118, Math.min(118, x + 45 * side + 60 * (rnd() - 0.5)));
            const len = k === 4 || k === 5 || k === 6 ? 95 : k === 2 ? 138 : 213;
            blade(
                x,
                0,
                tip - x,
                len * (1 - Math.abs(side) * 0.46) * (0.45 + rnd() * 0.63),
                k === 3 ? 16 + rnd() * 11 : 5 + rnd() * 7,
                pick(leaves),
            );
        }
        if (k === 2 || k === 7) {
            for (let i = 0; i < (k === 2 ? 10 : 6); i++) {
                const x = 116 * (rnd() - 0.5);
                const dx = x * 0.5 + 48 * (rnd() - 0.5);
                const y = 126 + rnd() * 83;
                stem(x, 0, dx, y, pick(leaves), 3);
                const angle = -Math.atan2(dx, y * 0.48);
                oval(x + dx, y, k === 2 ? 3.4 : 5.4, 16, angle, k === 2 ? '#e2d29b' : '#795032');
                oval(x + dx - 1, y + 3, 1.7, 11, angle, k === 2 ? '#fff0c5' : '#bb8546');
            }
        }
        if (k === 4 || k === 5) {
            for (let i = 0; i < 8; i++) {
                const x = 126 * (rnd() - 0.5),
                    dx = x * 0.33 + 35 * (rnd() - 0.5);
                const y = 91 + rnd() * (k === 4 ? 87 : 120);
                stem(x, 0, dx, y, pick(dark), 3.7);
                if (k === 4) {
                    for (let j = 0; j < 7; j++) {
                        const s = 8.4 - j * 0.65;
                        oval(
                            x + dx * (1 + j * 0.033) + Math.sin(j * 2.3) * s * 0.8,
                            y + j * 6,
                            s,
                            6,
                            dx * -0.015,
                            pick(['#ab91d4', '#8674b5', '#d6bbf4', '#a492df']),
                        );
                    }
                } else {
                    const r = 5 + 3 * rnd(),
                        petal = rnd() < 0.64 ? '#fff6d3' : '#ffca48';
                    for (let j = 0; j < 6; j++) {
                        const a = (j * Math.PI) / 3;
                        oval(x + dx + Math.cos(a) * r, y + Math.sin(a) * r * 0.7, r * 0.9, r * 0.55, a, petal);
                    }
                    oval(x + dx, y, r * 0.7, r * 0.54, 0, '#dd8b2c');
                }
            }
        }
        if (k === 6) {
            for (let j = 0; j < 21; j++) {
                const x = (rnd() - 0.5) * 95,
                    dx = x * 1.27 + (rnd() - 0.5) * 18;
                const y = (80 + rnd() * 140) * (1 - 0.32 * Math.abs(dx / 75));
                stem(x * 0.42, 0, dx, y, '#56552e', 5);
                for (let t = 0.29; t < 1.05; t += 0.059) {
                    const side = rnd() < 0.5 ? 1 : -1;
                    oval(
                        x * 0.42 + t * dx + side * 10,
                        t * y,
                        12 + rnd() * 8,
                        6 + rnd() * 6,
                        side * 0.57,
                        t > 0.82 ? pick(dark.slice(2)) : pick(dark),
                    );
                }
            }
        }
        c.restore();
    }
    const atlas = new T.CanvasTexture(canvas);
    atlas.premultiplyAlpha = true;
    atlas.anisotropy = 2;
    return atlas;
}

const SIZE = 6,
    RANGE = 6,
    SIDE = 9;
const cap = (2 * RANGE + 1) ** 2 * SIDE ** 2;
const sat = (t) => Math.min(1, Math.max(0, t));
function tile(w, eco, i, j) {
    let state = (w.seed ^ Math.imul(i, 155400961) ^ Math.imul(j, 73428767)) >>> 0;
    const rnd = () => {
        state = (state + 0x9e3779b9) | 0;
        let n = state;
        n = Math.imul(n ^ (n >>> 16), 0x21f0aaad);
        n = Math.imul(n ^ (n >>> 15), 0x735a2d97);
        return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
    };
    const offset = (w.seed % 1007) * 0.16;
    const patchX = 0.2 + rnd() * 0.6,
        patchZ = 0.2 + rnd() * 0.6;
    const flower = rnd() < 0.48 ? 4 : 5;
    const flowering = rnd() < 0.43;
    const data = [];
    for (let a = 0; a < SIDE; a++) {
        for (let b = 0; b < SIDE; b++) {
            const u = (a + rnd()) / SIDE,
                v = (b + rnd()) / SIDE;
            const x = (i + u) * SIZE,
                z = (j + v) * SIZE;
            if (w.journey.inside(x, z, -1) || w.journey.distance(x, z) < 2.7) {
                continue;
            }
            const e = eco.at(x, z);
            if (e.basalt > 0.76 || e.height <= w.waterAt(x, z) + 0.05 || e.slope > 0.92) {
                continue;
            }
            const vigor =
                0.5 +
                0.24 * Math.cos(0.55 * z - x * 0.3 + offset) +
                0.17 * Math.sin(1.37 * x + z) +
                0.09 * Math.sin(z * 2.18 - 1.7 * x);
            const stand = sat(
                0.41 +
                    0.45 * Math.sin(x * 0.17 + z * 0.22 + offset) +
                    0.28 * Math.cos(x * 0.83 - z * 0.38) +
                    0.15 * Math.sin(x * 0.79 + z * 1.29),
            );
            const reeds = e.shore > 0.41 && e.wet > 0.35 && rnd() < e.shore * stand * 1.25;
            const cover = sat(1.34 * e.grass + 0.24 * e.forest) * (0.24 + 1.14 * vigor) * (1 - e.rock * 0.83);
            if (!reeds && rnd() > cover) {
                continue;
            }
            const bloom = flowering && (u - patchX) ** 2 + (v - patchZ) ** 2 < 0.0625;
            const dry = sat(0.34 + 0.32 * Math.sin(x * 0.13 + z * 0.096 + offset) + 0.28 * e.sun - 0.57 * e.wet);
            let kind = 0;
            if (reeds) {
                kind = 7;
            } else if (bloom && e.forest < 0.55 && rnd() < 0.76) {
                kind = flower;
            } else if (vigor > 0.6 && rnd() < 0.026 + e.forest * 0.07) {
                kind = 6;
            } else if (rnd() < e.forest * 0.78 + e.wet * 0.13) {
                kind = 3;
            } else if (rnd() < 0.1 + dry * 0.18) {
                kind = 2;
            } else if (rnd() < dry) {
                kind = 1;
            }
            const growth = (0.69 + rnd() * 0.47) * (0.7 + 0.55 * vigor) * (reeds ? 0.54 + 0.57 * stand : 1);
            const height = [0.36, 0.32, 0.52, 0.33, 0.53, 0.45, 0.86, 1.12][kind] * growth;
            const width =
                (kind === 6 ? 1.43 : kind === 7 ? 0.97 : kind < 4 ? 1.04 : 0.77) * (0.76 + rnd() * 0.44 + 0.2 * vigor);
            const angle = 6.283 * rnd();
            const hue = (0.65 + 0.45 * e.sun) * (0.9 + rnd() * 0.19) * (1 - e.forest * 0.17);
            const dx = (w.sample(x + 0.34, z) - w.sample(x - 0.34, z)) / 0.68;
            const dz = (w.sample(x, z + 0.34) - w.sample(x, z - 0.34)) / 0.68;
            data.push(x, e.height, z, kind, Math.sin(angle) * width, Math.cos(angle) * width, height, hue, dx, dz);
        }
    }
    return new Float32Array(data);
}

export function meadow(w, eco, shadow) {
    const atlas = makeAtlas();
    const geometry = new T.InstancedBufferGeometry();
    const pos = [],
        indices = [];
    for (let plane = 0; plane < 2; plane++) {
        const index = plane * 4;
        pos.push(-0.5, 0, plane, 0.5, 0, plane, -0.5, 1, plane, 0.5, 1, plane);
        indices.push(index, index + 1, index + 2, index + 2, index + 1, index + 3);
    }
    geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geometry.setIndex(indices);
    const buf = new T.InstancedInterleavedBuffer(new Float32Array(cap * 10), 10);
    buf.setUsage(T.DynamicDrawUsage);
    geometry.setAttribute('root', new T.InterleavedBufferAttribute(buf, 4, 0));
    geometry.setAttribute('form', new T.InterleavedBufferAttribute(buf, 4, 4));
    geometry.setAttribute('grade', new T.InterleavedBufferAttribute(buf, 2, 8));
    const mat = new T.ShaderMaterial({
        side: T.DoubleSide,
        uniforms: {
            atlas: { value: atlas },
            shadeMap: { value: shadow.tex },
            shadowOrigin: { value: shadow.origin },
            clock: { value: 0 },
            viewer: { value: new T.Vector3() },
        },
        vertexShader: `
      attribute vec4 root,form;
      attribute vec2 grade;
      uniform float clock;
      uniform vec3 viewer;uniform sampler2D shadeMap;uniform vec2 shadowOrigin;
      varying vec2 tex;
      varying float gain,fade;
      void main(){
        vec2 dir = position.z < .5 ? form.xy : vec2(-form.y,form.x);
        vec2 side = dir * position.x;
        float d = distance(viewer,root.xyz);
        // Shorten blades only in the camera corridor and at the traveller's feet.
        vec2 axis=viewer.xz-cameraPosition.xz;
        float t=clamp(dot(root.xz-cameraPosition.xz,axis)/max(.001,dot(axis,axis)),0.,1.);
        float gap=length(root.xz-cameraPosition.xz-axis*t);
        fade = (1.-smoothstep(21.,35.9,d))*mix(.06,1.,smoothstep(.63,1.75,gap));
        float h = position.y*form.z*fade;
        vec3 p = root.xyz+vec3(side.x,dot(side,grade)+h-.045*form.z,side.y);
        float wave = sin(dot(p.xz,vec2(.73,.37))+clock*1.61)+.34*sin(clock*3.+p.z*1.4);
        p.xz += vec2(.102,.053)*wave*h;
        vec2 offset=vec2(mod(root.w,4.),floor(root.w/4.));
        tex=(offset+vec2(.5+position.x,1.-position.y))*vec2(.25,.5);
        gain=form.w*mix(.59,1.23,position.y)*(.99+.035*position.z);
        gain*=mix(.52,1.,texture2D(shadeMap,(root.xz-shadowOrigin)/192.+.5).r);
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
      }`,
        fragmentShader: `
      uniform sampler2D atlas;
      varying vec2 tex;
      varying float gain,fade;
      void main(){
        vec4 leaf=texture2D(atlas,vec2(tex.x,1.-tex.y),-.6);
        if (leaf.a<.31+(1.-fade)*.14)discard;
        gl_FragColor=vec4(leaf.rgb/leaf.a*gain,1.);
      }`,
    });
    const group = new T.Mesh(geometry, mat);
    group.frustumCulled = false;
    let cache = new Map(),
        lastX,
        lastZ;
    function update(player, time) {
        mat.uniforms.viewer.value.copy(player);
        mat.uniforms.clock.value = time;
        const x = Math.floor(player.x / SIZE),
            z = Math.floor(player.z / SIZE);
        if (x === lastX && z === lastZ) {
            return;
        }
        lastX = x;
        lastZ = z;
        const next = new Map();
        let start = 0;
        for (let i = x - RANGE; i <= x + RANGE; i++) {
            for (let j = z - RANGE; j <= z + RANGE; j++) {
                const key = (i + 512) * 1024 + j + 512;
                const patch = cache.get(key) ?? tile(w, eco, i, j);
                next.set(key, patch);
                buf.array.set(patch, start);
                start += patch.length;
            }
        }
        cache = next;
        geometry.instanceCount = start / 10;
        buf.clearUpdateRanges();
        buf.addUpdateRange(0, start);
        buf.needsUpdate = true;
    }
    return {
        group,
        update,
        dispose() {
            cache.clear();
            atlas.dispose();
            mat.dispose();
            geometry.dispose();
        },
    };
}
