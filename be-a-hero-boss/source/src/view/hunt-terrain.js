import * as T from 'three';
import { fieldLayout, castleGate } from '../sim/world-map.js';
import { placeInto } from './space.js';
import { createVillage } from './overworld/village.js';
import { createCitadel } from './overworld/citadel.js';
import { createLand, sky } from './overworld/land.js';

const active = new WeakMap();

// Village and hunting cameras reparent a single landscape. Changing the match
// seed is the only reason to rebuild it during the lifetime of the stage.
export function getHuntTerrain(stage, seed) {
    let field = active.get(stage);
    if (!field || field.seed !== seed) {
        if (!field) {
            stage.signal?.addEventListener(
                'abort',
                () => {
                    active.get(stage)?.dispose();
                    active.delete(stage);
                },
                { once: true },
            );
        }
        field?.dispose();
        field = createHuntTerrain(seed);
        active.set(stage, field);
    }
    return field;
}

// The session owns the elevation, road, forest and collider data. Both
// outdoor modes draw from the same metre-space layout, without rescaling.
export function createHuntTerrain(seed) {
    const w = fieldLayout(seed).terrain;
    const q = w.journey,
        base = q.origin;
    const group = new T.Group();
    group.name = 'Overworld';
    const skyMesh = sky(group);
    const town = createVillage((x, z) => {
        const p = q.worldPoint(x, z);
        return w.ground(p.x, p.z) - base.y;
    });
    town.rotation.y = -q.yaw;
    town.position.set(base.x, base.y, base.z);
    const castle = createCitadel();
    castle.group.position.set(q.castle.x, q.castle.y, q.castle.z);
    const land = createLand(w);
    group.add(town, castle.group, land.group);
    const gate = castleGate(seed);
    const circle = new T.Mesh(
        new T.RingGeometry(gate.radius / 40 - 0.12, gate.radius / 40, 64),
        new T.MeshBasicMaterial({
            color: 0xffbb64,
            transparent: true,
            opacity: 0.85,
            depthWrite: false,
            side: T.DoubleSide,
        }),
    );
    circle.rotation.x = -Math.PI / 2;
    placeInto(circle.position, gate.x, gate.y, q.castle.y + 0.085);
    group.add(circle);
    const player = new T.Vector3();
    function avoidCamera(p, c) {
        if (Math.abs(p.z - base.z) > 103 && Math.abs(p.z - q.castle.z) > 95) {
            return;
        }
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
                    if (Math.abs(a - center) > half) {
                        return;
                    }
                    continue;
                }
                const l = (center - half - a) / d,
                    h = (center + half - a) / d;
                near = Math.max(near, Math.min(l, h));
                far = Math.min(far, Math.max(l, h));
            }
            if (near < far) {
                t = Math.min(t, Math.max(0, near - 0.025));
            }
        }
        if (Math.abs(p.z - base.z) < 103) {
            for (const b of q.blocks) {
                shorten(v.x, v.z, end.x, end.z, b.x, b.z, b.w / 2 + 0.2, b.d / 2 + 0.2);
            }
        } else {
            shorten(p.x, p.z, c.x, c.z, q.castle.x, q.castle.z, 93, 65);
        }
        if (t < 1) {
            const eye = p.y + 1.62;
            c.x = p.x + (c.x - p.x) * t;
            c.z = p.z + (c.z - p.z) * t;
            c.y = eye + (c.y - eye) * t + Math.max(0, 0.45 - t) * 3;
        }
    }

    function update(hero, time, camera) {
        if (hero) {
            placeInto(player, hero.x, hero.y);
        } else {
            player.copy(base);
        }
        player.y = w.ground(player.x, player.z) + (hero?.leapPower ? hero.z : 0);
        town.visible = Math.hypot(player.x - base.x, player.z - base.z) < 520;
        castle.update(time);
        circle.visible = player.distanceTo(circle.position) < 40;
        land.update(player, time, camera);
    }
    let released = false;
    function dispose() {
        if (released) {
            return;
        }
        released = true;
        group.removeFromParent();
        land.dispose();
        circle.geometry.dispose();
        circle.material.dispose();
        for (const root of [town, castle.group, skyMesh]) {
            root.traverse((obj) => {
                obj.geometry?.dispose();
                obj.material?.dispose();
            });
        }
    }
    return { seed, group, update, avoidCamera, dispose };
}
