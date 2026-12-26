// 보스전 화면입니다. 전투 상태는 읽기만 하고, 카메라와 효과를 맞춥니다.
import * as THREE from 'three';
import { BATTLE } from '../view/looks.js';
import { approach, placeInto, toBattle, turn } from '../view/space.js';

const CAMERA = { fov: 40, pitch: 50, distance: 17.5, height: 0.7 };
const FOLLOW = { towardBoss: 0.42, amount: 0.5, rate: 4.5 };
const SHAKE_FADE = 0.75;
const SHAKES = { hurt: 0.35, parrySuccess: 0.2, phase: 0.3 };

export class BattleScene {
    #shake = 0;
    #focus = new THREE.Vector3();
    #wanted = new THREE.Vector3();
    #tilt = turn(CAMERA.pitch);

    /** @param {import('../view/stage.js').Stage} stage */
    constructor(stage) {
        this.stage = stage;
    }

    enter() {
        this.stage.dress(BATTLE, ['arena', 'hero', 'boss']);
        this.stage.effects.cinematic = false;
        this.stage.hero.rig.unarmed = false;
        this.stage.hero.wearCloak(0);
        this.stage.hero.silhouette.visible = true;
        this.stage.setLens(CAMERA.fov);
    }

    reset(view) {
        const { hero: HERO, boss: BOSS, effects: EFFECTS } = this.stage;
        HERO.view.reset(view);
        BOSS.view.reset(view);
        EFFECTS.reset();
        this.#shake = 0;
        this.#focus.copy(this.#aimFocus(view));
    }

    #aimFocus({ hero, boss }) {
        const BOSS_AT = placeInto(new THREE.Vector3(), boss.x, boss.y);
        placeInto(this.#wanted, hero.x, hero.y).lerp(BOSS_AT, FOLLOW.towardBoss).multiplyScalar(FOLLOW.amount);
        this.#wanted.y += CAMERA.height;
        return this.#wanted;
    }

    handle(event, at) {
        this.stage.effects.handle(event, at);
        const HEAVY = event.pattern === 'smash' || event.pattern === 'wave';
        const STRENGTH = { ...SHAKES, hit: event.heavy ? 0.16 : 0.08, release: HEAVY ? 0.24 : 0.14 }[event.type];
        this.#shake = Math.max(this.#shake, STRENGTH ?? 0);
    }

    /** 화면 좌표(-1~1)가 가리키는 땅의 전투 좌표. 땅에 닿지 않으면 null입니다. */
    pointAt(x, y) {
        const { camera: CAMERA_NOW } = this.stage;
        const POINT = new THREE.Vector3(x, y, 0.5).unproject(CAMERA_NOW).sub(CAMERA_NOW.position);
        if (POINT.y > -1e-4) {
            return null;
        }
        POINT.multiplyScalar(-CAMERA_NOW.position.y / POINT.y).add(CAMERA_NOW.position);
        return { ground: POINT, battle: toBattle(POINT) };
    }

    /** @param {number} dt 화면 시간(초) @param {number} actionDt 타격 정지로 느려진 캐릭터 시간(초) */
    update(view, dt, actionDt, aim) {
        const { camera: VIEW, time: TIME, hero: HERO, boss: BOSS, effects: EFFECTS } = this.stage;
        TIME.value += dt;
        HERO.view.tick(view, actionDt);
        BOSS.view.tick(view, actionDt);
        this.#shake = Math.max(0, this.#shake - dt * SHAKE_FADE);
        this.#focus.lerp(this.#aimFocus(view), approach(FOLLOW.rate, dt));
        const OFFSET = new THREE.Vector3(
            Math.sin(TIME.value * 70) * this.#shake,
            Math.cos(TIME.value * 110) * this.#shake,
            CAMERA.distance,
        );
        VIEW.quaternion.copy(this.#tilt);
        VIEW.position.copy(OFFSET.applyQuaternion(this.#tilt)).add(this.#focus);
        VIEW.updateMatrixWorld();
        EFFECTS.tick(view, actionDt, aim, VIEW);
    }
}
