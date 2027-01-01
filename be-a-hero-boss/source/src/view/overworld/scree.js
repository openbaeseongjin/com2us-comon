import * as T from 'three';
// Low stones imply the scale of the slope. Cell coordinates keep them fixed while walking.
export function scree(w) {
    const rock = new T.DodecahedronGeometry(1, 0);
    const mat = new T.MeshStandardMaterial({ roughness: 1, flatShading: true });
    const batch = new T.InstancedMesh(rock, mat, 4400);
    const g = new T.PlaneGeometry(2, 2);
    g.rotateX(-Math.PI / 2);
    const shadow = new T.InstancedMesh(
        g,
        new T.ShaderMaterial({
            vertexShader: `varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*viewMatrix*instanceMatrix*vec4(position,1.);}`,
            fragmentShader: `varying vec2 v;void main(){gl_FragColor=vec4(.085,.11,.14,.31*(1.-smoothstep(.1,.49,distance(v,vec2(.5)))));}`,
            transparent: true,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -2,
        }),
        4400,
    );
    batch.frustumCulled = false;
    shadow.frustumCulled = false;
    const group = new T.Group();
    group.add(batch, shadow);
    let lastX, lastZ;
    const base = new T.Object3D(),
        color = new T.Color();
    function update(p) {
        const X = Math.floor(p.x / 10),
            Z = Math.floor(p.z / 10);
        if (X === lastX && Z === lastZ) {
            return;
        }
        lastX = X;
        lastZ = Z;
        let count = 0;
        for (let i = X - 6; i <= X + 6; i++) {
            for (let j = Z - 6; j <= Z + 6; j++) {
                let hash = Math.imul(i, 1721227) ^ Math.imul(j, 3763189) ^ w.seed;
                function rnd() {
                    hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
                    return hash / 4294967296;
                }
                rnd();
                rnd();
                const x0 = (i + rnd()) * 10,
                    z0 = (j + rnd()) * 10;
                const shore = w.radius(z0) > 0 && Math.abs(Math.abs(x0 - w.channel(z0)) - w.radius(z0)) < 10;
                const grade = Math.hypot(
                    w.sample(x0 + 1, z0) - w.sample(x0, z0),
                    w.sample(x0, z0 + 1) - w.sample(x0, z0),
                );
                if (!shore && rnd() < (grade > 0.52 ? 0.13 : 0.56)) {
                    continue;
                }
                for (let k = 0; k < 25; k++) {
                    const x = x0 + (rnd() - 0.5) * rnd() * 14,
                        z = z0 + (rnd() - 0.5) * rnd() * 14;
                    const y = w.sample(x, z),
                        a = rnd() * 6.28,
                        s = (0.039 + 0.22 * rnd() ** 4) * (shore ? 2.0 : grade > 0.49 ? 2.25 : 1);
                    if (y <= w.waterAt(x, z) || w.journey.inside(x, z) || w.journey.distance(x, z) < 2.55) {
                        continue;
                    }
                    const dx = (w.ground(x + 0.2, z) - w.ground(x - 0.2, z)) / 0.4,
                        dz = (w.ground(x, z + 0.2) - w.ground(x, z - 0.2)) / 0.4;
                    if (Math.hypot(dx, dz) > 1.25) {
                        continue;
                    }
                    base.position.set(x, y - 0.08 * s, z);
                    base.rotation.set(0.22 - Math.atan(dz), a, 0.16 + Math.atan(dx), 'XZY');
                    base.scale.set(s, s * 0.57, s * 0.83);
                    base.updateMatrix();
                    batch.setMatrixAt(count, base.matrix);
                    const l = 0.104 + 0.13 * rnd();
                    color.setRGB(l * 1.02, l, l * 0.93);
                    batch.setColorAt(count, color);
                    base.position.set(x + s * 0.18, y + 0.009 + s * 0.18 * (dx + dz), z + s * 0.18);
                    base.rotation.set(-Math.atan(dz), 0, Math.atan(dx / Math.hypot(1, dz)), 'XYZ');
                    base.scale.setScalar(s * 1.8);
                    base.updateMatrix();
                    shadow.setMatrixAt(count++, base.matrix);
                }
            }
        }
        batch.count = shadow.count = count;
        batch.instanceMatrix.needsUpdate = shadow.instanceMatrix.needsUpdate = true;
        if (batch.instanceColor) {
            batch.instanceColor.needsUpdate = true;
        }
    }
    return {
        group,
        update,
        dispose() {
            batch.dispose();
            shadow.dispose();
            mat.dispose();
            shadow.material.dispose();
        },
    };
}
