import * as T from "three";

const { sin, cos, PI } = Math;
const TAU = PI * 2;
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

// Sculpt in a shared bind pose facing -Z. All pieces fixed to one joint are
// baked together, then that joint is instanced across every visible herd.
function sculpture() {
  const parts = [];
  function part(name, x, y, z, side = 0, front = 0) {
    const p = { name, x, y, z, side, front, positions: [], colors: [] };
    parts.push(p);
    return p;
  }
  const v = new T.Vector3();
  function add(p, geo, color, x, y, z, rotation) {
    if (rotation) geo.applyQuaternion(rotation);
    const a = geo.getAttribute("position");
    const c = new T.Color(color);
    for (let i = 0; i < (geo.index?.count ?? a.count); i++) {
      v.fromBufferAttribute(a, geo.index ? geo.index.getX(i) : i);
      p.positions.push(x + v.x - p.x, y + v.y - p.y, z + v.z - p.z);
      p.colors.push(c.r, c.g, c.b);
    }
    geo.dispose();
  }
  function turn(rx, ry, rz) {
    return new T.Quaternion().setFromEuler(new T.Euler(rx, ry, rz));
  }
  function mass(p, c, x, y, z, w, h, d, rx = 0, ry = 0, rz = 0, round = false) {
    const g = round
      ? new T.IcosahedronGeometry(1, 1)
      : new T.DodecahedronGeometry(1, 0);
    add(p, g.scale(w, h, d), c, x, y, z, turn(rx, ry, rz));
  }
  function box(p, c, x, y, z, w, h, d, rx = 0, ry = 0, rz = 0) {
    add(p, new T.BoxGeometry(w, h, d), c, x, y, z, turn(rx, ry, rz));
  }
  function rod(p, c, from, to, r1, r2 = r1, sides = 7) {
    const a = new T.Vector3(...from),
      b = new T.Vector3(...to),
      dir = b.clone().sub(a);
    const g = new T.CylinderGeometry(r2, r1, dir.length(), sides);
    const q = new T.Quaternion().setFromUnitVectors(
      new T.Vector3(0, 1, 0),
      dir.normalize(),
    );
    const m = a.lerp(b, 0.5);
    add(p, g, c, m.x, m.y, m.z, q);
  }
  function finish() {
    for (const p of parts) {
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.Float32BufferAttribute(p.positions, 3));
      g.setAttribute("color", new T.Float32BufferAttribute(p.colors, 3));
      g.computeVertexNormals();
      p.geometry = g;
      delete p.positions;
      delete p.colors;
    }
    return parts;
  }
  return { part, mass, box, rod, finish };
}

function wolf() {
  const { part, mass, box, rod, finish } = sculpture();
  const coat = 0x768390,
    slate = 0x45505e,
    black = 0x252a35,
    buff = 0xdacfb6,
    white = 0xeee5cf;
  const body = part("body", 0, 1.3, 0);
  mass(body, coat, 0, 1.23, 0.08, 0.43, 0.48, 1.02, 0.04, 0, 0, true);
  mass(body, slate, 0, 1.47, 0.04, 0.37, 0.28, 1.04);
  mass(body, coat, 0, 1.29, 0.73, 0.43, 0.45, 0.48);
  mass(body, slate, 0, 1.55, -0.59, 0.55, 0.56, 0.67, -0.35, 0, 0, true);
  mass(body, buff, 0, 1.32, -0.79, 0.395, 0.61, 0.395, -0.26);
  for (let i = 0; i < 5; i++) {
    const y = 1.99 - i * 0.064,
      z = -0.81 + i * 0.18;
    rod(
      body,
      i % 2 === 0 ? slate : coat,
      [0, y - 0.13, z],
      [0, y + 0.08, z + 0.32],
      0.21,
      0,
      5,
    );
  }
  const skull = part("head", 0, 1.72, -0.83);
  mass(skull, coat, 0, 1.82, -1.04, 0.45, 0.45, 0.49, 0.04, 0, 0, true);
  mass(skull, slate, 0, 2.035, -1.08, 0.32, 0.25, 0.4);
  mass(skull, buff, 0, 1.58, -1.38, 0.255, 0.14, 0.42, 0.15);
  mass(skull, black, 0, 1.61, -1.49, 0.24, 0.058, 0.31, 0.1);
  mass(skull, white, 0, 1.708, -1.42, 0.26, 0.148, 0.42, 0.1);
  mass(skull, coat, 0, 1.777, -1.44, 0.174, 0.116, 0.32, 0.15);
  mass(skull, black, 0, 1.716, -1.77, 0.17, 0.109, 0.145, 0.08);
  const tail = part("tail", 0, 1.43, 0.96);
  rod(tail, slate, [0, 1.43, 0.94], [0, 1.12, 1.51], 0.152, 0.228);
  rod(tail, coat, [0, 1.12, 1.49], [0, 0.85, 1.91], 0.235, 0.17);
  rod(tail, white, [0, 0.85, 1.9], [0, 0.84, 2.22], 0.173, 0.01);
  for (const s of [-1, 1]) {
    rod(
      skull,
      slate,
      [s * 0.253, 2.02, -1.01],
      [s * 0.407, 2.56, -0.93],
      0.207,
      0.004,
      4,
    );
    rod(
      skull,
      0x9e7d75,
      [s * 0.27, 2.13, -1.118],
      [s * 0.38, 2.44, -0.998],
      0.11,
      0,
      4,
    );
    rod(
      skull,
      buff,
      [s * 0.236, 1.79, -1.21],
      [s * 0.492, 1.548, -0.906],
      0.183,
      0,
      5,
    );
    box(
      skull,
      black,
      s * 0.218,
      1.916,
      -1.403,
      0.197,
      0.091,
      0.062,
      0.05,
      -s * 0.46,
      s * 0.23,
    );
    box(
      skull,
      0xffb23e,
      s * 0.222,
      1.91,
      -1.437,
      0.112,
      0.042,
      0.03,
      0,
      -s * 0.46,
      s * 0.23,
    );
    rod(
      skull,
      white,
      [s * 0.179, 1.64, -1.628],
      [s * 0.192, 1.508, -1.605],
      0.033,
      0,
      4,
    );
    for (let i = 0; i < 3; i++) {
      rod(
        body,
        i === 2 ? buff : coat,
        [s * 0.37, 1.74 - i * 0.18, -0.7],
        [s * 0.54, 1.55 - i * 0.23, -0.23],
        0.168,
        0,
        5,
      );
    }
    for (const f of [1, -1]) {
      const x = s * 0.29,
        z = f === 1 ? -0.63 : 0.7;
      const leg = part("leg", x, 1.24, z, s, f);
      const knee = z + (f === 1 ? 0.064 : -0.147),
        heel = z + (f === 1 ? 0.064 : 0.12);
      mass(
        leg,
        f === 1 ? slate : coat,
        x,
        1.015,
        z,
        0.209,
        0.416,
        0.259,
        f === 1 ? -0.12 : 0.35,
      );
      rod(leg, coat, [x, 1.11, z], [x, 0.65, knee], 0.158, 0.108);
      rod(leg, slate, [x, 0.68, knee], [x, 0.393, heel], 0.115, 0.085);
      rod(leg, buff, [x, 0.41, heel], [x, 0.105, z], 0.086, 0.083);
      mass(leg, white, x, 0.105, z - 0.07, 0.131, 0.127, 0.208);
    }
  }
  return finish();
}
function challenger() {
  const { part, mass, box, rod, finish } = sculpture();
  const iron = 0x424761,
    steel = 0x78839b,
    shadow = 0x212435,
    black = 0x151423;
  const leather = 0x422939,
    copper = 0xc28148,
    gold = 0xf3be68,
    scarlet = 0xa62b38,
    wine = 0x581f36;
  const body = part("body", 0, 1.18, 0);
  rod(body, shadow, [0, 0.83, 0], [0, 1.31, 0], 0.424, 0.282, 9);
  rod(body, iron, [0, 1.15, 0], [0, 1.82, 0], 0.303, 0.495, 8);
  mass(body, steel, 0, 1.61, -0.183, 0.445, 0.368, 0.246);
  rod(body, leather, [0, 1.116, 0], [0, 1.25, 0], 0.367, 0.357, 10);
  box(body, copper, 0, 1.175, -0.351, 0.23, 0.153, 0.052);
  box(body, black, 0, 1.175, -0.385, 0.125, 0.077, 0.034);
  box(body, scarlet, 0, 0.91, -0.389, 0.296, 0.51, 0.061, 0.095);
  box(body, gold, 0, 0.785, -0.454, 0.088, 0.088, 0.014, 0, 0, 0.785);
  box(body, gold, 0, 1.622, -0.426, 0.22, 0.22, 0.04, 0, 0, 0.785);
  box(body, scarlet, 0, 1.622, -0.455, 0.135, 0.135, 0.039, 0, 0, 0.785);
  rod(body, scarlet, [0, 1.81, 0], [0, 1.995, 0], 0.39, 0.332, 10);
  const cloak = part("cloak", 0, 1.898, 0.33);
  for (let i = -3; i <= 3; i++) {
    const height = 1.37 - 0.036 * i * i + (i % 2) * 0.103;
    box(
      cloak,
      i % 2 ? wine : scarlet,
      i * 0.136,
      1.87 - height / 2,
      0.491,
      0.164,
      height,
      0.066,
      -0.287,
      0,
      i * 0.051,
    );
  }
  const head = part("head", 0, 1.94, 0);
  mass(head, iron, 0, 2.23, 0, 0.333, 0.395, 0.331, 0.05, 0, 0, true);
  mass(head, black, 0, 2.217, -0.21, 0.28, 0.227, 0.174);
  box(head, 0xff5630, 0, 2.24, -0.38, 0.317, 0.044, 0.03);
  box(head, copper, 0, 2.24, -0.404, 0.052, 0.391, 0.057);
  box(head, steel, 0, 2.32, -0.339, 0.596, 0.088, 0.132);
  for (let i = 0; i < 6; i++) {
    const a = i * 0.459;
    mass(
      head,
      i % 2 === 0 ? scarlet : wine,
      0,
      2.39 + 0.354 * cos(a),
      0.156 + 0.412 * sin(a),
      0.097,
      0.223,
      0.141,
      a,
    );
  }
  for (const s of [-1, 1]) {
    rod(
      head,
      copper,
      [s * 0.252, 2.34, 0.01],
      [s * 0.447, 2.62, 0.076],
      0.105,
      0.065,
    );
    rod(
      head,
      gold,
      [s * 0.447, 2.62, 0.076],
      [s * 0.48, 2.797, 0.083],
      0.067,
      0,
    );
    const arm = part("arm", s * 0.48, 1.815, 0, s);
    rod(
      arm,
      shadow,
      [s * 0.499, 1.81, 0],
      [s * 0.645, 1.033, -0.228],
      0.143,
      0.108,
    );
    mass(arm, copper, s * 0.523, 1.785, 0, 0.309, 0.199, 0.356);
    mass(arm, iron, s * 0.508, 1.853, 0, 0.279, 0.221, 0.339);
    rod(
      arm,
      steel,
      [s * 0.59, 1.405, -0.107],
      [s * 0.648, 1.099, -0.221],
      0.184,
      0.134,
    );
    mass(arm, leather, s * 0.645, 1.035, -0.253, 0.167, 0.163, 0.156);
    const leg = part("leg", s * 0.212, 1.068, 0, s);
    rod(
      leg,
      leather,
      [s * 0.212, 1.056, 0],
      [s * 0.226, 0.59, -0.052],
      0.18,
      0.139,
    );
    rod(
      leg,
      iron,
      [s * 0.226, 0.585, -0.052],
      [s * 0.218, 0.151, 0],
      0.171,
      0.113,
      6,
    );
    mass(leg, steel, s * 0.226, 0.603, -0.133, 0.183, 0.186, 0.139);
    mass(leg, shadow, s * 0.218, 0.148, -0.096, 0.181, 0.169, 0.29);
    box(leg, black, s * 0.218, 0.055, -0.096, 0.299, 0.111, 0.452);
    if (s === 1) {
      // Carved shield with a boss and brass rim.
      for (const [r, z, c] of [
        [0.56, -0.43, copper],
        [0.49, -0.47, iron],
        [0.392, -0.507, wine],
        [0.194, -0.567, gold],
      ])
        rod(
          arm,
          c,
          [0.696, 1.285, z + 0.069],
          [0.696, 1.285, z - 0.067],
          r,
          r,
          10,
        );
      for (let i = 0; i < 8; i++)
        mass(
          arm,
          gold,
          0.696 + 0.44 * sin((i * PI) / 4),
          1.285 + 0.44 * cos((i * PI) / 4),
          -0.548,
          0.03,
          0.03,
          0.026,
        );
    } else {
      // Point the sword down and slightly out from the gait.
      rod(arm, leather, [-0.64, 1.2, 0.032], [-0.65, 0.92, -0.48], 0.054);
      mass(arm, gold, -0.64, 1.2, 0.032, 0.081, 0.081, 0.081);
      box(arm, copper, -0.65, 0.92, -0.48, 0.635, 0.071, 0.107, -0.46);
      rod(
        arm,
        steel,
        [-0.65, 0.918, -0.47],
        [-0.852, 0.356, -1.634],
        0.139,
        0.092,
        4,
      );
      rod(
        arm,
        0xd6e0e6,
        [-0.852, 0.356, -1.634],
        [-0.9, 0.219, -1.923],
        0.095,
        0,
        4,
      );
    }
  }
  return finish();
}
function ember() {
  const { part, mass, box, rod, finish } = sculpture();
  const coal = 0x2d2431,
    basalt = 0x443944,
    edge = 0x685159,
    hot = 0xff5614;
  const body = part("body", 0, 1.49, 0);
  mass(body, coal, 0, 1.41, 0, 0.86, 0.56, 0.576);
  mass(body, hot, 0, 2.12, 0, 0.91, 0.87, 0.624);
  mass(body, basalt, 0, 2.483, 0.045, 1.16, 0.67, 0.77, -0.12, 0.1, 0.1);
  mass(body, coal, 0, 1.862, -0.06, 0.849, 0.46, 0.621, 0.125, 0.2, -0.11);
  mass(body, hot, 0, 2.296, -0.66, 0.485, 0.507, 0.191);
  mass(body, 0xffc232, 0, 2.297, -0.808, 0.28, 0.311, 0.089);
  for (let i = 0; i < 7; i++) {
    const a = (i * TAU) / 7;
    mass(
      body,
      i % 2 === 0 ? edge : basalt,
      0.51 * sin(a),
      2.28 + 0.533 * cos(a),
      -0.594,
      0.317,
      0.228,
      0.287,
      0.16,
      0,
      a,
    );
  }
  const head = part("head", 0, 2.884, -0.239);
  mass(head, coal, 0, 3.085, -0.291, 0.553, 0.475, 0.5);
  mass(head, edge, 0, 3.363, -0.289, 0.596, 0.269, 0.51, 0.11);
  mass(head, basalt, 0, 2.919, -0.577, 0.416, 0.205, 0.232);
  for (const s of [-1, 1]) {
    box(
      head,
      0xffb831,
      s * 0.212,
      3.137,
      -0.747,
      0.26,
      0.097,
      0.102,
      0,
      -s * 0.29,
      s * 0.29,
    );
    mass(
      head,
      basalt,
      s * 0.283,
      3.294,
      -0.673,
      0.328,
      0.117,
      0.177,
      0.12,
      0,
      s * 0.29,
    );
    const arm = part("arm", s * 1.106, 2.573, 0, s);
    mass(
      arm,
      edge,
      s * 1.11,
      2.665,
      0.012,
      0.628,
      0.594,
      0.62,
      0.15,
      -s * 0.1,
      0.082,
    );
    mass(arm, hot, s * 1.29, 2.189, 0.023, 0.361, 0.353, 0.348);
    mass(arm, coal, s * 1.4, 1.924, 0, 0.402, 0.362, 0.442, 0, s * 0.27);
    mass(arm, basalt, s * 1.48, 1.511, -0.205, 0.47, 0.565, 0.516, 0.26);
    mass(arm, hot, s * 1.45, 1.079, -0.365, 0.38, 0.322, 0.366);
    mass(arm, coal, s * 1.469, 0.932, -0.404, 0.485, 0.425, 0.495, 0.25);
    for (let i = 0; i < 3; i++) {
      const x = s * (0.885 + 0.267 * i);
      rod(
        arm,
        i === 1 ? coal : basalt,
        [x, 2.935, 0.016],
        [x + s * 0.135, 3.63 - i * 0.211, 0.174],
        0.186,
        0.028,
        5,
      );
      mass(arm, edge, s * (1.25 + i * 0.219), 0.851, -0.736, 0.131, 0.226, 0.2);
    }
    const leg = part("leg", s * 0.509, 1.39, 0, s);
    mass(leg, basalt, s * 0.528, 1.137, 0.018, 0.438, 0.501, 0.407);
    mass(leg, hot, s * 0.556, 0.839, 0, 0.357, 0.295, 0.335);
    mass(
      leg,
      coal,
      s * 0.559,
      0.633,
      -0.066,
      0.413,
      0.396,
      0.409,
      0.1,
      0,
      s * 0.2,
    );
    mass(leg, basalt, s * 0.579, 0.239, -0.187, 0.5, 0.301, 0.639, 0.03);
  }
  return finish();
}

// The loop lies wholly inside the clearing. Fit it to the dry ground once so
// approach direction and frame rate cannot change the placement of a pack.
function patrol(w, site) {
  const { x, z } = site;
  for (let radius = 5.75; radius >= 2.75; radius -= 0.5) {
    let clear = true;
    for (let i = 0; i < 48 && clear; i++) {
      const a = (i * TAU) / 48;
      for (const r of [radius - 1.4, radius, radius + 1.4]) {
        const u = x + r * sin(a),
          v = z + r * cos(a);
        if (w.ground(u, v) <= w.waterAt(u, v) + 0.09) {
          clear = false;
          break;
        }
      }
    }
    if (clear) return radius;
  }
  return 0;
}

export function createWildlife(w, sites) {
  const group = new T.Group();
  group.name = "Hunting grounds";
  const stone = new T.MeshStandardMaterial({
    flatShading: true,
    vertexColors: true,
    roughness: 0.84,
  });
  const umbra = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
    vertexShader: `varying vec2 coord;
      void main(){coord=uv*2.-1.;gl_Position=projectionMatrix*viewMatrix*instanceMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec2 coord;
      void main(){gl_FragColor=vec4(.08,.075,.125,.49*(1.-smoothstep(.015,1.,dot(coord,coord))));}`,
  });
  const specs = {
    wolf: [wolf, 1.2, 0.99],
    challenger: [challenger, 0.79, 1.05],
    ember: [ember, 0.58, 1.02],
  };
  const sets = [];
  for (const [kind, [sculpt, pace, scale]] of Object.entries(specs)) {
    const packs = sites
      .filter((site) => site.kind === kind)
      .map((site) => ({
        ...site,
        radius: patrol(w, site),
        phase:
          (TAU *
            ((Math.imul(site.x | 0, 139541) ^
              Math.imul(site.z | 0, 973443) ^
              w.seed) >>>
              0)) /
          4294967296,
      }));
    if (!packs.length) continue;
    const joints = sculpt();
    const foot = new T.PlaneGeometry(2, 2);
    foot.rotateX(-Math.PI / 2);
    joints.push({ name: "shadow", geometry: foot });
    for (const joint of joints) {
      const mesh = new T.InstancedMesh(
        joint.geometry,
        joint.name === "shadow" ? umbra : stone,
        packs.length * 3,
      );
      mesh.count = 0;
      mesh.name = kind + " " + joint.name;
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
      mesh.frustumCulled = false;
      joint.mesh = mesh;
      group.add(mesh);
    }
    sets.push({ kind, pace, scale, joints, packs });
  }
  const local = new T.Object3D(),
    frame = new T.Object3D();
  const axis = new T.Vector3();
  function update(p, time) {
    for (const { kind, pace, scale, joints, packs } of sets) {
      let count = 0;
      const dog = kind === "wolf",
        rock = kind === "ember";
      for (const pack of packs) {
        const distance = Math.hypot(p.x - pack.x, p.z - pack.z);
        if (distance > 205) continue;
        const fade = clamp((205 - distance) / 16, 0, 1);
        const phase = pack.phase + (time * pace) / 5.75;
        for (let q = 0; q < 3; q++) {
          const t = phase + (q * TAU) / 3;
          const r = pack.radius ? pack.radius + 0.49 * sin(t * 2.1 + q) : 2.6;
          const a = pack.radius
            ? t + 0.32 * sin(2.8 * t)
            : pack.phase + (q * TAU) / 3;
          const x = pack.x + sin(a) * r,
            z = pack.z + cos(a) * r;
          const y = w.ground(x, z);
          if (y <= w.waterAt(x, z) + 0.045) continue;
          const size = scale * (q === 0 ? 1.09 : q === 1 ? 0.92 : 0.99) * fade;
          const angle = pack.radius
            ? a - PI / 2 + Math.atan(0.178 * cos(t * 2.1 + q))
            : a + PI;
          const gx = w.ground(x + 0.5, z) - w.ground(x - 0.5, z),
            gz = w.ground(x, z + 0.5) - w.ground(x, z - 0.5);
          const up = clamp(-gx * sin(angle) - gz * cos(angle), -0.43, 0.43);
          const cadence = pack.radius ? 0.56 + 0.44 * cos(2.8 * t) : 0;
          const cycle = 5.75 * a * (dog ? 4.7 : rock ? 3.45 : 5.15);
          const stride = sin(cycle) * cadence;
          const breath = sin(time * 1.67 + q * 1.95 + pack.phase);
          const bob = 0.031 * breath - 0.042 * cadence * cos(2 * cycle);
          frame.position.set(x, y, z);
          frame.rotation.set(0, angle, 0);
          frame.scale.setScalar(size);
          frame.updateMatrix();
          for (const j of joints) {
            if (j.name === "shadow") {
              const span = dog ? 0.87 : rock ? 1.97 : 0.95;
              local.position.set(x, y + 0.036, z);
              axis.set(-gx, 1, -gz).normalize();
              local.quaternion.setFromUnitVectors(T.Object3D.DEFAULT_UP, axis);
              local.rotateY(angle);
              local.scale.set(span * size, 1, (dog ? 2.1 : span) * size);
              local.updateMatrix();
              j.mesh.setMatrixAt(count, local.matrix);
              continue;
            }
            let rx = 0,
              ry = 0,
              rz = 0;
            let offset = bob - (dog ? j.z * up : 0);
            if (j.name === "leg") {
              const s = dog ? j.front * j.side : j.side;
              rx = s * stride * (dog ? 0.225 : rock ? 0.13 : 0.204);
              const lift = Math.max(0, s * cos(cycle)) * 0.115 * cadence;
              const fx = size * j.x,
                fz = size * (j.z - j.y * sin(rx));
              offset =
                (w.ground(
                  x + cos(angle) * fx + sin(angle) * fz,
                  z - sin(angle) * fx + cos(angle) * fz,
                ) -
                  y) /
                  size +
                lift -
                j.y * (1 - cos(rx));
            } else if (j.name === "head") {
              rx =
                (dog ? 0.11 * breath + up : 0) +
                0.045 * cadence * sin(cycle * 2);
              ry = 0.36 * sin(t * 3.4 + time * 0.47) * (1 - 0.67 * cadence);
            } else if (j.name === "tail") {
              ry = 0.285 * sin(time * 2.33 + t);
              rx = 0.108 * breath + up;
            } else if (j.name === "arm") {
              rx = -j.side * stride * (rock ? 0.1 : 0.118);
              rz = j.side * (rock ? 0.08 : 0.03) * breath;
            } else if (j.name === "cloak") {
              rx = -0.12 * cadence + 0.06 * breath;
              ry = 0.09 * sin(time * 2.75 + t);
            } else {
              rx = dog ? up : 0.025 * breath;
              ry = 0.069 * stride;
              rz = (rock ? 0.064 : 0.025) * stride;
            }
            local.position.set(j.x, j.y + offset, j.z);
            local.rotation.set(rx, ry, rz);
            local.scale.setScalar(1);
            local.updateMatrix();
            local.matrix.premultiply(frame.matrix);
            j.mesh.setMatrixAt(count, local.matrix);
          }
          count++;
        }
      }
      for (const j of joints) {
        j.mesh.count = count;
        j.mesh.visible = count > 0;
        if (count) j.mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }
  function dispose() {
    for (const mesh of group.children) {
      mesh.dispose();
      mesh.geometry.dispose();
    }
    stone.dispose();
    umbra.dispose();
  }
  return { group, update, dispose };
}
