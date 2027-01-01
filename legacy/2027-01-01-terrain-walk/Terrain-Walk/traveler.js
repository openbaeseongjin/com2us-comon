import * as THREE from "three";

// Dimensions in metres. The traveler's nose points towards -Z. Bake the cloth,
// leatherwork and hardware together per joint so the model needs no skin texture.
export function createTraveler() {
  const root = new THREE.Group();
  root.name = "Ridge surveyor";
  const cloth = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.91,
    flatShading: true,
  });
  const caches = new Map();
  const joint = (parent, x, y, z) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  };
  function shape(
    g,
    geometry,
    hue,
    x = 0,
    y = 0,
    z = 0,
    rx = 0,
    ry = 0,
    rz = 0,
  ) {
    if (!caches.has(g)) caches.set(g, { p: [], c: [] });
    const { p, c } = caches.get(g);
    const m = new THREE.Matrix4().makeRotationFromEuler(
      new THREE.Euler(rx, ry, rz),
    );
    m.setPosition(x, y, z);
    geometry.applyMatrix4(m);
    const attr = geometry.getAttribute("position");
    const color = new THREE.Color(hue);
    for (let i = 0; i < (geometry.index?.count ?? attr.count); i++) {
      const j = geometry.index ? geometry.index.getX(i) : i;
      p.push(attr.getX(j), attr.getY(j), attr.getZ(j));
      c.push(color.r, color.g, color.b);
    }
    geometry.dispose();
  }
  // Stacked irregular elliptical sections. Each section stores y, half-width,
  // half-depth and fore/aft offset. Fold the hem on alternate vertices.
  function loft(g, hue, rings, count = 10, folds = 0) {
    const positions = [],
      indices = [];
    for (let r = 0; r < rings.length; r++) {
      const [y, w, d, z = 0] = rings[r];
      for (let j = 0; j < count; j++) {
        const a = (2 * Math.PI * j) / count;
        const f = 1 + folds * (j % 2 ? -1 : 1) * (1 - r / rings.length);
        positions.push(w * Math.sin(a) * f, y, z + d * Math.cos(a) * f);
        if (!r) continue;
        const i = (r - 1) * count + j,
          next = (r - 1) * count + ((j + 1) % count);
        indices.push(i, next, next + count, i, next + count, i + count);
      }
    }
    const top = (rings.length - 1) * count;
    for (let j = 1; j < count - 1; j++)
      indices.push(0, j + 1, j, top, top + j, top + j + 1);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positions, 3),
    );
    geo.setIndex(indices);
    shape(g, geo, hue);
  }
  const ball = (g, c, x, y, z, w, h, d, rx = 0, rz = 0) =>
    shape(
      g,
      new THREE.IcosahedronGeometry(1, 1).scale(w, h, d),
      c,
      x,
      y,
      z,
      rx,
      0,
      rz,
    );
  const box = (g, c, x, y, z, w, h, d, rx = 0, rz = 0) =>
    shape(g, new THREE.BoxGeometry(w, h, d), c, x, y, z, rx, 0, rz);
  const roll = (g, c, x, y, z, length, radius) =>
    shape(
      g,
      new THREE.CylinderGeometry(radius, radius, length, 12),
      c,
      x,
      y,
      z,
      0,
      0,
      Math.PI / 2,
    );
  const rust = 0xba4924,
    ember = 0xdc6229,
    shadow = 0x792c21,
    trim = 0xf2af59,
    pants = 0x283446,
    boot = 0x352830,
    sole = 0x1d2029,
    leather = 0x613a29,
    tan = 0x925537,
    brass = 0xe9b368,
    slate = 0x365354,
    linen = 0xd5c4a3;
  const hips = joint(root, 0, 0.87, 0),
    spine = joint(hips, 0, 0.025, 0),
    hood = joint(spine, 0, 0.575, -0.032);
  const cape = joint(spine, 0, 0.39, 0.116),
    pack = joint(spine, 0, 0.32, 0.185);
  loft(hips, pants, [
    [-0.098, 0.161, 0.115],
    [0, 0.196, 0.139],
    [0.15, 0.157, 0.12],
  ]);
  loft(spine, 0x554038, [
    [-0.09, 0.213, 0.159],
    [0.15, 0.17, 0.134],
    [0.38, 0.225, 0.147],
    [0.48, 0.203, 0.12],
    [0.55, 0.08, 0.095],
  ]);
  loft(spine, 0x34262a, [
    [0.047, 0.205, 0.154],
    [0.115, 0.19, 0.147],
  ]);
  box(spine, brass, 0, 0.082, -0.152, 0.077, 0.053, 0.01);
  box(spine, leather, 0, 0.081, -0.159, 0.052, 0.031, 0.01);
  // Flared cape with a woven border, pivoting at the shoulder blades.
  loft(
    cape,
    shadow,
    [
      [-0.56, 0.254, 0.063, 0.072],
      [-0.45, 0.252, 0.068, 0.061],
      [-0.22, 0.185, 0.054, 0.015],
      [0.03, 0.208, 0.045],
    ],
    16,
    0.082,
  );
  loft(
    cape,
    rust,
    [
      [-0.546, 0.261, 0.068, 0.08],
      [-0.405, 0.244, 0.077, 0.057],
      [-0.24, 0.2, 0.067, 0.02],
      [0.046, 0.226, 0.052],
    ],
    16,
    0.085,
  );
  loft(
    cape,
    trim,
    [
      [-0.52, 0.263, 0.072, 0.08],
      [-0.507, 0.262, 0.073, 0.078],
    ],
    16,
    0.075,
  );
  loft(spine, rust, [
    [0.052, 0.199, 0.153],
    [0.21, 0.19, 0.153],
    [0.44, 0.239, 0.17],
    [0.52, 0.188, 0.13],
  ]);
  loft(
    spine,
    shadow,
    [
      [0.327, 0.295, 0.177],
      [0.36, 0.298, 0.18],
      [0.495, 0.241, 0.149],
      [0.54, 0.15, 0.148],
    ],
    16,
    0.045,
  );
  loft(
    spine,
    ember,
    [
      [0.356, 0.306, 0.185],
      [0.407, 0.294, 0.184],
      [0.49, 0.246, 0.154],
      [0.558, 0.146, 0.149],
    ],
    16,
    0.045,
  );
  loft(
    spine,
    trim,
    [
      [0.355, 0.302, 0.186],
      [0.37, 0.302, 0.188],
    ],
    16,
    0.042,
  );
  // Hood, shadowed face, and scarf. The seam on the back breaks up the dome.
  loft(
    hood,
    rust,
    [
      [-0.061, 0.154, 0.156, 0.022],
      [0.054, 0.177, 0.179, 0.034],
      [0.2, 0.166, 0.168, 0.017],
      [0.292, 0.114, 0.136, 0.027],
      [0.327, 0.048, 0.079, 0.042],
    ],
    12,
  );
  loft(
    hood,
    ember,
    [
      [0.038, 0.174, 0.174, 0.018],
      [0.179, 0.171, 0.181, 0.001],
      [0.259, 0.148, 0.16, 0.007],
      [0.322, 0.078, 0.11, 0.038],
      [0.334, 0.026, 0.068, 0.043],
    ],
    12,
  );
  ball(hood, shadow, 0, 0.123, -0.12, 0.148, 0.156, 0.081);
  ball(hood, 0x49323a, 0, 0.126, -0.144, 0.129, 0.132, 0.067);
  ball(hood, 0xc28560, 0, 0.098, -0.16, 0.102, 0.1, 0.056);
  for (const s of [-1, 1]) {
    ball(hood, 0x35252b, s * 0.042, 0.115, -0.212, 0.011, 0.015, 0.008);
    box(
      hood,
      0x472d2b,
      s * 0.045,
      0.135,
      -0.211,
      0.043,
      0.009,
      0.008,
      0,
      s * 0.13,
    );
  }
  ball(hood, 0xd99970, 0, 0.09, -0.212, 0.017, 0.019, 0.013);
  ball(hood, shadow, 0, 0.001, -0.024, 0.193, 0.099, 0.216, -0.12);
  ball(hood, 0xf18536, 0, -0.008, -0.046, 0.195, 0.065, 0.202, 0.09, 0.12);
  // A field pack: dark gusset, weathered flap, brass catches, rolled canvas.
  box(pack, 0x40292a, 0, -0.007, 0.034, 0.343, 0.33, 0.144);
  box(pack, leather, 0, -0.012, 0.083, 0.318, 0.317, 0.11);
  box(pack, tan, 0, 0.064, 0.135, 0.34, 0.131, 0.033, 0.08);
  box(pack, 0x77432b, 0, -0.031, 0.153, 0.317, 0.018, 0.012);
  box(pack, brass, 0, 0.043, 0.156, 0.046, 0.046, 0.009, 0, Math.PI / 4);
  box(pack, leather, 0, 0.043, 0.163, 0.018, 0.018, 0.009, 0, Math.PI / 4);
  roll(pack, slate, 0, -0.201, 0.057, 0.469, 0.073);
  for (const s of [-1, 1]) {
    const a = s * 0.102;
    box(
      spine,
      leather,
      s * 0.143,
      0.365,
      -0.14,
      0.041,
      0.298,
      0.037,
      0.01,
      s * 0.11,
    );
    box(pack, 0x40292a, a, -0.006, 0.157, 0.037, 0.326, 0.014);
    box(pack, brass, a, -0.052, 0.171, 0.054, 0.044, 0.014);
    box(pack, leather, a, -0.053, 0.181, 0.033, 0.026, 0.007);
    roll(pack, 0x243d40, s * 0.235, -0.201, 0.057, 0.007, 0.068);
    roll(pack, 0x5a7973, s * 0.24, -0.201, 0.057, 0.008, 0.049);
    roll(pack, leather, a, -0.201, 0.057, 0.04, 0.079);
    roll(pack, linen, s * 0.191, -0.201, 0.057, 0.009, 0.075);
  }
  const limbs = [-1, 1].map((s) => {
    const thigh = joint(hips, s * 0.103, 0, 0),
      shin = joint(thigh, 0, -0.41, 0),
      foot = joint(shin, 0, -0.393, 0);
    loft(thigh, pants, [
      [-0.42, 0.069, 0.071],
      [-0.345, 0.076, 0.083],
      [-0.115, 0.101, 0.113],
      [0.031, 0.089, 0.09],
    ]);
    ball(thigh, 0x303745, 0, -0.39, -0.025, 0.076, 0.082, 0.079);
    loft(shin, 0x303947, [
      [-0.392, 0.05, 0.063],
      [-0.18, 0.078, 0.081],
      [-0.055, 0.067, 0.078],
      [0.024, 0.062, 0.065],
    ]);
    loft(shin, boot, [
      [-0.416, 0.066, 0.072],
      [-0.282, 0.062, 0.067],
      [-0.149, 0.083, 0.088],
      [-0.085, 0.081, 0.083],
    ]);
    loft(shin, leather, [
      [-0.13, 0.087, 0.097],
      [-0.08, 0.087, 0.091],
    ]);
    loft(shin, leather, [
      [-0.366, 0.075, 0.079],
      [-0.334, 0.069, 0.077],
    ]);
    box(shin, brass, s * 0.081, -0.112, 0.01, 0.015, 0.026, 0.036);
    loft(foot, boot, [
      [-0.059, 0.077, 0.139, -0.039],
      [-0.01, 0.074, 0.139, -0.039],
      [0.041, 0.062, 0.075, 0.009],
    ]);
    loft(foot, sole, [
      [-0.083, 0.077, 0.143, -0.043],
      [-0.051, 0.08, 0.148, -0.043],
    ]);
    const arm = joint(spine, s * 0.228, 0.415, 0),
      elbow = joint(arm, 0, -0.294, 0);
    loft(arm, 0x37404a, [
      [-0.318, 0.066, 0.071],
      [-0.218, 0.072, 0.076],
      [-0.02, 0.088, 0.09],
      [0.041, 0.064, 0.069],
    ]);
    loft(arm, rust, [
      [-0.162, 0.093, 0.1],
      [-0.04, 0.099, 0.103],
      [0.052, 0.069, 0.072],
    ]);
    loft(arm, trim, [
      [-0.164, 0.094, 0.102],
      [-0.151, 0.094, 0.102],
    ]);
    loft(elbow, 0x41434b, [
      [-0.26, 0.052, 0.054],
      [-0.12, 0.07, 0.066],
      [-0.03, 0.074, 0.07],
      [0.014, 0.065, 0.065],
    ]);
    loft(elbow, leather, [
      [-0.247, 0.059, 0.06],
      [-0.126, 0.072, 0.075],
    ]);
    loft(elbow, tan, [
      [-0.154, 0.075, 0.077],
      [-0.126, 0.076, 0.08],
    ]);
    ball(elbow, boot, 0, -0.302, -0.007, 0.059, 0.091, 0.065, -0.15);
    ball(elbow, boot, -s * 0.042, -0.286, -0.047, 0.03, 0.049, 0.032);
    return { s, thigh, shin, foot, arm, elbow };
  });
  for (const [g, { p, c }] of caches) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(c, 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, cloth);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
  }
  caches.clear();
  const { sin, cos, PI } = Math,
    tau = 2 * PI,
    clamp = THREE.MathUtils.clamp;
  let phase = 0,
    motion = 0,
    pitch = 0;
  function update(dt, speed, slope, time) {
    const settle = 1 - Math.exp(-16 * dt);
    motion += (Math.abs(speed) - motion) * settle;
    pitch += (clamp(slope, -0.82, 0.82) - pitch) * settle;
    const move = clamp(motion / 1.2, 0, 1),
      run = clamp((motion - 3.2) / 5, 0, 1);
    const frequency = Math.min(1.68 + run * 0.51, motion / 1.58);
    phase = (phase + dt * frequency) % 1;
    const a = phase * tau,
      lift = sin(a * 2 - 0.9),
      breath = sin(time * 2.3);
    const stance = 0.425 - 0.19 * run;
    const reach = (0.37 + 0.06 * run) * move * (1 - 0.68 * Math.abs(pitch));
    const ankleBase = 0.083 * Math.hypot(1, pitch);
    // Lower the pelvis to reach the planted boot at heel strike and toe-off.
    // A small amount of damping softens the supporting-leg swap.
    let hipY =
      0.874 +
      0.004 * breath +
      move *
        (-0.05 - 0.021 * lift - run * 0.042 * lift - 0.055 * Math.abs(pitch));
    for (const offset of [0, 0.5]) {
      const t = (phase + offset) % 1;
      const forward =
        reach *
        (t < stance
          ? 1 - (2 * t) / stance
          : -cos(((t - stance) / (1 - stance)) * PI));
      const liftOff = t < stance ? 0 : sin(((t - stance) / (1 - stance)) * PI);
      const limit =
        ankleBase +
        pitch * forward +
        Math.sqrt(0.802 ** 2 - forward ** 2) +
        liftOff * 0.36;
      hipY = Math.min(hipY, limit);
    }
    hips.position.set(
      0.023 * sin(a) * move,
      hips.position.y + (hipY - hips.position.y) * (1 - Math.exp(-28 * dt)),
      0,
    );
    spine.rotation.set(
      -0.048 - move * (0.081 + run * 0.21) - pitch * 0.25,
      0.114 * move * cos(a),
      -0.032 * move * sin(a),
    );
    hood.rotation.set(
      -spine.rotation.x * 0.66 + 0.018 * breath,
      -spine.rotation.y * 0.72 + 0.053 * (1 - move) * sin(0.87 * time),
      0.015 * sin(time * 1.16),
    );
    pack.rotation.x = 0.034 * move * lift;
    pack.position.y = 0.321 + move * (0.01 + 0.009 * run) * sin(a * 2);
    cape.rotation.set(
      -0.09 - move * (0.13 + 0.25 * run + 0.09 * sin(a * 2 + 0.64)),
      -0.14 * move * cos(a + 0.36),
      0.05 * sin(2 * time) + 0.065 * move * sin(a),
    );
    for (const { s, thigh, shin, foot, arm, elbow } of limbs) {
      const t = (phase + (s < 0 ? 0.5 : 0)) % 1;
      // A linear stance keeps the foot planted. Ease the swing through the
      // mid-stride high point, then align the boot to the projected slope.
      const swing = clamp((t - stance) / (1 - stance), 0, 1);
      const swingHeight = sin(swing * PI);
      const forward =
        reach * (t < stance ? 1 - (2 * t) / stance : -cos(swing * PI));
      const ankleY =
        ankleBase +
        pitch * forward +
        move * swingHeight * (0.125 + 0.26 * run + 0.11 * Math.abs(pitch));
      const drop = hips.position.y - ankleY;
      const dist = clamp(Math.hypot(forward, drop), 0.1, 0.8029);
      const flex = Math.acos(
        clamp(
          (dist * dist - 0.41 * 0.41 - 0.393 * 0.393) / (2 * 0.41 * 0.393),
          -1,
          1,
        ),
      );
      const hip =
        Math.atan2(forward, drop) +
        Math.atan2(0.393 * sin(flex), 0.41 + 0.393 * cos(flex));
      thigh.rotation.x = hip;
      shin.rotation.x = -flex;
      foot.rotation.x =
        flex -
        hip +
        Math.atan(pitch) -
        move * swingHeight * (0.25 + 0.65 * run);
      arm.rotation.z = s * (0.14 + 0.056 * move);
      arm.rotation.x =
        -0.12 + s * move * (0.51 + 0.37 * run) * cos(a + 0.1) - 0.18 * run;
      elbow.rotation.x =
        0.235 + 0.51 * move + 0.5 * run + 0.16 * move * s * cos(a);
    }
  }
  update(0, 0, 0, 0);
  return { root, update };
}
