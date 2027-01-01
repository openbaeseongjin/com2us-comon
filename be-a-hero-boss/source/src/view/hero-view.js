import { WeaponModels } from './weapon-models.js';
import { WeaponMotion } from './weapon-motion.js';
import { UNARMED } from '../sim/gear.js';
import { LEAP_CHARGE_MS } from '../sim/leap.js';
import { ATTACKS, SMASH, DODGE_MS, HERO_HURT_MS, PARRY_FLASH_MS } from '../sim/core.js';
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

const FADE_MS = 300;
const GLOW = {
    hurt: [1.1, 0.18, 0.1],
    parry: [1.2, 0.95, 0.35],
    dodge: [0.12, 0.42, 0.33],
    leap: [0.5, 1, 0.9],
};
const PIVOT_HEIGHT = 0.62;

export class HeroView {
    #previous = place(0, 0);
    #position = place(0, 0);
    #writer = new PoseWriter();
    #heading = 0;
    #wantedHeading = 0;
    #hipHeading = 0;
    #capeSway = 0;
    #endedForMs = 0;

    /** @param {import('./rig.js').CharacterRig} rig @param {{ value: import('three').Color }} glow */
    constructor(rig, glow) {
        this.rig = rig;
        this.glow = glow;
    }

    reset({ hero }) {
        this.rig.reset();
        this.models?.update(null, 0);
        placeInto(this.#previous, hero.x, hero.y);
        this.#heading = this.#wantedHeading = headingOf(hero.angle);
        this.#hipHeading = this.#capeSway = this.#endedForMs = 0;
    }

    tick(view, dt, motion, village = false) {
        const { hero: HERO, status: STATUS } = view;
        this.rig.unarmed = !!(motion || village) && Number.isInteger(HERO.weapon);
        if (this.rig.unarmed && HERO.weapon !== UNARMED) {
            this.models ??= new WeaponModels(this.rig);
            this.models.update(HERO, dt);
        } else {
            this.models?.update(null, 0);
        }
        placeInto(this.#position, HERO.x, HERO.y, HERO.ground ?? 0);
        const RIGHT = dt > 0 ? (this.#position.x - this.#previous.x) / dt : 0;
        const AHEAD = dt > 0 ? -(this.#position.z - this.#previous.z) / dt : 0;
        const PACE = Math.hypot(RIGHT, AHEAD);
        this.#previous.copy(this.#position);
        this.rig.root.position.copy(this.#position);
        if (STATUS === 'fighting') {
            this.rig.root.position.y += HERO.z;
        }
        // 전투의 조준 각도는 카메라를 따른다. 달릴 때는 보간된 실제 이동을 보고, 정지하면 마지막 방향을 유지한다.
        const freeMove =
            motion &&
            STATUS === 'fighting' &&
            !HERO.attack &&
            !HERO.charging &&
            !HERO.leapMs &&
            !HERO.shoulderMs &&
            !HERO.bounceMs &&
            !HERO.reaction &&
            !HERO.dodgeMs &&
            !HERO.parryMs &&
            !HERO.parryRecoveryMs &&
            !HERO.parryFlashMs &&
            HERO.air <= 1;
        if (!freeMove) {
            this.#wantedHeading = headingOf(HERO.attack?.angle ?? HERO.angle);
        } else if (PACE * PACE > 0.2) {
            this.#wantedHeading = (Math.atan2(RIGHT, AHEAD) * 180) / Math.PI;
        }
        this.#heading = lerpAngle(this.#heading, this.#wantedHeading, approach(28, dt));
        turn(0, this.#heading, 0, this.rig.root.quaternion);
        if (motion && STATUS === 'fighting') {
            motion.apply(this.rig);
            this.#shine(HERO, STATUS, dt);
            return;
        }

        const MOVING = PACE * PACE > 0.2 && HERO.dodgeMs <= 0;
        const STEP = HERO.walk * 1.35;
        let stride = 0;
        let wantedHip = 0;
        if (MOVING) {
            // 다리는 움직이는 쪽을 향하고, 물러날 때는 뒷걸음을 칩니다.
            wantedHip = deltaAngle(this.#heading, (Math.atan2(RIGHT, AHEAD) * 180) / Math.PI);
            let direction = 1;
            if (Math.abs(wantedHip) > 100) {
                wantedHip = deltaAngle(180, wantedHip);
                direction = -1;
            }
            stride = Math.sin(STEP) * Math.min(38, PACE * 9) * direction;
        }
        this.#hipHeading = lerpAngle(this.#hipHeading, wantedHip, approach(14, dt));
        turn(0, this.#hipHeading, 0, this.rig.joints.hips.quaternion);
        this.#capeSway = lerp(this.#capeSway, Math.min(48, PACE * 5.5), approach(9, dt));

        this.#stand(view.timeMs / 1000, MOVING, STEP, stride);
        if (STATUS === 'dead') {
            this.#fall();
        } else if (STATUS === 'won') {
            this.#writer.set('armR', -168, 8).set('weapon', 176).set('head', -14).set('torso', -5);
            this.#writer.speed = 5;
        } else if (HERO.air) {
            this.#airborne(HERO);
        } else if (HERO.dodgeMs > 0) {
            this.#roll(1 - HERO.dodgeMs / DODGE_MS);
        } else if (HERO.parryMs > 0 || HERO.parryFlashMs > 0) {
            this.#guard(HERO.parryFlashMs > 0 ? 1 : 0.4);
        } else if (HERO.attack) {
            this.#swing(HERO.attack, stride, HERO.reach);
            this.#combo(HERO);
        } else if (HERO.parryRecoveryMs > 0) {
            this.#writer.set('armR', -52, 28).set('torso', 14, 12);
        } else if (HERO.landingMs > 0) {
            this.#writer
                .offset(0, -0.24, 0)
                .set('body', 24)
                .set('torso', 26)
                .set('legR', -42)
                .set('legL', 38)
                .set('armR', -44)
                .set('weapon', 156);
            this.#writer.speed = 45;
        }
        if (village && HERO.weapon !== UNARMED) {
            this.carry ??= new WeaponMotion();
            this.rig.apply(this.#writer, dt, () => this.carry.apply(this.rig, HERO, dt));
        } else {
            this.rig.apply(this.#writer, dt);
        }
        this.#shine(HERO, STATUS, dt);
    }

    #airborne(HERO) {
        const slam = HERO.air === 2,
            cut = HERO.air === 3,
            rising = HERO.vz > 0;
        this.#writer
            .offset(0, 0, 0)
            .set('body', slam ? 47 : cut ? 49 : rising ? 14 : 3)
            .set('torso', slam ? 25 : 8, cut ? -64 : HERO.air === 4 ? 56 : -16)
            .set('legR', slam ? 18 : -58, 7, 14)
            .set('legL', cut ? 60 : 40, -8, -14)
            .set('armL', cut ? 18 : -40, 16, -56)
            .set('armR', slam ? -43 : cut ? -88 : -155, cut ? 72 : -8, 20)
            .set('weapon', slam ? 160 : cut ? 168 : 125)
            .set('cape', 73);
        this.#writer.speed = 46;
    }

    #combo(HERO) {
        const p = HERO.attack.timeMs / HERO.attack.durationMs;
        const w = this.#writer;
        if (!HERO.attack.heavy) {
            if (HERO.chain === 2) {
                w.set('armR', -90, 68 - 156 * p, 28).set('torso', 12, 37 - 95 * p);
            }
            if (HERO.chain === 3) {
                w.set('body', 12)
                    .set('armR', -42 - 88 * Math.sin(p * 3), 30, -12)
                    .set('torso', 17, -32 + 71 * p);
            }
            if (HERO.chain === 4) {
                w.set('body', -4 + 17 * p)
                    .set('armR', -151 + 118 * p, -21, 8)
                    .set('torso', 8, 22 - 60 * p);
            }
        } else {
            const i = HERO.reach,
                skill = SMASH[i],
                f = smooth(clamp01((HERO.attack.timeMs - skill.startMs + 50) / (skill.endMs - skill.startMs + 50)));
            if (i === 1 || i === 5) {
                w.set('body', i === 1 ? 21 : 36)
                    .set('torso', 16, -43)
                    .set('armR', -93, 5, i === 5 ? 66 : 4)
                    .set('weapon', i === 1 ? 105 : 156)
                    .set('armL', 42, -45, -47)
                    .set('legL', -43);
            }
            if (i === 0 || i === 3) {
                const q = i === 3 ? 1 - f : f;
                w.set('body', -16 + 45 * q)
                    .set('armR', -174 + 147 * q, 8, 14)
                    .set('armL', -146 + 131 * q, -9, -12)
                    .set('weapon', 151)
                    .set('legR', -28);
            }
            if (i === 2 || i === 6 || i === 4) {
                const dir = i === 6 ? -1 : 1;
                turn(0, this.#heading + dir * (i === 4 ? -62 + 137 * f : 360 * f), 0, this.rig.root.quaternion);
                w.set('body', i === 4 ? 5 + 22 * f : 15)
                    .set('torso', 13, dir * (43 - 80 * f))
                    .set('armR', -85, dir * 60, 29)
                    .set('weapon', 175)
                    .set('cape', 51);
            }
        }
    }

    #stand(time, moving, step, stride) {
        const BREATH = Math.sin(time * 2.4);
        const STILL = moving ? 0 : 1;
        this.#writer
            .offset(0, moving ? Math.abs(Math.cos(step)) * 0.05 : -0.03 + BREATH * 0.008)
            .set('body', moving ? 7 : 0)
            .set('torso', 4 + BREATH, -12 + stride * 0.25)
            .set('head', 2, 10)
            .set('armR', -22 - stride * 0.35, 12, 12)
            .set('armL', -18 + stride * 0.8, -8, -16)
            .set('weapon', 118)
            .set('legR', stride + 10 * STILL, 12 * STILL, 4)
            .set('legL', -stride - 12 * STILL, -8 * STILL, -4)
            .set('cape', this.#capeSway + BREATH * 1.5 + 16);
        this.#writer.speed = 16;
    }

    #fall() {
        this.#writer
            .offset(0, 0.16, 0.5)
            .set('body', -86, 0, 8)
            .set('torso', -4, 12)
            .set('head', -8, 35)
            .set('armR', -20, 20, 62)
            .set('armL', -10, -10, -55)
            .set('legR', -22, 0, 10)
            .set('legL', -6, 0, -12)
            .set('cape', 3);
        this.#writer.speed = 7;
    }

    #roll(progress) {
        // 허리 높이를 중심으로 한 바퀴 구릅니다.
        const ANGLE = progress * Math.PI * 2;
        const UP = PIVOT_HEIGHT * (1 - Math.cos(ANGLE)) - 0.18;
        this.#writer
            .offset(0, UP, -PIVOT_HEIGHT * Math.sin(ANGLE))
            .set('body', progress * 360)
            .set('torso', 48)
            .set('head', 35)
            .set('armR', -70, -25)
            .set('armL', -85, 20)
            .set('legR', -95)
            .set('legL', -80)
            .set('cape', 25);
        this.#writer.speed = 200;
    }

    #guard(push) {
        this.#writer
            .set('body', -4)
            .set('torso', 6, 22 - push * 34)
            .set('armR', -88, -34 + push * 38)
            .set('armL', -78, 26)
            .set('weapon', 82, 0, 48)
            .set('legR', 24, 14, 6)
            .set('legL', -30, 0, -6);
        this.#writer.speed = 60;
    }

    #swing({ heavy, timeMs, durationMs }, stride, move) {
        const WEAPON = heavy ? SMASH[move] : ATTACKS.light;
        const REACH = heavy ? 125 : 88;
        let swing;
        if (timeMs < WEAPON.startMs) {
            swing = lerp(0.25, 1, smooth(clamp01(timeMs / WEAPON.startMs)));
        } else if (timeMs < WEAPON.endMs) {
            swing = lerp(1, -1, smooth(clamp01((timeMs - WEAPON.startMs) / (WEAPON.endMs - WEAPON.startMs))));
        } else {
            swing = -1 + (0.35 * (timeMs - WEAPON.endMs)) / (durationMs - WEAPON.endMs);
        }
        this.#writer
            .offset(0, -0.06, timeMs >= WEAPON.startMs ? 0.1 : -0.04)
            .set('torso', 9, swing * REACH * 0.42)
            .set('head', 0, -swing * REACH * 0.34)
            .set('armR', -82 - (heavy ? 12 * swing : 0), swing * REACH * 0.62)
            .set('armL', -35, -30 - swing * 15, -28)
            .set('weapon', 172)
            .set('legR', 20 + stride * 0.4, 8, 5)
            .set('legL', -26 - stride * 0.4, 0, -5);
        this.#writer.speed = 65;
    }

    #shine(hero, status, dt) {
        let color = GLOW.dodge;
        let strength = hero.dodgeMs > 0 ? 1 : 0;
        if (hero.hurtMs > 0) {
            color = GLOW.hurt;
            strength = hero.hurtMs / HERO_HURT_MS;
        } else if (hero.parryFlashMs > 0) {
            color = GLOW.parry;
            strength = (hero.parryFlashMs / PARRY_FLASH_MS) * 0.5;
        } else if (hero.leapMs > 0) {
            color = GLOW.leap;
            strength = hero.leapMs >= LEAP_CHARGE_MS ? 1 : 0.58 * (hero.leapMs / LEAP_CHARGE_MS) ** 2;
        }
        // 싸움이 끝나면 규칙이 멈추므로 마지막 번쩍임은 여기서 지웁니다.
        this.#endedForMs = status === 'fighting' ? 0 : this.#endedForMs + dt * 1000;
        strength *= 0.65 * clamp01(1 - this.#endedForMs / FADE_MS);
        this.glow.value.setRGB(...color.map((channel) => toLinear(channel * strength)));
    }
}
