import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
// 보스전 화면입니다. 전투 상태는 읽기만 하고, 카메라와 효과를 맞춥니다.
import * as THREE from 'three';
import { WARDEN_HALF_HEIGHT } from '../sim/arena.js';
import { DuelCamera } from '../view/duel-camera.js';
import { BATTLE } from '../view/looks.js';
import { BattleMotion } from '../view/battle-motion.js';
import { ShadowViews } from '../view/shadow-view.js';
import { approach, placeInto, turn } from '../view/space.js';

const CAMERA = { fov: 54, pitch: 21, distance: 9.4, height: 1.45 };
const combatPitch = (view) => (view.shadowId ? 29 : CAMERA.pitch);
const wrap = (a) => M.atan2(M.sin(a), M.cos(a));
const controlled = (view) =>
    view.shadowId ? (view.shadows?.find((s) => s.id === view.shadowId) ?? view.hero) : view.hero;
const headingToTarget = (view) => {
    const actor = controlled(view);
    const target = view.shadowId ? view.hero : view.boss;
    return M.atan2(target.x - actor.x, actor.y - target.y);
};
export class BattleScene {
    #duel = new DuelCamera();
    #lookMs = 0;
    #opacity = 1;
    #warden = new THREE.Vector3();
    #ray = new THREE.Vector3();
    #focus = new THREE.Vector3();
    #wanted = new THREE.Vector3();
    #tilt = turn(CAMERA.pitch);
    #ahead = new THREE.Vector3();
    #offset = new THREE.Vector3();
    #marker = new THREE.Vector3();
    targetYaw = 0;
    targetPitch = CAMERA.pitch;
    recenter = false;
    sensitivity = 1;
    /** @param {import('../view/stage.js').Stage} stage */
    constructor(stage) {
        this.stage = stage;
        this.shadows = new ShadowViews(stage);
        this.hint = globalThis.document?.querySelector('#bossDir');
        this.yaw = 0;
        this.pitch = CAMERA.pitch;
        this.distance = CAMERA.distance;
        this.zoom = CAMERA.distance;
    }

    stopTurn() {
        this.targetYaw = this.yaw;
        this.targetPitch = this.pitch;
        this.recenter = false;
    }

    rotate(dx, dy) {
        if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) {
            return;
        }
        // 포인터 잠금과 해제로 인한 좌표 급변을 회전으로 처리하지 않습니다.
        if (Math.abs(dx) > 170 || Math.abs(dy) > 145) {
            return;
        }
        if (this.recenter) {
            this.stopTurn();
        }
        const clamp = THREE.MathUtils.clamp;
        this.#lookMs = 900;
        const horizontal = clamp(dx, -55, 55) * 0.00225 * this.sensitivity;
        const vertical = clamp(dy, -40, 40) * 0.076 * this.sensitivity;
        this.targetYaw = this.yaw + clamp(this.targetYaw - this.yaw + horizontal, -0.235, 0.235);
        this.targetPitch = clamp(
            this.pitch + clamp(this.targetPitch - this.pitch + vertical, -7, 7),
            this.motion?.boss ? 7 : -22,
            56,
        );
    }

    faceBoss(view) {
        this.#lookMs = 0;
        this.targetYaw = this.yaw + wrap(headingToTarget(view) - this.yaw);
        this.targetPitch = combatPitch(view);
        this.recenter = true;
    }
    relative(input) {
        const sin = M.sin(this.yaw),
            cos = M.cos(this.yaw);
        const x = input.moveX || 0,
            y = input.moveY || 0;
        // W+D has length √2. Rotate a unit vector so neither axis invalidates the entire action.
        const scale = M.max(1, M.hypot(x, y));
        return {
            ...input,
            ...(this.locked && !this.#lookMs ? { aimBoss: true } : {}),
            moveX: (x * cos - y * sin) / scale,
            moveY: (x * sin + y * cos) / scale,
            heading: this.yaw,
        };
    }

    enter(fieldLook = null) {
        const { motion } = this.stage;
        if (!fieldLook) {
            this.zoom = CAMERA.distance;
            this.distance = CAMERA.distance;
        }
        this.motion = new BattleMotion(fieldLook ? { hero: motion.hero } : motion);
        this.stage.dress(fieldLook ?? BATTLE, fieldLook ? ['hero'] : ['arena', 'hero', 'boss']);
        if (this.hint) {
            this.hint.hidden = true;
        }
        this.stage.effects.cinematic = false;
        this.stage.hero.rig.unarmed = false;
        this.stage.hero.wearCloak(0);
        this.stage.hero.silhouette.visible = true;
        this.stage.setLens(CAMERA.fov);
    }

    exit() {
        this.shadows.hide();
        this.motion.dispose();
        this.motion = null;
    }

    reset(view) {
        const { hero: HERO, boss: BOSS, effects: EFFECTS } = this.stage;
        HERO.view.reset(view);
        HERO.wearCloak(view.shadowId ? (view.challengerSeat ?? 0) : 0);
        if (this.motion.boss) {
            BOSS.view.reset(view);
        }
        EFFECTS.reset();
        this.locked = !!this.motion.boss && !view.shadowId;
        this.#lookMs = 0;
        this.#duel.reset();
        this.#opacity = 1;
        this.targetYaw = this.yaw = this.motion.boss ? headingToTarget(view) : 0;
        this.targetPitch = this.pitch = combatPitch(view);
        this.recenter = false;
        this.#focus.copy(this.#aimFocus(view));
    }

    #aimFocus(view) {
        const hero = controlled(view);
        return placeInto(
            this.#wanted,
            hero.x,
            hero.y,
            (hero.ground ?? 0) +
                (view.shadowId ? WARDEN_HALF_HEIGHT : CAMERA.height) +
                Math.max(0, (hero.z || 0) - 0.75) * 0.13,
        );
    }

    handle(event, at, view) {
        if (view && ((event.type === 'hit' && !event.shadowId) || event.type === 'hurt')) {
            this.motion.hit(event, view);
        }
        this.stage.effects.handle(event, at);
    }

    /** @param {number} dt 화면 시간(초) @param {number} actionDt 타격 정지로 느려진 캐릭터 시간(초) */
    update(view, dt, actionDt, aim) {
        const { camera: VIEW, time: TIME, hero: HERO, boss: BOSS, effects: EFFECTS } = this.stage;
        TIME.value += dt;
        this.motion.update(view, dt, actionDt);
        HERO.view.tick(view, actionDt, this.motion.hero);
        if (this.motion.boss) {
            BOSS.view.tick(view, actionDt, this.motion.boss);
            this.shadows.update(view, actionDt);
        }
        if (this.motion.boss) {
            this.#lookMs = Math.max(0, this.#lookMs - dt * 1000);
            if (!this.#lookMs && view.status === 'fighting') {
                this.faceBoss(view);
            }
        }
        const delta = this.targetYaw - this.yaw;
        const clamp = THREE.MathUtils.clamp;
        const maxStep = Math.min(dt * (this.recenter ? 3.55 : 5.8), this.recenter ? 0.095 : 0.125);
        this.yaw += clamp(delta * approach(this.recenter ? 8 : 44, dt), -maxStep, maxStep);
        const vStep = Math.min(175 * dt, 4.2);
        this.pitch += clamp((this.targetPitch - this.pitch) * approach(this.recenter ? 8 : 32, dt), -vStep, vStep);
        if (this.recenter && Math.abs(delta) < 0.006 && Math.abs(this.targetPitch - this.pitch) < 0.3) {
            this.recenter = false;
        }
        if (!this.recenter && dt > 0) {
            this.targetYaw = this.yaw + clamp(this.targetYaw - this.yaw, -0.058, 0.058);
            this.targetPitch = this.pitch + clamp(this.targetPitch - this.pitch, -2, 2);
        }
        if (this.locked) {
            this.#duel.update(VIEW, view, dt, this.yaw, this.pitch - CAMERA.pitch, this.zoom - CAMERA.distance);
        } else {
            turn(this.pitch, (this.yaw * 180) / Math.PI, 0, this.#tilt);
            const arm = view.shadowId ? this.zoom + WARDEN_HALF_HEIGHT * 2 : this.zoom;
            this.distance += (arm - this.distance) * approach(9, dt);
            const target = this.#aimFocus(view);
            const oldY = this.#focus.y;
            this.#focus.lerp(target, approach(12.5, dt));
            this.#focus.y = oldY + (target.y - oldY) * approach(5, dt);
            const offset = this.#offset.subVectors(this.#focus, target);
            const y = offset.y;
            offset.setY(0).clampLength(0, 1.18).setY(y);
            this.#focus.copy(target).add(offset);
            VIEW.quaternion.copy(this.#tilt);
            VIEW.position.set(0, 0, this.distance).applyQuaternion(this.#tilt).add(this.#focus);
            const ahead = this.#ahead.set(M.sin(this.yaw), 0, -M.cos(this.yaw));
            VIEW.position.addScaledVector(ahead, 1.35);
        }
        const near = this.motion.boss ? 0.25 : 0.15;
        if (Math.abs(VIEW.near - near) > 0.001) {
            VIEW.near = near;
            VIEW.updateProjectionMatrix();
        }
        if (this.motion.boss) {
            placeInto(this.#warden, view.boss.x, view.boss.y, view.boss.z ?? 0).sub(VIEW.position);
            const blocked =
                this.#occluded(VIEW, view.hero, !!view.shadowId) ||
                (view.shadowId && this.#occluded(VIEW, controlled(view), true));
            this.#opacity = blocked ? 0.18 : Math.min(1, this.#opacity + dt * 5);
            BOSS.setOpacity(this.#opacity);
        }
        VIEW.updateMatrixWorld();
        if (this.hint && this.motion.boss) {
            this.#showDirection(view, VIEW);
        }
        EFFECTS.tick(view, actionDt, aim, VIEW, actionDt, HERO.rig.joints.weapon.matrixWorld);
    }

    #occluded(camera, actor, shadowView) {
        const ray = placeInto(this.#ray, actor.x, actor.y, 1 + (actor.z ?? 0)).sub(camera.position);
        const boss = this.#warden;
        const along = (boss.x * ray.x + boss.z * ray.z) / Math.max(0.001, ray.x ** 2 + ray.z ** 2);
        // The cape can extend over either fighter even when its pivot has
        // crossed the fighter. In the hero view keep the opponent visible.
        if (!shadowView && (along <= 0 || along >= 1)) {
            return false;
        }
        const t = THREE.MathUtils.clamp(along, 0, 1);
        const height = ray.y * t - boss.y;
        return (
            height >= 0 && height < 2 * WARDEN_HALF_HEIGHT && Math.hypot(boss.x - t * ray.x, boss.z - t * ray.z) < 2.5
        );
    }

    #showDirection(view, camera) {
        const target = view.shadowId ? view.hero : view.boss;
        const mark = placeInto(
            this.#marker,
            target.x,
            target.y,
            (view.shadowId ? 1.5 : WARDEN_HALF_HEIGHT) + (target.z ?? 0),
        ).project(camera);
        const bearing = wrap(headingToTarget(view) - this.yaw);
        const hint = this.hint;
        const away =
            mark.z > 1 || mark.z < -1 || Math.abs(mark.x) > 1.02 || Math.abs(mark.y) > 1.02 || Math.abs(bearing) > 2.0;
        hint.hidden = !away || view.state !== 'playing';
        if (away) {
            const side = bearing > 0 ? 'right' : 'left';
            if (hint.dataset.side !== side) {
                hint.dataset.side = side;
            }
            const label = view.shadowId ? '도전자' : '파수꾼';
            const text = side === 'right' ? `V  ${label}  ›` : `‹  ${label}  V`;
            if (hint.textContent !== text) {
                hint.textContent = text;
            }
        }
    }
}
