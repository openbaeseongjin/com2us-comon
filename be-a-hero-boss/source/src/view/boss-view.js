import { BOSS_HURT_MS } from '../sim/core.js';
import { shadowCanMove } from '../sim/shadow-combat.js';
import { STEP_MS } from '../sim/frame.js';
import { alignEnemyBlade, alignWardenBlade } from './enemy-blade.js';
import * as THREE from 'three';
import { LIGHT_SCALE } from './lights.js';
import { PoseWriter } from './rig.js';
import {
    approach,
    clamp01,
    deltaAngle,
    headingOf,
    lerp,
    lerpAngle,
    place,
    placeInto,
    smooth,
    toLinear,
    turn,
} from './space.js';

/** 휘두른 끝 자세를 잠깐 유지한 뒤 경계 자세로 돌아갑니다. */
const HOLD_MS = 420;
const FADE_MS = 300;
const EMBER = [2.6, 0.42, 0.05];
const EMBER_BY_PHASE = { 1: 1.1, 2: 2.1, 3: 3.4 };
const HURT_GLOW = [0.3, 0.23, 0.15];
const PARRIED_GLOW = [0.2, 0.16, 0.03];
/** 가슴 조명의 자리(몸통 관절 기준) */
const CHEST = new THREE.Vector3(0, 0.7, -1.25);

export class BossView {
    #previous = place(0, 0);
    #position = place(0, 0);
    #writer = new PoseWriter();
    #heading = 0;
    #walk = 0;
    #hip = 0;
    #ember = 0;
    #endedForMs = 0;

    /**
     * @param {import('./rig.js').CharacterRig} rig
     * @param {{ flash: { value: import('three').Color }, ember: { value: import('three').Color } }} [glow]
     * @param {import('three').PointLight} [light]
     */
    constructor(rig, glow, light) {
        this.rig = rig;
        this.glow = glow;
        this.light = light;
    }

    reset({ boss }) {
        this.rig.reset();
        placeInto(this.#previous, boss.x, boss.y);
        this.#heading = headingOf(boss.angle);
        this.#hip = this.#walk = this.#endedForMs = 0;
    }

    tick(view, dt, motion) {
        const { boss: BOSS, status: STATUS } = view;
        placeInto(this.#position, BOSS.x, BOSS.y);
        const MOVED = this.#position.distanceTo(this.#previous);
        const travel = THREE.MathUtils.radToDeg(
            Math.atan2(this.#position.x - this.#previous.x, this.#previous.z - this.#position.z),
        );
        this.#previous.copy(this.#position);
        this.rig.root.position.copy(this.#position);
        this.rig.root.position.y += BOSS.z || 0;
        this.#heading = lerpAngle(this.#heading, headingOf(BOSS.angle), approach(BOSS.shadow ? 18 : 9, dt));

        const WALKING = (BOSS.shadow ? shadowCanMove(BOSS) : BOSS.state === 'idle') && MOVED > 0.0005;
        if (WALKING) {
            this.#walk += MOVED * (BOSS.shadow ? 3.3 : 2.1);
        }
        const PROGRESS = BOSS.durationMs ? clamp01(1 - BOSS.timerMs / BOSS.durationMs) : 0;
        const sweep =
            BOSS.variantId === 2 && BOSS.state === 'active' && !BOSS.reaction
                ? 360 * clamp01(PROGRESS + (BOSS.shadow ? STEP_MS / BOSS.durationMs : 0))
                : 0;
        if (motion && STATUS === 'fighting') {
            const elapsed = BOSS.durationMs - BOSS.timerMs;
            const spin =
                BOSS.state === 'active' && BOSS.pattern === 'beam' && !BOSS.reaction
                    ? -BOSS.patternDirection * 261 * PROGRESS
                    : BOSS.state === 'active' && BOSS.pattern === 'double' && !BOSS.reaction
                      ? 180 * smooth(clamp01((elapsed - 150) / 700))
                      : 0;
            turn(0, this.#heading + sweep + spin, 0, this.rig.root.quaternion);
            motion.apply(this.rig);
            this.#shine(view, PROGRESS, dt);
            return;
        }
        // The shadow and preview use the lightweight rig. Keep the torso
        // aimed while the feet turn into a strafe or take a reverse step.
        const relative = WALKING ? deltaAngle(this.#heading, travel) : 0;
        const reverse = Math.abs(relative) > 110;
        const hip = reverse ? deltaAngle(180, relative) : relative;
        this.#hip = lerp(this.#hip, THREE.MathUtils.clamp(hip, -65, 65), approach(15, dt));
        turn(0, this.#hip, 0, this.rig.joints.hips.quaternion);
        this.#stand(view.timeMs / 1000, WALKING, reverse);
        let spin = 0;
        if (STATUS === 'won') {
            this.#kneel();
        } else if (BOSS.dodgeMs) {
            const roll = clamp01(1 - BOSS.dodgeMs / 250);
            this.#writer
                .offset(0, -0.45, 0.1)
                .set('body', roll * 360)
                .set('torso', 36)
                .set('armR', -56, 36)
                .set('armL', -60, -36)
                .set('legR', 52)
                .set('legL', 68);
            this.#writer.speed = 55;
        } else if (BOSS.parried || BOSS.reaction) {
            this.#stagger(view.timeMs / 1000, PROGRESS);
        } else if (BOSS.state !== 'idle' && !WALKING) {
            spin = this.#attack(BOSS, PROGRESS);
        }
        turn(0, this.#heading + spin + sweep, 0, this.rig.root.quaternion);
        this.rig.apply(
            this.#writer,
            dt,
            BOSS.shadow
                ? ({ armR, foreR, weapon }) => {
                      alignEnemyBlade(BOSS, this.rig.root, armR, foreR, weapon, 0.95);
                  }
                : () => alignWardenBlade(BOSS, this.rig),
        );
        this.#shine(view, PROGRESS, dt);
    }

    #stand(time, walking, reverse) {
        const BREATH = Math.sin(time * 1.7);
        const STRIDE = walking ? Math.sin(this.#walk) * (reverse ? -20 : 20) : 0;
        const STILL = walking ? 0 : 1;
        this.#writer
            .offset(0, -0.08 + BREATH * 0.015 + (walking ? Math.abs(Math.cos(this.#walk)) * 0.07 : 0))
            .set('body', 3, 0, walking ? Math.sin(this.#walk) * 2.5 : 0)
            .set('torso', 9 + BREATH * 1.2, -10 + STRIDE * 0.3)
            .set('head', -2, 10)
            .set('armR', -16 - STRIDE * 0.3, 18, 14)
            .set('armL', -14 + STRIDE * 0.6, -10, -20)
            .set('weapon', 116)
            .set('legR', STRIDE + 9 * STILL, 10, 6)
            .set('legL', -STRIDE - 14 * STILL, -8, -6)
            .set('cape', 6 + BREATH * 2 + (walking ? 9 : 0));
        this.#writer.speed = 8;
    }

    #kneel() {
        this.#writer
            .offset(0, -0.82)
            .set('body', 12, 0, 5)
            .set('torso', 34, 6)
            .set('head', 32)
            .set('armR', -42, 24, 10)
            .set('weapon', 122)
            .set('armL', -20, 0, -12)
            .set('legR', 62, 10, 6)
            .set('legL', -68, -8, -6);
        this.#writer.speed = 3;
    }

    #stagger(time, progress) {
        const WOBBLE = Math.sin(time * 13) * 3 * (1 - progress);
        this.#writer
            .offset(0, -0.24, -0.15)
            .set('body', -10, 0, WOBBLE)
            .set('torso', -13, 38, WOBBLE)
            .set('head', 22, -20)
            .set('armR', -62, 92)
            .set('weapon', 150)
            .set('armL', -38, -44, -30)
            .set('legR', 32, 14, 8)
            .set('legL', -22, -8, -8);
        this.#writer.speed = progress < 0.6 ? 24 : 7;
    }

    /** 공격 자세를 쓰고, 몸 전체가 도는 각도(도)를 돌려줍니다. */
    #attack(boss, progress) {
        const WINDUP = boss.state === 'windup';
        const RECOVERING = boss.state === 'recovery';
        if (RECOVERING && (boss.shadow ? shadowCanMove(boss) : boss.durationMs - boss.timerMs >= HOLD_MS)) {
            return 0;
        }
        this.#writer.speed = WINDUP ? 9 : 40;
        const GATHER = smooth(progress);
        const RELEASED = RECOVERING ? 1 : progress;
        if (boss.pattern === 'cleave') {
            // Carry the shoulder at the end of the first cut into the return
            // swing. The hand and sword still track the actual physics rig.
            const ready = boss.second ? lerp(0.65, 1, GATHER) : GATHER;
            const sweepProgress = boss.shadow && !RECOVERING ? clamp01(progress + STEP_MS / boss.durationMs) : RELEASED;
            this.#cleave((boss.second ? -1 : 1) * (WINDUP ? ready : lerp(1, -1, smooth(sweepProgress))));
            if (boss.shadow && boss.stepIn) {
                const plant = WINDUP ? smooth(clamp01(progress * 2)) : 1;
                this.#writer.offset(0, -0.08 - 0.08 * plant, 0).set('body', 3 + 6 * plant, 0, 0);
            }
        } else if (boss.pattern === 'jab') {
            // Draw back, then thrust the blade forward rather than reusing the wide sweep.
            const thrust = WINDUP ? -GATHER : smooth(progress);
            this.#writer
                .offset(0, -0.12, thrust * -0.14)
                .set('body', 5 + thrust * 9)
                .set('torso', 5 + thrust * 19, 12)
                .set('armR', -35 - thrust * 54, 14, 6)
                .set('weapon', 115 + thrust * 46)
                .set('armL', -26, -18, -18);
        } else if (boss.pattern === 'double') {
            const elapsed = boss.durationMs - boss.timerMs;
            const swing = WINDUP
                ? GATHER
                : elapsed < 240
                  ? lerp(1, -1, smooth(clamp01(elapsed / 150)))
                  : elapsed < 850
                    ? -GATHER
                    : lerp(-1, 1, smooth(clamp01((elapsed - 850) / 180)));
            this.#cleave(swing);
            return WINDUP || elapsed < 240 ? 0 : 180 * smooth(clamp01((elapsed - 240) / 610));
        } else if (boss.pattern === 'beam') {
            this.#cross(WINDUP, GATHER);
            return WINDUP ? 0 : -boss.patternDirection * 261 * progress;
        } else if (boss.pattern === 'rush') {
            this.#rush(WINDUP, GATHER, WINDUP || RECOVERING ? 0.55 : Math.sin(RELEASED * 14));
        } else if (boss.pattern === 'cross') {
            this.#cross(WINDUP, GATHER);
            return WINDUP ? 0 : -360 * smooth(RELEASED);
        } else {
            this.#plunge(WINDUP, GATHER);
            if (boss.shadow && boss.finisher && boss.pattern === 'smash') {
                // Load the knees and lift before the accelerated finish.
                const load = WINDUP ? Math.sin(progress * Math.PI) : 1;
                this.#writer
                    .offset(0, WINDUP ? 0.08 * GATHER - 0.21 * load : -0.48, 0)
                    .set('body', WINDUP ? 8 * load : 12);
            }
        }
        return 0;
    }

    #cleave(swing) {
        this.#writer
            .set('torso', 10, swing * 52)
            .set('head', 0, -swing * 40)
            .set('armR', -76, swing * 72)
            .set('weapon', 174)
            .set('armL', -40, -26, -24)
            .set('legR', 22, 12, 8)
            .set('legL', -28, -8, -6);
    }

    #rush(windup, gather, run) {
        if (windup) {
            this.#writer
                .offset(0, -0.34 * gather, -0.3 * gather)
                .set('body', 8)
                .set('torso', 20, 34 * gather)
                .set('head', -18, -28 * gather)
                .set('armR', -30, 60)
                .set('weapon', 122)
                .set('armL', -62, -8, -18)
                .set('cape', 8);
        } else {
            this.#writer
                .offset(0, -0.2, 0.2)
                .set('body', 20)
                .set('torso', 12, -14)
                .set('head', -18, 12)
                .set('armR', -96, 8)
                .set('weapon', 178)
                .set('armL', 34, 0, -18)
                .set('cape', 58);
        }
        this.#writer.set('legR', 44 * run, 6, 5).set('legL', -48 * run, -6, -5);
    }

    #cross(windup, gather) {
        this.#writer
            .set('torso', 8, windup ? 48 * gather : 0)
            .set('armR', windup ? -104 : -84, windup ? 66 : 18)
            .set('weapon', 172)
            .set('armL', -70, -58)
            .set('legR', 18, 20, 12)
            .set('legL', -18, -20, -12)
            .set('cape', windup ? 8 : 52);
    }

    /** 충격파와 잿불 낙인은 모두 칼을 땅에 내리꽂습니다. */
    #plunge(windup, gather) {
        if (windup) {
            this.#writer
                .offset(0, 0.05 * gather)
                .set('torso', -16 * gather)
                .set('head', 12)
                .set('armR', -178, -10)
                .set('armL', -168, 14)
                .set('weapon', 190)
                .set('legR', 6, 12, 8)
                .set('legL', -12, -8, -8);
        } else {
            this.#writer
                .offset(0, -0.34)
                .set('torso', 36)
                .set('head', -18)
                .set('armR', -72, -8)
                .set('armL', -66, 26)
                .set('weapon', 162)
                .set('legR', 34, 12, 8)
                .set('legL', -38, -8, -8);
        }
    }

    #shine({ boss, status, timeMs }, progress, dt) {
        if (!this.light) {
            return;
        }
        const time = timeMs / 1000;
        let wanted = status === 'won' ? 0.03 : EMBER_BY_PHASE[boss.phase];
        if (boss.state === 'windup') {
            wanted *= 1 + 0.7 * progress;
        }
        this.#ember = lerp(this.#ember, wanted, approach(6, dt));
        const FLICKER = 0.88 + 0.12 * Math.sin(time * 21) * Math.sin(time * 8.3);
        this.#endedForMs = status === 'fighting' ? 0 : this.#endedForMs + dt * 1000;
        const FADE = clamp01(1 - this.#endedForMs / FADE_MS);
        const HURT = boss.hurtMs / BOSS_HURT_MS;
        const PARRIED = boss.parried ? 1 - progress : 0;
        this.glow.flash.value.setRGB(
            ...HURT_GLOW.map((channel, i) => toLinear((channel * HURT + PARRIED_GLOW[i] * PARRIED) * FADE)),
        );
        this.glow.ember.value.setRGB(...EMBER.map((channel) => toLinear(channel * this.#ember * FLICKER)));
        this.light.intensity = this.#ember * FLICKER * 1.1 * LIGHT_SCALE;
        this.light.position.copy(CHEST).applyMatrix4(this.rig.joints.torso.matrixWorld);
    }
}
