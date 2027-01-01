import * as T from "three";
import { planJourney } from "./journey";
import { createVillage } from "./village";
import { createCitadel } from "./citadel";
import { createWildlife } from "./wildlife";
export function expedition(w) {
  const q = (w.journey = planJourney(w));
  const group = new T.Group(),
    base = q.origin;
  const town = createVillage((x, z) => {
    const p = q.worldPoint(x, z);
    return w.ground(p.x, p.z) - base.y;
  });
  town.group.rotation.y = -q.yaw;
  town.group.position.set(base.x, base.y, base.z);
  q.blocks = town.blocks;
  const castle = createCitadel();
  castle.group.position.set(q.castle.x, q.castle.y, q.castle.z);
  const animals = createWildlife(w, q.sites);
  group.add(town.group, castle.group, animals.group);
  function moveOutside(p, x, z, halfX, halfZ) {
    const dx = p.x - x,
      dz = p.z - z,
      a = halfX - Math.abs(dx),
      b = halfZ - Math.abs(dz);
    if (a <= 0 || b <= 0) return false;
    if (a < b) p.x = x + (dx >= 0 ? halfX : -halfX);
    else p.z = z + (dz >= 0 ? halfZ : -halfZ);
    return true;
  }
  function resolve(p) {
    if (
      q.rocks &&
      Math.abs(p.z - q.castle.z) < 380 &&
      Math.abs(p.x - q.castle.x) < 320 &&
      q.distance(p.x, p.z) > 6
    ) {
      for (const rock of q.rocks) {
        const dx = p.x - rock.x,
          dz = p.z - rock.z,
          rr = rock.radius;
        if (Math.abs(dx) >= rr || Math.abs(dz) >= rr) continue;
        const d = Math.hypot(dx, dz);
        if (d < rr) {
          const x = rock.x + (d ? dx / d : 1) * rr,
            z = rock.z + (d ? dz / d : 0) * rr;
          if (w.sample(x, z) > 0) {
            p.x = x;
            p.z = z;
          }
        }
      }
    }
    moveOutside(p, q.castle.x, q.castle.z, 93.15, 65.12);
    if (Math.abs(p.z - base.z) > 99) return;
    const v = q.villagePoint(p.x, p.z);
    let hit = false;
    for (const b of town.blocks)
      if (moveOutside(v, b.x, b.z, b.w * 0.5 + 0.32, b.d * 0.5 + 0.32))
        hit = true;
    if (hit) {
      const at = q.worldPoint(v.x, v.z);
      p.x = at.x;
      p.z = at.z;
    }
  }
  function avoidCamera(p, c) {
    if (Math.abs(p.z - base.z) > 103 && Math.abs(p.z - q.castle.z) > 95) return;
    const v = q.villagePoint(p.x, p.z),
      end = q.villagePoint(c.x, c.z);
    let t = 1;
    function shorten(x, z, u, r, bx, bz, wx, wz) {
      let near = 0,
        far = t;
      for (const [a, d, center, half] of [
        [x, u - x, bx, wx],
        [z, r - z, bz, wz],
      ]) {
        if (Math.abs(d) < 1e-6) {
          if (Math.abs(a - center) > half) return;
          continue;
        }
        const l = (center - half - a) / d,
          h = (center + half - a) / d;
        near = Math.max(near, Math.min(l, h));
        far = Math.min(far, Math.max(l, h));
      }
      if (near < far) t = Math.min(t, Math.max(0, near - 0.025));
    }
    if (Math.abs(p.z - base.z) < 103)
      for (const b of town.blocks)
        shorten(v.x, v.z, end.x, end.z, b.x, b.z, b.w / 2 + 0.2, b.d / 2 + 0.2);
    else shorten(p.x, p.z, c.x, c.z, q.castle.x, q.castle.z, 93, 65);
    if (t < 1) {
      const eye = p.y + 1.62;
      c.x = p.x + (c.x - p.x) * t;
      c.z = p.z + (c.z - p.z) * t;
      c.y = eye + (c.y - eye) * t + Math.max(0, 0.45 - t) * 3;
    }
  }
  function update(p, time) {
    town.group.visible = Math.hypot(p.x - base.x, p.z - base.z) < 520;
    castle.update(time);
    animals.update(p, time);
  }
  return {
    group,
    resolve,
    avoidCamera,
    update,
    dispose() {
      animals.dispose();
      for (const root of [town.group, castle.group])
        root.traverse((o) => {
          if (o.isMesh) {
            o.geometry.dispose();
            o.material.dispose();
          }
        });
    },
  };
}
