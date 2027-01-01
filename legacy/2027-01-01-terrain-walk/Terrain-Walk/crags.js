import { noiseField, clamp } from "./terrain.js";
import { smooth } from "./ecology.js";
import * as T from "three";
const gauss = (t) => Math.exp(-t * t);
// The keep sits in the saddle between two broken spurs. The same local coordinates
// determine relief, the thinning forest and the direction of the rock strata.
export function makeMassif(w, castle) {
  const noise = noiseField(w.seed ^ 0x4ad36bf1);
  function contour(x, z) {
    const a = x - castle.x,
      b = z - castle.z;
    if (a < -460 || a > 630 || b < -582 || b > 495) return 0;
    const s = noise(x / 86, z / 95) * 44 + noise(x / 36, z / 33) * 16;
    const radius = Math.hypot((a - b * 0.13) * 1.04, b * 0.86);
    const inland = x - w.channel(z) - w.radius(z);
    return (1 - smooth(148, 355, radius + s)) * smooth(6, 49, inland);
  }
  function height(x, z, h) {
    const a = x - castle.x,
      b = z - castle.z;
    const f = noise(x * 0.017, z * 0.014),
      g = noise(x * 0.046, z * 0.034),
      j = noise(x * 0.095, z * 0.09);
    const crinkle = f * 22 + g * 8 + j * 2;
    const u = a + crinkle,
      v = b + noise(x * 0.009, z * 0.011) * 24;
    const base = castle.y;
    const ridge = (dx, dz, width, length, shear) =>
      gauss((u - dx + (v - dz) * shear) / width) * gauss((v - dz) / length);
    const peaks = Math.max(
      194 * ridge(-133, -103, 58, 121, -0.19),
      235 * ridge(171, -124, 98, 157, 0.52),
      148 * ridge(285, -38, 74, 195, -0.27),
      112 * ridge(-119, 64, 41, 98, 0.22),
      120 * ridge(124, 81, 63, 102, -0.45),
    );
    const promontory = base * (1 - smooth(110, 353, Math.hypot(u, v * 0.81)));
    const teeth = (0.7 + 0.35 * f + 0.2 * g + 0.12 * j) * peaks;
    const shelf = promontory + teeth + (6 * g + 4 * j + 7 * f);
    const shoulder =
      base - 15 + crinkle * 0.75 - Math.max(0, Math.hypot(a, b) - 117) * 0.66;
    const upper = Math.max(h, shelf, shoulder);
    const edge = Math.max(Math.abs(a) - 93, Math.abs(b) - 64);
    const inside = 1 - smooth(0, 29 + 8 * f, edge);
    const high = upper + (base - upper) * inside;
    return h + (high - h) * smooth(4, 55, x - w.channel(z) - w.radius(z));
  }
  return { contour, height };
}
// Fractured tilted slabs on the spurs, with smaller scree at their feet.
export function escarpment(w, fog) {
  const q = w.journey,
    c = q.castle;
  let r = w.seed ^ 0x882043;
  const rand = () => {
    r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
    return r / 4294967296;
  };
  const vertices = [],
    colors = [];
  const rocks = (q.rocks = []);
  function point(v, light, tint) {
    vertices.push(...v);
    colors.push(light * tint * 0.91, light * tint * 0.85, light * tint * 1.07);
  }
  function face(a, b, c, m) {
    const v = new T.Vector3(...b).sub(new T.Vector3(...a)),
      u = new T.Vector3(...c).sub(new T.Vector3(...a));
    const n = v.cross(u).normalize(),
      l = 0.32 + 0.16 * n.y - 0.14 * n.x - 0.055 * n.z;
    point(a, l, m);
    point(b, l, m);
    point(c, l, m);
  }
  function spire(x, y, z, r, h, lean) {
    const a = rand() * 6.28,
      k = 0.69 + rand() * 0.4;
    rocks.push({ x, z, radius: r * 0.92 + 0.28 });
    const rings = [[], [], []],
      tint = 0.74 + rand() * 0.34;
    for (let i = 0; i < 6; i++) {
      const phi = a + i * 1.047198,
        s = Math.sin(phi),
        t = Math.cos(phi),
        rad = r * (0.75 + 0.36 * rand());
      rings[0].push([
        x + t * rad * 1.35,
        y - Math.max(13, h * 1.25),
        z + s * rad * 1.35,
      ]);
      rings[1].push([
        x + t * rad + lean * h * 0.4,
        y + h * (0.52 + 0.2 * rand()),
        z + s * rad,
      ]);
      rings[2].push([
        x + t * rad * k * 0.5 + lean * h,
        y + h * (0.79 + 0.19 * rand() + t * 0.15),
        z + s * rad * k * 0.57,
      ]);
    }
    for (let i = 0; i < 6; i++) {
      const j = (i + 1) % 6;
      for (let l = 0; l < 2; l++) {
        const a = rings[l],
          b = rings[l + 1];
        face(a[i], b[i], a[j], tint);
        face(a[j], b[i], b[j], tint);
      }
      face(
        rings[2][j],
        rings[2][i],
        [x + lean * h, y + h * 1.04, z],
        tint * 1.12,
      );
    }
  }
  for (let i = 0; i < 420; i++) {
    const side = rand() < 0.5 ? -1 : 1;
    const z = c.z - 178 + rand() * 472,
      x = c.x + side * (33 + rand() * 212);
    const mask = q.massif.contour(x, z),
      h = w.ground(x, z);
    if (mask < 0.45 || h < 40 || q.inside(x, z, -6) || q.distance(x, z) < 26)
      continue;
    const strength = smooth(45, 195, h);
    const scale = (2 + rand() ** 2 * 14) * (0.31 + strength);
    const rise = scale * (1.45 + 1.9 * rand());
    for (let j = 0; j < 4; j++) {
      const xx = x + (rand() - 0.5) * scale * 1.65,
        zz = z + (rand() - 0.5) * scale;
      const size = scale * (0.47 + rand() * 0.5);
      if (
        q.distance(xx, zz) < size * 1.7 + 11 ||
        q.inside(xx, zz, -6) ||
        w.ground(xx, zz) < 24 ||
        xx < w.channel(zz) + w.radius(zz) + size * 1.7 + 4
      )
        continue;
      spire(
        xx,
        w.ground(xx, zz),
        zz,
        size,
        rise * (0.51 + rand() * 0.51),
        side * (0.07 + 0.15 * rand()),
      );
    }
  }
  // Rock wedges root the front curtain wall in the actual slope.
  for (const side of [-1, 1])
    for (let i = 0; i < 95; i++) {
      const x = c.x + side * (16 + rand() * 86),
        z = c.z + 54 + rand() * 34;
      const size = 2 + rand() * 6;
      spire(
        x,
        w.ground(x, z) - 2,
        z,
        size,
        size * (0.76 + rand() * 1.8),
        side * 0.18,
      );
    }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
  geo.setAttribute("color", new T.Float32BufferAttribute(colors, 3));
  return new T.Mesh(
    geo,
    new T.ShaderMaterial({
      side: T.DoubleSide,
      vertexColors: true,
      vertexShader: `varying vec3 rgb,wp;void main(){rgb=color;wp=position;gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);}`,
      fragmentShader: `varying vec3 rgb,wp;${fog}
 void main(){vec3 d=wp-cameraPosition;vec3 col=rgb+vec3(.026)*sin(.44*wp.y+.16*wp.x+.11*wp.z);gl_FragColor=vec4(air(col,d*.73),1.);}`,
    }),
  );
}
