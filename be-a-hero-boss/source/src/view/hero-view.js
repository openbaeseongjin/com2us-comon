import { ATTACKS } from '../sim/core.js';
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

const DODGE_SECONDS = 0.22;
const HURT_SECONDS = 0.25;
const PARRY_FLASH_SECONDS = 0.35;
const FADE_SECONDS = 0.3;
const GLOW = {
    hurt: [1.1, 0.18, 0.1],
    parry: [1.2, 0.95, 0.35],
    dodge: [0.12, 0.42, 0.33],
};
const PIVOT_HEIGHT = 0.62;

export class HeroView {
    #previous = place(0, 0);
    #position = place(0, 0);
    #writer = new PoseWriter();
    #heading = 0;
    #hipHeading = 0;
    #capeSway = 0;
    #endedFor = 0;

    /** @param {import('./rig.js').CharacterRig} rig @param {{ value: import('three').Color }} glow */
    constructor(rig, glow) {
        this.rig = rig;
        this.glow = glow;
    }

    reset({ hero }) {
        this.rig.reset();
        placeInto(this.#previous, hero.x, hero.y);
        this.#heading = headingOf(hero.angle);
        this.#hipHeading = this.#capeSway = this.#endedFor = 0;
    }

    tick(view, dt) {
        const { hero: HERO, status: STATUS } = view;
        placeInto(this.#position, HERO.x, HERO.y);
        const RIGHT = dt > 0 ? (this.#position.x - this.#previous.x) / dt : 0;
        const AHEAD = dt > 0 ? -(this.#position.z - this.#previous.z) / dt : 0;
        const PACE = Math.hypot(RIGHT, AHEAD);
        this.#previous.copy(this.#position);
        this.rig.root.position.copy(this.#position);
        this.#heading = lerpAngle(this.#heading, headingOf(HERO.attack?.angle ?? HERO.angle), approach(28, dt));
        turn(0, this.#heading, 0, this.rig.root.quaternion);

        const MOVING = PACE * PACE > 0.2 && HERO.dodge <= 0;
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

        this.#stand(view.time, MOVING, STEP, stride);
        if (STATUS === 'dead') {
            this.#fall();
        } else if (HERO.dodge > 0) {
            this.#roll(1 - HERO.dodge / DODGE_SECONDS);
        } else if (HERO.parry > 0 || HERO.parryFlash > 0) {
            this.#guard(HERO.parryFlash > 0 ? 1 : 0.4);
        } else if (HERO.attack) {
            this.#swing(HERO.attack, stride);
        } else if (HERO.parryRecovery > 0) {
            this.#writer.set('armR', -52, 28).set('torso', 14, 12);
        }
        if (STATUS === 'won') {
            this.#writer.set('armR', -168, 8).set('weapon', 176).set('head', -14).set('torso', -5);
            this.#writer.speed = 5;
        }
        this.rig.apply(this.#writer, dt);
        this.#shine(HERO, STATUS, dt);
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

    #swing({ heavy, time, duration }, stride) {
        const WEAPON = heavy ? ATTACKS.heavy : ATTACKS.light;
        const REACH = heavy ? 125 : 88;
        let swing;
        if (time < WEAPON.start) {
            swing = lerp(0.25, 1, smooth(clamp01(time / WEAPON.start)));
        } else if (time < WEAPON.end) {
            swing = lerp(1, -1, smooth(clamp01((time - WEAPON.start) / (WEAPON.end - WEAPON.start))));
        } else {
            swing = -1 + (0.35 * (time - WEAPON.end)) / (duration - WEAPON.end);
        }
        this.#writer
            .offset(0, -0.06, time >= WEAPON.start ? 0.1 : -0.04)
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
        let strength = hero.dodge > 0 ? 1 : 0;
        if (hero.hurt > 0) {
            color = GLOW.hurt;
            strength = hero.hurt / HURT_SECONDS;
        } else if (hero.parryFlash > 0) {
            color = GLOW.parry;
            strength = (hero.parryFlash / PARRY_FLASH_SECONDS) * 0.5;
        }
        // 싸움이 끝나면 규칙이 멈추므로 마지막 번쩍임은 여기서 지웁니다.
        this.#endedFor = status === 'fighting' ? 0 : this.#endedFor + dt;
        strength *= 0.65 * clamp01(1 - this.#endedFor / FADE_SECONDS);
        this.glow.value.setRGB(...color.map((channel) => toLinear(channel * strength)));
    }
}
