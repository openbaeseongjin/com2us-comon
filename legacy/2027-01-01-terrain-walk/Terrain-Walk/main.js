import * as T from "three";
import { generate, clamp, R, N } from "./terrain";
import { sky, createLand } from "./land";
import { expedition } from "./expedition";
import { createTraveler } from "./traveler";
const $ = (id) => document.getElementById(id),
  canvas = $("view"),
  atlas = $("atlas"),
  touch = matchMedia("(pointer:coarse)").matches;
const { cos, sin, hypot, atan2, PI } = Math,
  rad = PI / 180;
const renderer = new T.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: "high-performance",
});
const scene = new T.Scene(),
  camera = new T.PerspectiveCamera(56, 1, 0.08, 7700);
scene.background = new T.Color("#9cb7c7");
scene.fog = new T.FogExp2(0xb8c5d4, 0.00067);
sky(scene);
const traveler = createTraveler(),
  player = traveler.root,
  pos = player.position;
scene.add(player, new T.HemisphereLight(0xf4faff, 0xd1b59e, 1.72));
const sun = new T.DirectionalLight(0xffecc9, 2.35);
sun.position.set(-7, 6, -5);
scene.add(sun);
const fill = new T.DirectionalLight(0xd5edff, 0.9);
fill.position.set(1, 4, 5);
scene.add(fill);
function resize() {
  renderer.setPixelRatio(
    Math.min(
      touch ? 1.35 : 1.6,
      devicePixelRatio,
      Math.sqrt(2450000 / (innerWidth * innerHeight)),
    ),
  );
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.fov = camera.aspect < 1 ? 70 : 56;
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);
resize();
let reached = false,
  journey,
  land,
  w,
  yaw = -0.15,
  pitch = 0.07,
  dist = 5.25,
  turn = 0,
  travel = 0,
  vertical = 0,
  speed = 0,
  gameTime = 0,
  followY = 0,
  grounded = true;
let joyX = 0,
  joyY = 0,
  run = false,
  keys = new Set(),
  drag = null,
  pointer = null,
  timer,
  hudT = 0,
  layer = 2,
  busy = false;
const msg = $("message");
function note(str, life = 2100) {
  clearTimeout(timer);
  msg.textContent = str;
  msg.style.opacity = 1;
  timer = setTimeout(() => (msg.style.opacity = 0), life);
}
const buffer = document.createElement("canvas");
buffer.width = buffer.height = 1024;
const map = buffer.getContext("2d"),
  comp = $("compass").getContext("2d"),
  mini = $("mini").getContext("2d");
function relief() {
  const image = map.createImageData(1024, 1024),
    a = image.data,
    h = layer === 0 ? w.raw : w.H;
  for (let j = 0; j < 1024; j++)
    for (let i = 0; i < 1024; i++) {
      const k = j * N + i,
        o = (j * 1024 + i) * 4,
        z = h[k],
        g = (z - h[k + N] + z - h[k + 1]) * 0.25;
      let v = clamp(0.55 - g * 0.19 + z * 0.00082, 0.17, 1);
      if (
        Math.floor(z / 25) !== Math.floor(h[k + 1] / 25) ||
        Math.floor(z / 25) !== Math.floor(h[k + N] / 25)
      )
        v *= 0.78;
      let c = [234 * v, 224 * v + 10, 204 * v + 18];
      if (layer === 2) {
        const a = 3 * k;
        c = [land.shade[a], land.shade[a + 1], land.shade[a + 2]].map(
          (x) => x * (0.71 + 0.58 * v) + 12,
        );
      }
      if (layer !== 0 && (z < 0 || w.wet[k] > 0.52)) c = [43, 137, 162];
      if (layer === 1) {
        const q = w.flow[(j >> 1) * 513 + (i >> 1)];
        if (q > 22) c = [62, 162 + Math.min(90, q * 0.1), 246];
      }
      a[o] = c[0];
      a[o + 1] = c[1];
      a[o + 2] = c[2];
      a[o + 3] = 255;
    }
  map.putImageData(image, 0, 0);
  if (layer === 2) {
    for (const path of w.journey.paths) {
      map.beginPath();
      for (const t of path) map.lineTo((t.x + R) / 4, (t.z + R) / 4);
      map.strokeStyle = "#4c391a95";
      map.lineWidth = 4;
      map.stroke();
      map.strokeStyle = "#ffe3a3";
      map.lineWidth = 1.8;
      map.stroke();
    }
    for (const site of w.journey.sites) {
      map.beginPath();
      map.arc((site.x + R) / 4, (site.z + R) / 4, 3.8, 0, Math.PI * 2);
      map.fillStyle = "#ba4927";
      map.fill();
    }
  }
}
function marker(c, x, y, r) {
  c.save();
  c.translate(x, y);
  c.rotate(yaw);
  c.fillStyle = "#fffdf2";
  c.strokeStyle = "#182d34";
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(0, -r);
  c.lineTo(r * 0.73, r * 0.78);
  c.lineTo(0, r * 0.46);
  c.lineTo(-r * 0.73, r * 0.78);
  c.closePath();
  c.stroke();
  c.fill();
  c.restore();
}
function drawMap() {
  let c = $("chart").getContext("2d");
  c.drawImage(buffer, 0, 0);
  c.fillStyle = "rgba(18,40,47,.12)";
  c.fillRect(0, 0, 1024, 1024);
  c.font = "bold 22px system-ui";
  c.fillStyle = "#fff";
  c.fillText("N ↑", 24, 46);
  c.strokeStyle = "#ffb478";
  c.lineWidth = 2;
  c.setLineDash([6, 7]);
  let row = (pos.z + R) / 4;
  c.beginPath();
  c.moveTo(0, row);
  c.lineTo(1024, row);
  c.stroke();
  c.setLineDash([]);
  w.journey.choices.forEach(({ x, z, name }, i) => {
    const u = (x + R) / 4,
      v = (z + R) / 4;
    c.fillStyle = "#1b2c32";
    c.beginPath();
    c.arc(u, v, 13, 0, 7);
    c.fill();
    c.fillRect(u + 21, v - 21, 202, 42);
    c.fillStyle = "#ff9956";
    c.beginPath();
    c.arc(u, v, 9, 0, 7);
    c.fill();
    c.fillStyle = "white";
    c.fillText("0" + (i + 1) + "   " + name, u + 33, v + 7);
  });
  marker(c, (pos.x + R) / 4, row, 22);
  c.fillStyle = "#fff";
  c.fillRect(32, 970, 250, 5);
  c.fillText("1 km", 34, 956);
  const p = $("profile").getContext("2d");
  p.clearRect(0, 0, 620, 145);
  p.strokeStyle = "#aec4c929";
  p.lineWidth = 2;
  const y = (h) => 127 - h * 0.145;
  for (let h = 0; h < 650; h += 200) {
    p.fillStyle = "#90acb8";
    p.font = "17px monospace";
    p.fillText(h + "", 0, y(h) + 5);
    p.fillRect(42, y(h), 577, 1);
  }
  for (let l of [w.raw, w.H]) {
    p.strokeStyle = l === w.raw ? "#87979b" : "#ffab66";
    p.beginPath();
    for (let x = 0; x <= 576; x++)
      p.lineTo(42 + x, y(w.sample((x / 576) * 4096 - R, pos.z, l)));
    p.stroke();
  }
  p.fillStyle = "#fff";
  p.beginPath();
  p.arc(42 + ((pos.x + R) * 576) / 4096, y(w.sample(pos.x, pos.z)), 5, 0, 7);
  p.fill();
}
function hud() {
  const px = (pos.x + R) / 4,
    pz = (pos.z + R) / 4;
  mini.fillStyle = "#34444b";
  mini.fillRect(0, 0, 300, 300);
  mini.drawImage(buffer, 150 - px * 2, 150 - pz * 2, 2048, 2048);
  mini.fillStyle = "#11212e27";
  mini.fillRect(0, 0, 300, 300);
  mini.save();
  mini.translate(150, 150);
  mini.rotate(yaw);
  mini.fillStyle = "#fff9d642";
  mini.beginPath();
  mini.moveTo(0, 0);
  mini.arc(0, 0, 134, -2.2, -0.94);
  mini.fill();
  mini.restore();
  mini.fillStyle = "#fc954d";
  mini.strokeStyle = "#293b40";
  mini.lineWidth = 4;
  for (const spot of [...w.journey.choices, ...w.journey.sites]) {
    mini.beginPath();
    mini.arc(
      150 + (spot.x - pos.x) * 0.5,
      150 + (spot.z - pos.z) * 0.5,
      8,
      0,
      7,
    );
    mini.fill();
    mini.stroke();
  }
  marker(mini, 150, 150, 21);
  mini.font = "bold 26px system-ui";
  mini.textAlign = "center";
  mini.fillStyle = "white";
  mini.strokeText("N", 150, 32);
  mini.fillText("N", 150, 32);
  comp.clearRect(0, 0, 760, 110);
  comp.save();
  comp.shadowColor = "#152e42";
  comp.shadowBlur = 5;
  comp.textAlign = "center";
  const a = yaw / rad;
  for (let d = Math.floor(a / 5) * 5 - 55; d < a + 56; d += 5) {
    const x = 380 + 6.55 * (d - a);
    comp.globalAlpha = clamp((57 - Math.abs(d - a)) / 19);
    comp.fillStyle = "white";
    comp.fillRect(x, 51, 2, d % 15 ? 8 : 16);
    if (!(d % 45)) {
      comp.font = "bold 25px system-ui";
      comp.fillText(
        ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][(((d / 45) % 8) + 8) % 8],
        x,
        40,
      );
    }
  }
  comp.restore();
  comp.fillStyle = "#ff9e55";
  comp.beginPath();
  comp.moveTo(380, 66);
  comp.lineTo(370, 84);
  comp.lineTo(390, 84);
  comp.fill();
  $("elev").textContent = Math.round(w.ground(pos.x, pos.z));
  let closest = w.points.reduce((a, b) =>
    hypot(a.x - pos.x, a.z - pos.z) < hypot(b.x - pos.x, b.z - pos.z) ? a : b,
  );
  $("loc").textContent =
    w.journey.region(pos.x, pos.z) ??
    (hypot(closest.x - pos.x, closest.z - pos.z) < 80
      ? closest.name
      : pos.y > 230
        ? "산등성이"
        : Math.abs(pos.x - w.channel(pos.z)) < 50
          ? "물길 주변"
          : pos.z < 0
            ? "북쪽 골짜기"
            : "남쪽 사면");
  const remaining = w.journey.project(pos.x, pos.z);
  $("range").textContent =
    remaining < 10 ? "마왕성 도착" : "성문까지 " + Math.round(remaining) + " m";
  if (remaining < 10 && !reached) {
    reached = true;
    note("마왕성에 도착했습니다", 2800);
  }
  if (remaining > 32) reached = false;
}
function resetKeys() {
  keys.clear();
  joyX = joyY = 0;
  pointer = drag = null;
  $("nub").style.transform = "";
  speed = 0;
}
function locate(x, z, a) {
  resetKeys();
  pos.set(x, w.ground(x, z), z);
  land.resolve(pos);
  journey.resolve(pos);
  pos.y = w.ground(pos.x, pos.z);
  vertical = 0;
  grounded = true;
  followY = pos.y;
  yaw = a;
  turn = yaw;
  player.rotation.y = -yaw;
  pitch = z > 0 ? -0.075 : z < -500 ? 0.02 : 0.205;
  dist = 5.65;
  cameraStep(0, true);
  hud();
}
function go(i) {
  const p = w.journey.choices[i];
  const q = w.journey;
  const angle =
    i === 0
      ? q.yaw
      : i === 2
        ? Math.atan2(q.gate.x - p.x, p.z - q.gate.z)
        : Math.atan2(q.sites[2].x - p.x, p.z - q.sites[2].z) * 0.67 +
          0.33 * Math.atan2(q.gate.x - p.x, p.z - q.gate.z);
  locate(p.x, p.z, angle);
  pitch = [0.058, -0.094, -0.21][i];
  dist = i === 0 ? 7.55 : 6.35;
  cameraStep(0, true);
  atlas.close();
  msg.style.opacity = 0;
}
function regenerate(seed) {
  if (busy) return;
  busy = true;
  atlas.close();
  $("loading").hidden = false;
  setTimeout(() => {
    if (land) {
      scene.remove(land.group, journey.group);
      journey.dispose();
      land.dispose();
    }
    w = generate(seed);
    journey = expedition(w);
    land = createLand(w);
    scene.add(journey.group);
    scene.add(land.group);
    $("seedLabel").textContent = "SEED  /  " + seed;
    $("seed").value = seed;
    document.querySelectorAll(".spots span").forEach((el, i) => {
      const p = w.journey.choices[i];
      el.textContent = Math.round(w.ground(p.x, p.z)) + " m";
    });
    layer = 2;
    relief();
    go(0);
    $("loading").hidden = true;
    busy = false;
  }, 45);
}
function show() {
  if (atlas.open) {
    atlas.close();
    return;
  }
  if (!w || busy) return;
  resetKeys();
  drawMap();
  atlas.showModal();
}
atlas.onclose = () => {
  if (w && layer !== 2) {
    layer = 2;
    relief();
  }
  document
    .querySelectorAll("#layers button")
    .forEach((b, i) => b.classList.toggle("on", i === 2));
  resetKeys();
  canvas.focus();
};
$("miniWrap").onclick = $("help").onclick = show;
$("back").onclick = $("close").onclick = () => atlas.close();
$("chart").onclick = (e) => {
  const b = e.target.getBoundingClientRect();
  const x = clamp(((e.clientX - b.left) / b.width - 0.5) * 4096, -R + 5, R - 5),
    z = clamp(((e.clientY - b.top) / b.height - 0.5) * 4096, -R + 5, R - 5);
  if (w.sample(x, z) < 0) {
    note("육지를 선택해 주세요");
    $("cross").textContent = "바다입니다. 육지를 선택하세요";
    return;
  }
  $("cross").textContent = "서–동 단면　회색 · 원형　주황 · 침식 후";
  locate(x, z, atan2(-x, z));
  atlas.close();
};
document
  .querySelectorAll(".spots button")
  .forEach((b, i) => (b.onclick = () => go(i)));
document.querySelectorAll("#layers button").forEach(
  (b, i) =>
    (b.onclick = () => {
      layer = i;
      relief();
      drawMap();
      document
        .querySelectorAll("#layers button")
        .forEach((t) => t.classList.toggle("on", b === t));
    }),
);
$("seedForm").onsubmit = (e) => {
  e.preventDefault();
  regenerate(Number($("seed").value));
};
$("random").onclick = () =>
  regenerate(crypto.getRandomValues(new Uint32Array(1))[0]);
function jump() {
  if (grounded) {
    vertical = 5.5;
    grounded = false;
  }
}
addEventListener("keydown", (e) => {
  if (atlas.open && e.target.tagName === "INPUT") return;
  if (e.code === "KeyM" && !e.repeat) {
    show();
    return;
  }
  if (atlas.open || busy) return;
  if (
    ["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(
      e.code,
    )
  )
    e.preventDefault();
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === "KeyH") $("overlay").classList.toggle("off");
  if (e.code === "Space") jump();
  if (e.code === "KeyR") go(0);
  if (/^Digit[123]$/.test(e.code)) go(Number(e.code.slice(-1)) - 1);
});
addEventListener("keyup", (e) => keys.delete(e.code));
addEventListener("blur", resetKeys);
canvas.oncontextmenu = (e) => e.preventDefault();
canvas.onpointerdown = (e) => {
  if (drag) return;
  canvas.setPointerCapture(e.pointerId);
  drag = e;
};
canvas.onpointermove = (e) => {
  if (e.pointerId !== drag?.pointerId) return;
  yaw += (e.clientX - drag.clientX) * 0.005;
  pitch = clamp(pitch + (e.clientY - drag.clientY) * 0.004, -0.48, 1.18);
  drag = e;
};
canvas.onlostpointercapture = () => (drag = null);
canvas.onwheel = (e) => {
  dist = clamp(dist + e.deltaY * 0.006, 2.6, 12);
};
const stick = $("stick");
stick.onpointerdown = (e) => {
  pointer = e.pointerId;
  stick.setPointerCapture(pointer);
  stick.onpointermove(e);
};
stick.onpointermove = (e) => {
  if (e.pointerId !== pointer) return;
  let b = stick.getBoundingClientRect(),
    x = (e.clientX - b.left - b.width / 2) / 34,
    y = (e.clientY - b.top - b.height / 2) / 34,
    f = Math.max(1, hypot(x, y));
  joyX = x / f;
  joyY = -y / f;
  $("nub").style.transform =
    "translate(" + joyX * 34 + "px," + -joyY * 34 + "px)";
};
stick.onlostpointercapture = () => {
  pointer = null;
  joyX = joyY = 0;
  $("nub").style.transform = "";
};
$("jump").onpointerdown = jump;
$("run").onclick = () => {
  run = !run;
  $("run").classList.toggle("on", run);
};
if (touch) {
  $("mapHint").textContent = "지도 열기";
  $("manual").textContent =
    "왼쪽 조이스틱으로 이동하고 화면을 드래그해 둘러보세요. 달리기를 한 번 더 누르면 걷습니다.";
}
const key = (...codes) => Number(codes.some((c) => keys.has(c)));
function step(dt) {
  yaw += dt * 1.7 * (key("KeyE") - key("KeyQ"));
  const x = joyX + key("KeyD", "ArrowRight") - key("KeyA", "ArrowLeft"),
    z = joyY + key("KeyW", "ArrowUp") - key("KeyS", "ArrowDown");
  let drive = clamp(hypot(x, z)),
    forward = yaw + atan2(x, z);
  if (drive > 0.015) {
    let diff = forward - turn;
    turn += atan2(sin(diff), cos(diff)) * Math.min(1, dt * 17);
  } else {
    drive = 0;
    forward = turn;
  }
  player.rotation.y = -turn;
  const fast = run || key("ShiftLeft", "ShiftRight");
  const water = w.waterAt(pos.x, pos.z) > w.sample(pos.x, pos.z) + 0.02;
  const target = drive * (fast ? 8.2 : 3.3) * (water ? 0.61 : 1);
  speed += (target - speed) * (1 - Math.exp(-dt * 15));
  const dx = sin(forward),
    dz = -cos(forward),
    x0 = pos.x,
    z0 = pos.z,
    h0 = w.ground(x0, z0);
  const slope =
    w.ground(x0 + dx * 0.5, z0 + dz * 0.5) -
    w.ground(x0 - dx * 0.5, z0 - dz * 0.5);
  const span = (dt * speed) / Math.sqrt(1 + slope * slope);
  const nx = clamp(x0 + dx * span, -R + 6, R - 6),
    nz = clamp(z0 + dz * span, -R + 6, R - 6);
  if (
    w.sample(nx, nz) > -0.15 &&
    w.ground(nx, nz) - h0 <= span * 1.24 + 0.0001
  ) {
    pos.x = nx;
    pos.z = nz;
  } else if (
    Math.abs(nx - x0) > 0.001 &&
    w.sample(nx, z0) > 0 &&
    w.ground(nx, z0) - h0 <= Math.abs(nx - x0) * 1.24
  ) {
    pos.x = nx;
  } else if (
    Math.abs(nz - z0) > 0.001 &&
    w.sample(x0, nz) > 0 &&
    w.ground(x0, nz) - h0 <= Math.abs(nz - z0) * 1.24
  ) {
    pos.z = nz;
  } else if (drive && gameTime - hudT > 1.5) {
    note("경사가 완만한 육지로 돌아가세요", 1300);
    hudT = gameTime;
  }
  land.resolve(pos);
  journey.resolve(pos);
  const h = w.ground(pos.x, pos.z);
  if (grounded) pos.y = h;
  else {
    vertical -= dt * 14;
    pos.y += dt * vertical;
    if (pos.y <= h) {
      grounded = true;
      pos.y = h;
      vertical = 0;
    }
  }
  travel = hypot(pos.x - x0, pos.z - z0) / dt;
  traveler.update(dt, travel, clamp(slope, -0.6, 0.6), gameTime);
}
function cameraStep(dt, snap) {
  followY = snap
    ? pos.y
    : followY + (pos.y - followY) * (1 - Math.exp(-dt * 18));
  const y = Math.max(pos.y - 0.2, followY) + 1.62;
  const dx = -sin(yaw),
    dz = cos(yaw),
    span = dist * cos(pitch);
  let rise = dist * sin(pitch);
  for (let i = 1; i <= 14; i++) {
    const f = i / 14,
      xx = pos.x + dx * span * f,
      zz = pos.z + dz * span * f;
    rise = Math.max(
      rise,
      (Math.max(w.ground(xx, zz), w.waterAt(xx, zz)) + 0.36 - y) / f,
    );
  }
  camera.position.set(pos.x + dx * span, y + rise, pos.z + dz * span);
  journey.avoidCamera(pos, camera.position);
  camera.lookAt(pos.x, y, pos.z);
}
let last = performance.now(),
  lastHud = 0;
function frame(now) {
  requestAnimationFrame(frame);
  let delta = Math.min(0.12, (now - last) * 0.001);
  last = now;
  const elapsed = delta;
  if (!land || busy || atlas.open || document.hidden) return;
  while (delta > 1e-6) {
    const s = Math.min(0.01667, delta);
    step(s);
    gameTime += s;
    delta -= s;
  }
  cameraStep(elapsed, false);
  journey.update(pos, gameTime);
  land.update(pos, gameTime, camera);
  if (now * 0.001 - lastHud > 0.05) {
    hud();
    lastHud = now * 0.001;
  }
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
regenerate(4721);
