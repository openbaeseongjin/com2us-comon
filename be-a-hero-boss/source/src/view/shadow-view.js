import * as THREE from 'three';
import { WARDEN_SCALE, WARDEN_RADIUS, WARDEN_HALF_HEIGHT } from '../sim/arena.js';
import { RigidBatch } from '../../vendor/gamekit/three-kit.js';
import { CharacterRig } from './rig.js';
import { BossView } from './boss-view.js';
import { paintColor, withAlpha, directionOf } from './paint.js';
import { approach, clamp01, place, metres } from './space.js';

// The seat colour follows the summoner even when the other shades leave.
const TINT = [0x7affbd, 0xff736e, 0x6ecaff, 0xffcd65];
const colours = TINT.map((value) => new THREE.Color(value));
const white = paintColor(1, 1, 1);
const black = paintColor(0.06, 0.05, 0.12, 0.95);
const tau = Math.PI * 2;

function makeShadow(stage, seat) {
    const { source, group, rig } = stage.boss;
    const skin = new RigidBatch(THREE);
    for (let i = 0; i < source.joints.length; i++) {
        skin.add();
    }
    const bones = new CharacterRig(source, skin.bones, rig.sole);
    bones.root.scale.setScalar(WARDEN_SCALE);
    const root = new THREE.Group();
    root.add(bones.root, skin.root);
    stage.scene.add(root);
    const colour = colours[seat];
    const armor = new THREE.MeshStandardMaterial({ color: 0x231e36, roughness: 0.65, metalness: 0.4 });
    const trim = new THREE.MeshStandardMaterial({ color: 0x4e4168, roughness: 0.35, metalness: 0.55 });
    const core = new THREE.MeshBasicMaterial({ color: colour });
    group.traverse((part) => {
        if (!part.isSkinnedMesh) {
            return;
        }
        const material = ['BossEmber', 'BossBladeCore'].includes(part.name)
            ? core
            : ['BossTrim', 'BossBrass', 'BossTabardTrim', 'BossArmorLight', 'BossBlade'].includes(part.name)
              ? trim
              : armor;
        const mesh = skin.mesh(part.geometry, material);
        mesh.receiveShadow = true;
    });
    return { root, view: new BossView(bones), armor, trim, core, pose: {} };
}

export class ShadowViews {
    #actors = new Map();

    constructor(stage) {
        this.stage = stage;
    }
    hide() {
        for (const actor of this.#actors.values()) {
            actor.root.visible = false;
        }
    }
    update(view, dt) {
        for (const [seat, actor] of this.#actors) {
            if (!view.shadows?.some((s) => s.seat === seat && s.hp > 0 && !s.spawning)) {
                actor.root.visible = false;
            }
        }
        for (const s of view.shadows ?? []) {
            if (s.hp <= 0 || s.spawning) {
                continue;
            }
            let actor = this.#actors.get(s.seat);
            if (!actor) {
                actor = makeShadow(this.stage, s.seat);
                this.#actors.set(s.seat, actor);
            }
            const { pose, armor, trim, core, root } = actor;
            const fresh = !root.visible || pose.spawnUntil !== s.spawnUntil;
            const x = pose.x,
                y = pose.y;
            Object.assign(pose, s);
            pose.durationMs = Math.max(1, s.durationMs);
            if (fresh) {
                actor.view.reset({ boss: pose });
            } else {
                const blend = approach(35, dt);
                pose.x = THREE.MathUtils.lerp(x, s.x, blend);
                pose.y = THREE.MathUtils.lerp(y, s.y, blend);
            }
            root.visible = true;
            const tint = colours[s.seat];
            const pulse = s.state === 'windup' ? 1 - s.timerMs / pose.durationMs : 0;
            const hurt = clamp01(s.hurtMs / 160);
            armor.emissive.copy(tint).multiplyScalar(0.035 + hurt * 0.56);
            trim.emissive.copy(tint).multiplyScalar(0.22 + 0.55 * pulse + hurt);
            core.color.copy(tint).multiplyScalar(1.6 + 2 * pulse);
            actor.view.tick({ boss: pose, timeMs: view.timeMs, status: 'fighting' }, dt);
        }
    }
}

// Billboards and telegraphs share the arena's dynamic paint buffer.
export function markShadow(paint, s, view, camera) {
    const mine = s.id === view.shadowId;
    const colour = withAlpha(colours[s.seat], 0.95);
    const at = place(s.x, s.y, 0.095);
    const radius = metres(s.radius ?? WARDEN_RADIUS);
    if (s.spawning) {
        const t = clamp01(1 - (s.spawnUntil - view.tick) / 30);
        paint.circle(at, 0, radius, withAlpha(colour, 0.18));
        paint.circle(at, radius - 0.06, radius, colour);
        paint.arc(at, radius - 0.26, radius - 0.15, -Math.PI / 2, tau * t - Math.PI / 2, white);
        for (let i = 0; i < 6; i++) {
            const point = at.clone().addScaledVector(directionOf((i * tau) / 6 + t * 2), radius - 0.13 - 0.42 * t);
            const side = directionOf((i * tau) / 6 + t * 2 + Math.PI / 2).multiplyScalar(0.045);
            const top = point.clone().setY(1.1 + t * (2 * WARDEN_HALF_HEIGHT - 1.1));
            const fade = withAlpha(colour, 0);
            paint.quad(
                point.clone().add(side),
                point.sub(side),
                top.clone().sub(side),
                top.add(side),
                colour,
                colour,
                fade,
                fade,
            );
        }
        return;
    }
    paint.circle(at, radius - 0.12, radius + (mine ? 0.12 : 0.06), colour);
    if (mine) {
        const dir = directionOf(s.angle);
        paint.line(
            at.clone().addScaledVector(dir, radius + 0.13),
            at.clone().addScaledVector(dir, radius + 0.68),
            0.15,
            white,
        );
        // The local health bar is already in the HUD. Mark the challenger instead.
        const target = place(view.hero.x, view.hero.y, view.hero.z + 2.32);
        const left = new THREE.Vector3(-0.16, 0.15, 0).applyQuaternion(camera.quaternion);
        const right = new THREE.Vector3(0.16, 0.15, 0).applyQuaternion(camera.quaternion);
        paint.quad(
            target,
            target.clone().add(left),
            target.clone().add(left).add(right),
            target.clone().add(right),
            white,
            white,
            white,
            white,
        );
        return;
    }
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    const anchor = at.setY(2 * WARDEN_HALF_HEIGHT + 0.3 + s.z);
    const point = (x, y) => anchor.clone().addScaledVector(right, x).addScaledVector(up, y);
    const bar = (x0, x1, y0, y1, tint) =>
        paint.quad(point(x0, y0), point(x1, y0), point(x1, y1), point(x0, y1), tint, tint, tint, tint);
    bar(-0.58, 0.58, -0.08, 0.085, black);
    bar(-0.54, (1.08 * s.hp) / s.maxHp - 0.54, -0.009, 0.06, colour);
    bar(-0.54, (1.08 * s.poise) / s.maxPoise - 0.54, -0.055, -0.03, white);
}
