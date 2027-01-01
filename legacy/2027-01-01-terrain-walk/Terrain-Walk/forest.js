import * as T from "three";
import { R, clamp } from "./terrain";
import { smooth, randomAt } from "./ecology";
import { treeGeometry } from "./trees";
const SIDE = 64;
function canopy(w, eco) {
  const cells = new Array(SIDE * SIDE);
  const key = (i, j) => j * SIDE + i;
  const cell = (n) => Math.floor((n + R) / 64);
  const lookouts = w.points.map((p, i) => {
    const dz = i === 2 ? 290 : -280;
    const a =
      Math.atan2(w.channel(p.z + dz) - p.x, -dz) +
      (i === 0 ? -0.12 : i === 1 ? -0.15 : 0);
    return { ...p, s: Math.sin(a), c: -Math.cos(a) };
  });
  function generate(i, j) {
    const trees = [];
    const x0 = i * 64 - R,
      z0 = j * 64 - R;
    for (let iz = 0; iz < 11; iz++) {
      for (let ix = 0; ix < 11; ix++) {
        const rnd = randomAt(w.seed ^ 903271, 11 * i + ix, 11 * j + iz);
        const x = x0 + ((ix + 0.18 + rnd() * 0.64) * 64) / 11,
          z = z0 + ((iz + 0.18 + rnd() * 0.64) * 64) / 11;
        const f = w.sample(x, z, eco.forest);
        if (
          rnd() > 0.91 * f + 0.008 ||
          w.journey.reserved(x, z) ||
          w.sample(x, z, eco.basalt) > 0.73
        )
          continue;
        const y = w.sample(x, z),
          h = w.waterAt(x, z);
        if (y < 2 || y < h + 1.0 || w.sample(x, z, eco.slope) > 0.87) continue;
        const d = Math.abs(x - w.channel(z)),
          edge = d - w.radius(z);
        if (w.radius(z) > 0 && edge < 3.4) continue;
        if (
          lookouts.some((p) => {
            const u = x - p.x,
              v = z - p.z,
              a = u * p.s + v * p.c,
              b = Math.abs(u * p.c - v * p.s);
            return (
              u * u + v * v < 58 ||
              (a > 0 && a < (p === lookouts[1] ? 112 : 45) && b < 3.7 + a * 0.2)
            );
          })
        )
          continue;
        const wet = w.sample(x, z, eco.wet);
        const fir =
          rnd() <
          clamp(
            0.15 +
              smooth(45, 183, y) * 0.8 +
              0.22 * (1 - wet) -
              0.68 * (1 - smooth(0, 38, edge)),
          );
        const size = (fir ? 8.8 : 5.7) * (1 + f * 0.36) * (0.67 + 0.61 * rnd());
        const sun = w.sample(x, z, eco.sun);
        const width = (0.76 + 0.41 * rnd()) * size;
        const value = (0.8 + 0.3 * rnd()) * (0.69 + 0.43 * sun);
        trees.push({
          x,
          z,
          y,
          kind: fir ? "fir" : "alder",
          variant: Math.floor(rnd() * 3),
          size,
          width,
          angle: rnd() * Math.PI * 2,
          value,
          red: 0.89 + 0.28 * rnd(),
          range: 0.78 + 0.4 * rnd(),
          radius: 0.245 + size * (fir ? 0.015 : 0.019),
        });
      }
    }
    return trees;
  }
  function query(x, z, r, visit) {
    const x0 = Math.max(0, cell(x - r)),
      x1 = Math.min(SIDE - 1, cell(x + r)),
      z0 = Math.max(0, cell(z - r)),
      z1 = Math.min(SIDE - 1, cell(z + r));
    for (let j = z0; j <= z1; j++)
      for (let i = x0; i <= x1; i++) {
        const trees = (cells[key(i, j)] ??= generate(i, j));
        for (const t of trees) {
          const dx = t.x - x,
            dz = t.z - z,
            d = dx * dx + dz * dz;
          if (d < r * r) visit(t, d);
        }
      }
  }
  return query;
}
function shadowTexture() {
  const size = 768,
    canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", { alpha: false });
  const tex = new T.CanvasTexture(canvas);
  tex.flipY = false;
  const origin = new T.Vector2();
  function draw(x, z, query) {
    origin.set(x, z);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, size, size);
    ctx.setTransform(
      size / 192,
      0,
      0,
      size / 192,
      size / 2 - (x * size) / 192,
      size / 2 - (z * size) / 192,
    );
    query(x, z, 162, (t) => {
      const s = t.size,
        r = t.width * (t.kind === "fir" ? 0.19 : 0.3);
      ctx.save();
      ctx.translate(t.x, t.z);
      ctx.rotate(0.67);
      ctx.fillStyle = "rgba(0,0,0,.2)";
      ctx.beginPath();
      ctx.ellipse(0, 0, r, r * 0.9, 0, 0, 7);
      ctx.fill();
      ctx.fillStyle = "rgba(0,0,0,.42)";
      ctx.fillRect(0, -0.14, s * 0.81, 0.28);
      ctx.beginPath();
      if (t.kind === "fir") {
        ctx.moveTo(s * 0.31, 0);
        for (let i = 0; i <= 10; i++)
          ctx.lineTo(
            s * (0.4 + i * 0.09),
            -r * (1 - i * 0.076) * (i % 2 ? 0.62 : 1),
          );
        ctx.lineTo(s * 1.49, 0);
        for (let i = 10; i >= 0; i--)
          ctx.lineTo(
            s * (0.4 + i * 0.09),
            r * (1 - i * 0.076) * (i % 2 ? 0.62 : 1),
          );
      } else {
        for (let i = 0; i <= 22; i++) {
          const a = (i * Math.PI) / 11,
            k = 1 + 0.17 * Math.sin(t.angle + 9 * a);
          ctx.lineTo(
            0.94 * s + Math.cos(a) * s * 0.51 * k,
            Math.sin(a) * r * k,
          );
        }
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    });
    tex.needsUpdate = true;
  }
  return { tex, origin, draw };
}
export function forest(w, eco, fog) {
  const query = canopy(w, eco),
    shadow = shadowTexture();
  const group = new T.Group(),
    clock = { value: 0 },
    player = { value: new T.Vector3() };
  const material = new T.ShaderMaterial({
    uniforms: { clock, player },
    vertexColors: true,
    vertexShader: `uniform float clock;uniform vec3 player;varying vec3 rgb;varying vec3 wp;
 void main(){
 vec3 base=instanceMatrix[3].xyz;
 vec4 off=instanceMatrix*vec4(position,1.);
 float d=length(base.xz-cameraPosition.xz);
 vec2 axis=player.xz-cameraPosition.xz;
 float t=dot(base.xz-cameraPosition.xz,axis)/max(.001,dot(axis,axis));
 float side=length(base.xz-cameraPosition.xz-axis*clamp(t,0.,1.));
 float width=length(instanceMatrix[0].xyz);
 float height=length(instanceMatrix[1].xyz);
 if(t<1.05 && d<20. && side<width*.36+.55 && base.y<max(cameraPosition.y,player.y)+2. && base.y+height>min(cameraPosition.y,player.y)){
  // Cut away the crown between eye and avatar, leave the base visible.
  float low=max(base.y,min(player.y+.46,cameraPosition.y-.2));
  off.y=min(off.y,low);
  off.xz=mix(base.xz,off.xz,1.-smoothstep(.04,.26,position.y));
 }
 off.xz+=vec2(.085,.04)*sin(base.x*.26+base.z*.4+clock*1.9)*position.y*position.y;
 wp=off.xyz;
 float light=dot(normalize(mat3(instanceMatrix)*normal),normalize(vec3(-.78,.64,-.59)));
 rgb=color*instanceColor*(.84+.41*light+.09*position.y);
 gl_Position=projectionMatrix*viewMatrix*off;
 }`,
    fragmentShader: `varying vec3 rgb;varying vec3 wp;${fog}
 void main(){gl_FragColor=vec4(air(rgb,wp-cameraPosition),1.);}`,
  });
  const pool = new Map(),
    mat = new T.Matrix4(),
    tint = new T.Color();
  for (const kind of ["alder", "fir"])
    for (let lod = 0; lod < 3; lod++)
      for (let n = 0; n < 3; n++) {
        const mesh = new T.InstancedMesh(
          treeGeometry(kind, n, lod),
          material,
          [280, 1500, 7300][lod],
        );
        mesh.count = 0;
        mesh.frustumCulled = false;
        mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
        mesh.setColorAt(0, tint);
        pool.set(kind + n + lod, mesh);
        group.add(mesh);
      }
  let bx = Infinity,
    bz = Infinity,
    viewAngle = Infinity;
  const forward = new T.Vector3();
  function update(p, time, camera) {
    clock.value = time;
    player.value.copy(p);
    if (
      Math.abs(shadow.origin.x - p.x) > 14 ||
      Math.abs(shadow.origin.y - p.z) > 14 ||
      !shadow.tex.version
    )
      shadow.draw(p.x, p.z, query);
    camera.getWorldDirection(forward);
    const dir = Math.atan2(forward.x, forward.z);
    if (Math.hypot(p.x - bx, p.z - bz) < 6 && Math.abs(dir - viewAngle) < 0.2)
      return;
    bx = p.x;
    bz = p.z;
    viewAngle = dir;
    const cos = Math.cos(dir),
      sin = Math.sin(dir);
    const limit = Math.cos(
      Math.atan(camera.aspect * Math.tan((camera.fov * Math.PI) / 360)) + 0.47,
    );
    for (const m of pool.values()) m.count = 0;
    query(p.x, p.z, 845, (t, d2) => {
      const d = Math.sqrt(d2);
      if (d > 64 && (t.x - p.x) * sin + (t.z - p.z) * cos < d * limit - 33)
        return;
      const r = d / t.range;
      if (r > 700) return;
      let lod = r < 40 ? 0 : r < 136 ? 1 : 2;
      const mesh = pool.get(t.kind + t.variant + lod);
      if (mesh.count >= mesh.instanceMatrix.count) return;
      const grow = 1 - smooth(530, 700, r);
      mat.makeRotationY(t.angle);
      const h = t.size * grow;
      mat.scale(tintScale.set(t.width * grow, h, t.width * grow));
      mat.setPosition(t.x, t.y - 0.12 - Math.max(0, d - 120) * 0.002, t.z);
      mesh.setMatrixAt(mesh.count, mat);
      mesh.setColorAt(
        mesh.count++,
        tint.setRGB(t.value * t.red, t.value, t.value * 0.98),
      );
    });
    for (const m of pool.values()) {
      m.visible = m.count > 0;
      if (!m.visible) continue;
      for (const a of [m.instanceMatrix, m.instanceColor]) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, m.count * a.itemSize);
        a.needsUpdate = true;
      }
    }
  }
  const tintScale = new T.Vector3();
  function resolve(p) {
    query(p.x, p.z, 1, (t, d2) => {
      if (d2 >= t.radius * t.radius) return;
      const d = Math.sqrt(d2);
      if (d < 0.0001) p.x += t.radius;
      else {
        p.x = t.x + ((p.x - t.x) * t.radius) / d;
        p.z = t.z + ((p.z - t.z) * t.radius) / d;
      }
    });
  }
  return {
    group,
    shadow,
    update,
    resolve,
    dispose() {
      for (const m of pool.values()) m.dispose();
      material.dispose();
      shadow.tex.dispose();
    },
  };
}
