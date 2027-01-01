// 전투 이벤트의 불티·섬광·떠오르는 글자와, 매 프레임 그리는 예고·궤적입니다.
// 예고 모양은 전투 규칙(core.js)의 판정 크기를 그대로 씁니다.
import * as THREE from 'three';
import { UNARMED } from '../sim/gear.js';
import { ARENA, WARDEN_SCALE, WARDEN_RADIUS } from '../sim/arena.js';
import { BossPatterns } from '../sim/boss-patterns.js';
import { SHADOW_ATTACKS, attackSpec } from '../sim/shadow-combat.js';
import { markShadow } from './shadow-view.js';
import { weaponAttack } from '../sim/weapons.js';
import { SMASH, ATTACKS, BOSS_ATTACKS, PARRY, PARRY_FLASH_MS } from '../sim/core.js';
import { LIGHT_SCALE } from './lights.js';
import { Paint, directionOf, paintColor, withAlpha } from './paint.js';
import { Particles } from './particles.js';
import { clamp01, metres, noise, place } from './space.js';

const YELLOW = paintColor(1, 0.8, 0.16);
const YELLOW_LIGHT = paintColor(1, 0.95, 0.66);
const RED = paintColor(1, 0.17, 0.2);
const RED_LIGHT = paintColor(1, 0.75, 0.7);
const SHIELD = paintColor(0.46, 0.94, 1);
const LINE = 0.07;
const TAU = Math.PI * 2;
/** 땅에 그리는 면끼리 겹쳐 깜빡이지 않게 층마다 조금씩 띄웁니다. */
const LAYER = new THREE.Vector3(0, 0.015, 0);
const GROUND = 0.04;
const IMPACT_MS = 600;
const HEAVY_RELEASES = new Set(['smash', 'wave']);

const TEXT_COLORS = {
    damage: 'rgb(255 219 148)',
    critical: 'rgb(255 166 67)',
    hurt: 'rgb(255 145 133)',
    evade: 'rgb(178 255 219)',
    parry: 'rgb(255 240 153)',
    phase: 'rgb(255 168 107)',
};

const above = (point, height) => point.clone().setY(point.y + height);
const along = (point, direction, distance) => point.clone().addScaledVector(direction, distance);

// HeroBlade의 로컬 +Y축에서 날밑과 끝을 읽는다. 판정 부채꼴과 시각 궤적은 별개다.
const TRAIL_MS = 95;
const SLASH = paintColor(0.65, 1, 0.88);
const SMASH_TRAIL = paintColor(1, 0.71, 0.27);
const AIR_TRAIL = paintColor(0.3, 1, 0.92);
const EDGE = paintColor(1, 1, 0.94);

class BladeTrail {
    #history = Array.from({ length: 8 }, () => ({
        base: new THREE.Vector3(),
        tip: new THREE.Vector3(),
        edge: new THREE.Vector3(),
        ageMs: 0,
    }));
    #count = 0;
    #move;
    #timeMs;
    #side = new THREE.Vector3();

    reset() {
        this.#count = 0;
    }

    draw(paint, hero, blade, camera, dt) {
        const { attack, air, reach, chain } = hero;
        const spec = hero.strikeEnd
            ? { startMs: hero.strikeStart, endMs: hero.strikeEnd }
            : attack?.heavy
              ? SMASH[reach]
              : ATTACKS.light;
        const swinging =
            attack &&
            attack.timeMs >= spec.startMs - (hero.weapon >= 3 ? spec.startMs * 0.49 : 35) &&
            attack.timeMs <= spec.endMs + (hero.weapon >= 3 ? 0 : 65);
        const airborne = air === 2 || air === 3 || air === 4 || air === 6;
        if (!swinging && !airborne) {
            this.reset();
            return;
        }
        const move = airborne ? 'air' + air : attack.heavy ? 'smash' + reach : 'light' + chain;
        if (move !== this.#move || attack?.timeMs < this.#timeMs || dt * 1000 > TRAIL_MS) {
            this.reset();
        }
        this.#move = move;
        this.#timeMs = attack?.timeMs;
        const color =
            !airborne && hero.weapon === 4
                ? paintColor(0.57, 0.86, 1)
                : !airborne && hero.weapon === 3 && !hero.berserkMs
                  ? paintColor(1, 0.53, 0.17)
                  : airborne
                    ? AIR_TRAIL
                    : hero.berserkMs
                      ? paintColor(1, 0.22, 0.09)
                      : hero.weapon === 2
                        ? paintColor(0.25, 0.96, 0.92)
                        : attack.heavy
                          ? SMASH_TRAIL
                          : SLASH;
        const samples = this.#history;
        const sample = samples.pop();
        sample.base.set(0, hero.weapon >= 3 ? 0.68 : 0.15, 0).applyMatrix4(blade);
        sample.tip
            .set(0, [1.32, 1.95, hero.activeGrip ? 1.84 : 2.36, 2.02, 1.11][hero.weapon] ?? 1.21, 0)
            .applyMatrix4(blade);
        if (hero.weapon >= 3) {
            sample.tip.set(hero.weapon === 3 ? 0.84 : 0.65, hero.weapon === 3 ? 2.02 : 1.11, 0).applyMatrix4(blade);
        }
        sample.ageMs = 0;
        // 순간 이동을 가로질러 긴 면이 남지 않게 한다.
        if (this.#count && sample.base.distanceToSquared(samples[0].base) > 4) {
            this.reset();
        }
        // 찌르기처럼 날과 이동 방향이 나란한 경우에도 검끝은 얇게 보인다.
        this.#side.setFromMatrixColumn(camera.matrixWorld, 0);
        sample.edge.copy(sample.tip).addScaledVector(this.#side, 0.026);
        samples.unshift(sample);
        this.#count = Math.min(this.#count + 1, samples.length);
        const clear = withAlpha(color, 0);
        let alpha = 1;
        for (let i = 1; i < this.#count; i++) {
            const a = samples[i - 1],
                b = samples[i];
            b.ageMs += dt * 1000;
            const fade = clamp01(1 - b.ageMs / TRAIL_MS);
            paint.quad(
                a.base,
                a.tip,
                b.tip,
                b.base,
                clear,
                withAlpha(color, alpha * 0.52),
                withAlpha(color, fade * 0.52),
                clear,
            );
            paint.quad(
                a.tip,
                a.edge,
                b.edge,
                b.tip,
                withAlpha(EDGE, alpha * 0.84),
                withAlpha(EDGE, alpha * 0.84),
                withAlpha(EDGE, fade * 0.84),
                withAlpha(EDGE, fade * 0.84),
            );
            if (fade === 0) {
                this.#count = i;
                break;
            }
            alpha = fade;
        }
    }
}

export class Effects {
    texts = [];
    /** 영상 장면에서는 조작 표시와 예고를 그리지 않습니다. */
    cinematic = false;
    #flash = 0;
    #pressure = null;
    #random;
    #blade = new BladeTrail();

    /** @param {THREE.Scene} scene @param {THREE.PointLight} light 타격 순간 켜지는 조명 */
    constructor(scene, light, random) {
        this.light = light;
        this.#random = random;
        this.paint = new Paint();
        this.indicators = new AttackIndicators(this.paint);
        this.particles = new Particles(scene);
        scene.add(this.paint.mesh);
    }

    reset() {
        this.#blade.reset();
        this.texts.length = 0;
        this.particles.clear(['sparks', 'dust']);
        this.#flash = 0;
        this.#pressure = null;
    }

    #sparks(at, count, speed, color, size = 0.07) {
        const R = this.#random;
        for (let i = 0; i < count; i++) {
            const HEIGHT = R.range(-1, 1);
            const AROUND = R.range(0, TAU);
            const FLAT = Math.sqrt(1 - HEIGHT * HEIGHT);
            const DIRECTION = new THREE.Vector3(
                Math.cos(AROUND) * FLAT,
                Math.abs(HEIGHT) * 0.8 + 0.1,
                Math.sin(AROUND) * FLAT,
            );
            this.particles.emit('sparks', {
                position: along(at, DIRECTION, 0.1),
                velocity: DIRECTION.multiplyScalar(speed * R.range(0.35, 1)),
                color,
                size: size * R.range(0.6, 1.2),
                life: R.range(0.25, 0.6),
            });
        }
    }

    #dust(at, count, radius, speed, size = 0.9) {
        const R = this.#random;
        for (let i = 0; i < count; i++) {
            const DIRECTION = directionOf(R.range(0, TAU));
            const SHADE = R.range(0.24, 0.36);
            this.particles.emit('dust', {
                position: along(at, DIRECTION, radius * R.next()).setY(at.y + 0.15),
                velocity: DIRECTION.multiplyScalar(speed * R.range(0.3, 1)).setY(R.range(0.1, 0.7)),
                color: [SHADE, SHADE * 0.96, SHADE * 0.82],
                opacity: 0.32,
                size: size * R.range(0.6, 1.3),
                life: R.range(0.5, 1.1),
                spin: R.range(0, TAU),
            });
        }
    }

    #text(position, text, color, lifeMs, size = 34) {
        this.texts.push({ position, text, color, lifeMs, size });
    }

    #flashAt(position, color, intensity) {
        if (intensity < this.#flash) {
            return;
        }
        this.light.position.copy(position);
        this.light.color.setRGB(...color, THREE.SRGBColorSpace);
        this.#flash = intensity;
    }

    /** @param {object} event 전투 규칙의 이벤트 @param {{ hero: object, boss: object }} at 그 순간의 두 위치 */
    handle(event, { hero, boss }) {
        const AT = place(event.x, event.y, event.ground ?? 0);
        const HANDLERS = {
            jump: () => this.#dust(AT, 14, 0.45, 2, 0.7),
            leap: () => {
                const force = Math.sqrt(event.power);
                this.#pressure = { at: AT, age: 0, force };
                this.#dust(AT, 18 + 26 * force, 0.6, 3 + 9 * force, 0.8 + force);
                this.#flashAt(above(AT, 0.5), [0.54, 1, 0.86], 14 * force);
            },
            leapLand: () => {
                const force = Math.sqrt(event.power);
                this.#pressure = { at: AT, age: 0, force };
                this.#sparks(above(AT, 0.24), 22 * force, 6, [0.79, 0.72, 0.57], 0.09);
                this.#dust(AT, 18 + 28 * force, 0.6 + force, 3 + 5 * force, 0.7 + 0.6 * force);
            },
            land: () => this.#dust(AT, 18, 0.5, 2, 0.7),
            impact: () => {
                this.#sparks(above(AT, 0.2), 54, 10, [0.36, 0.95, 1]);
                this.#flashAt(above(AT, 0.55), [0.55, 0.85, 1], 15);
                this.#dust(AT, 35, 1, 3, 1);
            },
            airClear: () => this.#text(above(AT, 3.3), '뛰어넘기', TEXT_COLORS.evade, 620),
            hit: () => {
                const TOWARD = place(hero.x, hero.y, AT.y).sub(AT).normalize();
                const radius = this.cinematic ? 0.75 : metres(boss?.radius ?? WARDEN_RADIUS);
                const CONTACT = event.surfacePoint ?? along(AT, TOWARD, radius).setY(AT.y + 1.35);
                if (event.blocked) {
                    this.#sparks(CONTACT, 20, 6, [0.4, 0.91, 1]);
                    this.#text(above(AT, 3.3), '방어 · ' + event.damage, 'rgb(146 231 255)', 700, 35);
                    return;
                }
                this.#sparks(
                    CONTACT,
                    event.poiseBreak ? 60 : event.heavy ? 32 : 16,
                    event.poiseBreak ? 12 : event.heavy ? 8.5 : 6,
                    [1, 0.74, 0.36],
                );
                if (event.poiseBreak) {
                    this.#dust(AT, 30, 0.85, 3, 1);
                    this.#text(above(AT, 2.3), '강인도 붕괴', TEXT_COLORS.parry, 850, 38);
                }
                if (event.critical) {
                    this.#text(above(AT, 3.3), `치명타 ${event.damage}`, TEXT_COLORS.critical, 780, 48);
                } else {
                    this.#text(
                        above(AT, 3.3),
                        event.burst ? '폭딜 ' + event.damage : String(event.damage),
                        event.burst ? TEXT_COLORS.evade : TEXT_COLORS.damage,
                        650,
                        event.heavy ? 46 : 32,
                    );
                }
                this.#flashAt(CONTACT, [1, 0.7, 0.4], event.heavy ? 7 : 3);
            },
            hurt: () => {
                if (event.guarded) {
                    this.#text(above(AT, 2.2), `순간 가드 −${event.damage}`, TEXT_COLORS.parry, 850, 36);
                    this.#sparks(event.surfacePoint ?? above(AT, 1.25), 20, 6, [1, 0.88, 0.42]);
                    this.#flashAt(above(AT, 1), [1, 0.85, 0.45], 6);
                    return;
                }
                if (!this.cinematic) {
                    this.#text(above(AT, 1.95), `−${event.damage}`, TEXT_COLORS.hurt, 700, 42);
                }
                this.#sparks(event.surfacePoint ?? above(AT, 1), 34, 7, [1, 0.25, 0.16]);
                this.#flashAt(above(AT, 1), [1, 0.2, 0.12], 10);
            },
            dodge: () => this.#dust(AT, 7, 0.3, 1.4, 0.6),
            evade: () => this.#text(above(AT, 2), event.reflected ? '반사' : '회피', TEXT_COLORS.evade, 650),
            parrySuccess: () => {
                const MIDDLE = place(event.bossX ?? boss.x, event.bossY ?? boss.y)
                    .add(AT)
                    .multiplyScalar(0.5)
                    .setY(AT.y + 1.2);
                this.#sparks(MIDDLE, 34, 11, [1, 0.88, 0.42], 0.06);
                this.#text(above(AT, 2.2), '패링 성공', TEXT_COLORS.parry, 900, 40);
                this.#flashAt(MIDDLE, [1, 0.85, 0.45], 8);
            },
            phase: () => {
                this.#sparks(above(AT, 2), 70, 9, [1, 0.42, 0.12], 0.1);
                this.#dust(AT, 26, 1, 4);
                this.#text(
                    above(AT, 4),
                    event.phase === 3 ? '최후의 광란' : '깨어난 분노',
                    TEXT_COLORS.phase,
                    1400,
                    44,
                );
                this.#flashAt(above(AT, 2), [1, 0.4, 0.12], 18);
            },
            release: () => {
                const SMASH = event.pattern === 'smash';
                const CENTER = SMASH ? place(boss.targetX, boss.targetY) : AT;
                this.#dust(CENTER, HEAVY_RELEASES.has(event.pattern) ? 28 : 12, 0.8, 4.2);
                if (SMASH) {
                    this.#sparks(above(CENTER, 0.2), 48, 9, [1, 0.4, 0.12], 0.1);
                    this.#flashAt(above(CENTER, 1), [1, 0.4, 0.12], 16);
                }
            },
            'shadow-death': () => {
                this.#sparks(above(AT, 1.1), 32, 5, [0.7, 0.4, 1.0]);
                this.#dust(AT, 12, 0.5, 2);
            },
            victory: () => {
                this.#sparks(above(AT, 1.8), 110, 9, [1, 0.78, 0.45], 0.1);
                this.#dust(AT, 30, 1, 3);
                this.#flashAt(above(AT, 2), [1, 0.75, 0.45], 24);
            },
        };
        HANDLERS[event.type]?.();
    }

    /**
     * @param {THREE.Vector3 | null} aim 마우스가 가리키는 땅. 터치에서는 없습니다.
     * @param {number} airDt 느린 장면에서도 제 속도로 흐르는 공기의 시간(초)
     * @param {THREE.Matrix4} [blade] 화면에 그린 용사의 무기 관절 변환
     */
    tick(view, dt, aim, camera, airDt = dt, blade) {
        this.#flash = Math.max(0, this.#flash - dt * Math.max(30, this.#flash * 7));
        this.light.intensity = this.#flash * LIGHT_SCALE;
        for (const TEXT of this.texts) {
            TEXT.lifeMs -= dt * 1000;
            TEXT.position.y += dt * 0.95;
        }
        this.texts = this.texts.filter((text) => text.lifeMs > 0);
        this.#driftEmbers(dt);
        this.particles.update(dt, camera, airDt);

        this.paint.begin();
        if (this.#pressure) {
            const pulse = this.#pressure;
            pulse.age += dt;
            const t = clamp01(pulse.age / 0.36);
            const radius = 0.72 + (2 + pulse.force * 5) * (1 - (1 - t) ** 2);
            const center = above(pulse.at, 0.14 + 0.28 * t);
            const bright = withAlpha(EDGE, (1 - t) ** 2 * pulse.force * 0.84);
            this.paint.arc(center, radius * 0.66, radius, 0, TAU, withAlpha(EDGE, 0), bright);
            this.paint.circle(center, radius, radius + 0.055, bright);
            if (t >= 1) {
                this.#pressure = null;
            }
        }
        if (view.status !== 'dead' && !this.cinematic) {
            this.#heroMarker(view.hero, aim);
            const h = view.hero,
                p = place(h.x, h.y, (h.ground ?? 0) + 0.08),
                cyan = paintColor(0.3, 1, 0.92);
            if (h.air) {
                this.paint.circle(p, 0.42, 0.5, cyan);
                if (h.leapPower) {
                    this.#slipstream(h, p);
                } else {
                    this.paint.line(p, above(p, h.z), 0.035, withAlpha(cyan, 0.55));
                }
                if (h.air === 2) {
                    const radius = metres(weaponAttack(h, true, 7).radius);
                    this.paint.circle(p, radius - 0.09, radius, cyan);
                }
            }
            if (h.landingMs > 0 && h.air === 0) {
                const r = ((0.33 - h.landingMs / 1000) * metres(weaponAttack(h, true, 7).radius)) / 0.33;
                this.paint.circle(p, Math.max(0, r - 0.14), r, withAlpha(cyan, (h.landingMs / 1000) * 3));
            }
        }
        this.indicators.draw(view, camera, this.cinematic);
        if (this.cinematic) {
            if (view.status === 'fighting' && view.hero.attack) {
                this.#introSlash(view.hero);
            }
        } else if (view.status === 'fighting' && view.hero.weapon !== UNARMED && blade && dt > 0) {
            this.#blade.draw(this.paint, view.hero, blade, camera, dt);
        } else {
            this.#blade.reset();
        }
        this.paint.end();
    }

    #slipstream(h, ground) {
        // Short, tapered wakes trace the actual launch direction. At the
        // apex they stream behind the shoulders, on descent they lift up.
        const flow = new THREE.Vector3(metres(h.vx), h.vz, metres(h.vy));
        const strength = clamp01((flow.length() - 30) / 155);
        if (!strength) {
            return;
        }
        flow.normalize();
        const side = directionOf(h.angle + Math.PI / 2);
        for (const sign of [-1, 1]) {
            const origin = above(ground, h.z + 1.16);
            let lastA, lastB, lastColor;
            for (let i = 0; i <= 12; i++) {
                const t = i / 12;
                const swell = Math.sin(Math.PI * t);
                const span = 0.36 + 0.45 * t + swell * 0.12;
                const mid = along(origin, flow, -t * (1.4 + 4 * strength));
                mid.y += 0.12 * t * Math.sin(h.moveTimeMs / 65 - 8 * t + sign);
                const width = (0.025 + 0.036 * strength) * swell;
                const a = along(mid, side, sign * (span - width));
                const b = along(mid, side, sign * (span + width));
                const color = withAlpha(SLASH, 0.76 * strength * swell * (1 - t));
                if (i) {
                    this.paint.quad(lastA, lastB, b, a, lastColor, lastColor, color, color);
                }
                lastA = a;
                lastB = b;
                lastColor = color;
            }
        }
    }

    #driftEmbers(dt) {
        const R = this.#random;
        if (dt > 0 && R.next() < dt * 14) {
            this.particles.emit('embers', {
                position: new THREE.Vector3(R.range(-9, 9), 0.1, R.range(-9, 7)),
                velocity: new THREE.Vector3(R.range(-0.3, 0.3), R.range(0.2, 0.6), -0.1),
                color: [1, 0.5, 0.2],
                opacity: 0.75,
                size: R.range(0.025, 0.055),
                life: R.range(3, 6),
            });
        }
    }

    #heroMarker(hero, aim) {
        const { paint: PAINT } = this;
        const AT = place(hero.x, hero.y, (hero.ground ?? 0) + 0.05);
        const RING = hero.invulnerableMs > 0 ? paintColor(0.55, 1, 0.82, 0.85) : paintColor(0.75, 0.95, 0.82, 0.32);
        const FORWARD = directionOf(hero.angle);
        PAINT.circle(AT, 0.36, 0.41, RING);
        PAINT.line(along(AT, FORWARD, 0.44), along(AT, FORWARD, 0.7), 0.16, RING, withAlpha(RING, 0));
        if (hero.parryMs > 0) {
            const START = -Math.PI / 2;
            PAINT.circle(AT, 0.1, 0.72, paintColor(1, 0.86, 0.3, 0.2));
            PAINT.arc(AT, 0.72, 0.8, START, START + (TAU * hero.parryMs) / PARRY.windowMs, YELLOW_LIGHT);
        }
        if (hero.parryFlashMs > 0) {
            const PROGRESS = 1 - hero.parryFlashMs / PARRY_FLASH_MS;
            const RADIUS = 0.7 + PROGRESS * 2.2;
            PAINT.circle(AT, RADIUS, RADIUS + 0.14 * (1 - PROGRESS), paintColor(1, 0.93, 0.55, 1 - PROGRESS));
        }
        if (hero.dodgeMs > 0) {
            const BACK = directionOf(Math.atan2(hero.dodgeY, hero.dodgeX)).negate();
            const FROM = above(AT, 0.5);
            const WIND = paintColor(0.6, 1, 0.85, 0.35);
            PAINT.line(FROM, along(FROM, BACK, 1.7), 0.5, WIND, withAlpha(WIND, 0));
        }
        if (aim) {
            PAINT.circle(above(aim, 0.05), 0.09, 0.13, paintColor(1, 0.95, 0.8, 0.65));
        }
    }

    #introSlash(hero) {
        const { paint: PAINT } = this;
        const { timeMs: TIME_MS, angle: ANGLE } = hero.attack;
        const WEAPON = ATTACKS.light;
        const LINGER_MS = 60;
        if (TIME_MS < WEAPON.startMs || TIME_MS > WEAPON.endMs + LINGER_MS) {
            return;
        }
        const PROGRESS = clamp01((TIME_MS - WEAPON.startMs) / (WEAPON.endMs - WEAPON.startMs));
        const FADE = 1 - clamp01((TIME_MS - WEAPON.endMs) / LINGER_MS);
        const FIRST = ANGLE + WEAPON.halfAngle;
        const LEAD = FIRST - 2 * WEAPON.halfAngle * PROGRESS;
        const TAIL = Math.min(FIRST, LEAD + 1.35);
        const RADIUS = metres(WEAPON.radius);
        const CORE = paintColor(0.72, 1, 0.9, 0.62 * FADE);
        const CLEAR = withAlpha(CORE, 0);
        const CENTER = place(hero.x, hero.y, (hero.ground ?? 0) + 1.05 + hero.z);
        PAINT.arc(CENTER, RADIUS * 0.35, RADIUS * 0.97, TAIL, LEAD, CLEAR, CORE, 0);
        PAINT.arc(CENTER, RADIUS * 0.93, RADIUS, TAIL, LEAD, paintColor(1, 1, 0.94, FADE), undefined, 0);
        // 땅에는 실제로 닿는 부채꼴을 그립니다.
        const LAST = ANGLE - WEAPON.halfAngle;
        PAINT.arc(
            place(hero.x, hero.y, (hero.ground ?? 0) + 0.05),
            0.4,
            RADIUS,
            LAST,
            FIRST,
            CLEAR,
            withAlpha(CORE, 0.16 * FADE),
        );
    }
}

// Render the same windups, attack areas and shadow cues at either camera size.
export class AttackIndicators {
    constructor(paint) {
        this.paint = paint;
    }

    draw(view, camera, cinematic = false) {
        if (view.status !== 'won') {
            if (!cinematic) {
                this.#warning(view.boss);
                this.#hazards(view.hazards ?? []);
                for (const s of view.shadows ?? []) {
                    if (s.hp > 0) {
                        markShadow(this.paint, s, view, camera);
                        if (!s.spawning && !s.reaction) {
                            this.#warning(s, SHADOW_ATTACKS);
                            this.#impact(s, SHADOW_ATTACKS);
                        }
                    }
                }
            }
            this.#impact(view.boss);
        }
    }

    #shield(boss) {
        const at = place(boss.x, boss.y, GROUND + boss.z);
        const radius = metres(boss.radius ?? WARDEN_RADIUS) + 0.45;
        const height = 2.75 * WARDEN_SCALE;
        const start = boss.angle - Math.PI / 3;
        const end = boss.angle + Math.PI / 3;
        const TOP = above(at, height);
        const low = withAlpha(SHIELD, 0.34),
            high = withAlpha(SHIELD, 0.06);
        for (let i = 0; i < 16; i++) {
            const dir = (j) => directionOf(start + ((end - start) * j) / 16);
            const a = dir(i),
                b = dir(i + 1);
            this.paint.quad(
                along(at, a, radius),
                along(at, b, radius),
                along(TOP, b, radius),
                along(TOP, a, radius),
                low,
                low,
                high,
                high,
            );
        }
        this.paint.arc(at, radius - 0.11, radius, start, end, SHIELD);
        this.paint.arc(TOP, radius - 0.04, radius, start, end, withAlpha(SHIELD, 0.65));
        for (const angle of [start, boss.angle, end]) {
            const p = along(at, directionOf(angle), radius);
            const width = directionOf(angle + Math.PI / 2).multiplyScalar(0.024);
            this.paint.quad(
                p.clone().sub(width),
                p.clone().add(width),
                above(p, height).add(width),
                above(p, height).sub(width),
                SHIELD,
                SHIELD,
                low,
                low,
            );
        }
    }

    #warning(boss, attacks = BOSS_ATTACKS) {
        if (boss.shieldMs > 0) {
            this.#shield(boss);
        }
        if (boss.burstMs > 0) {
            const at = place(boss.x, boss.y, GROUND);
            const radius = metres(WARDEN_RADIUS) + 0.25;
            this.paint.circle(at, radius - 0.08, radius, paintColor(0.25, 1, 0.67, 0.75));
            this.paint.arc(
                above(at, 0.03),
                radius + 0.1,
                radius + 0.18,
                -Math.PI / 2,
                -Math.PI / 2 + (TAU * boss.burstMs) / 2100,
                paintColor(0.55, 1, 0.8),
            );
        }
        const CHARGING = boss.state === 'windup';
        if (!CHARGING && boss.state !== 'active') {
            return;
        }
        const SPEC = attackSpec(boss, attacks);
        const PROGRESS = clamp01(1 - boss.timerMs / boss.durationMs);
        const BASE = SPEC.parryable ? YELLOW : RED;
        const STYLE = {
            charging: CHARGING,
            progress: PROGRESS,
            radius: metres(SPEC.radius),
            fill: withAlpha(BASE, CHARGING ? 0.14 + PROGRESS * 0.24 : 0.42),
            line: withAlpha(BASE, 0.95),
            light: SPEC.parryable ? YELLOW_LIGHT : RED_LIGHT,
            at: place(boss.originX, boss.originY, GROUND),
        };
        const DRAW = {
            cleave: () => this.#warnCleave(boss, SPEC, STYLE),
            jab: () => this.#warnCleave(boss, SPEC, STYLE),
            rush: () => this.#warnRush(boss, STYLE),
            wave: () => {
                if (boss.shadow || boss.variantId || CHARGING) {
                    this.#warnWave(boss, STYLE, SPEC);
                }
            },
            smash: () => this.#warnSmash(boss, STYLE),
            cross: () => this.#warnCross(boss, SPEC, STYLE),
        };
        if (DRAW[boss.pattern]) {
            DRAW[boss.pattern]();
        } else {
            this.#specialWarning(boss, SPEC, STYLE);
        }
        if (boss.variantId === 4 && boss.pattern === 'rush') {
            const start = place(boss.x, boss.y, 0.17);
            const target = place(boss.targetX, boss.targetY, 0.17);
            if (start.distanceToSquared(target) > 0.01) {
                this.paint.line(start, target, 0.09, STYLE.light);
                if (!CHARGING) {
                    this.paint.line(STYLE.at, start, 0.23, withAlpha(STYLE.light, 0), STYLE.light);
                }
            }
        }
        if (CHARGING && boss.variantId === 1 && !boss.second) {
            const outer = STYLE.radius - 0.18;
            this.paint.arc(
                above(STYLE.at, 0.04),
                outer - LINE,
                outer,
                boss.angle - SPEC.halfAngle,
                boss.angle + SPEC.halfAngle,
                STYLE.light,
            );
        }
    }

    #specialWarning(boss, spec, { charging, progress, radius, fill, line, light, at }) {
        const paint = this.paint,
            elapsed = boss.durationMs - boss.timerMs;
        const outline = (p, r, color) => {
            paint.circle(p, r - LINE, r, color);
        };
        if (boss.pattern === 'slam') {
            paint.circle(at, 0, radius, fill);
            outline(above(at, 0.02), radius, line);
            if (charging) {
                outline(above(at, 0.03), radius * progress, light);
            }
        } else if (boss.pattern === 'donut') {
            const inner = metres(spec.inner);
            paint.circle(at, inner, radius, fill);
            outline(above(at, 0.02), radius, line);
            outline(above(at, 0.03), inner, line);
            if (charging) {
                paint.circle(above(at, 0.015), 0, inner, paintColor(0.25, 0.9, 0.6, 0.14));
            }
        } else if (boss.pattern === 'volley' && charging) {
            for (const offset of [-0.25, 0, 0.25]) {
                const dir = directionOf(boss.angle + offset);
                const end = along(at, dir, 6.2);
                paint.line(at, end, 0.08, line, paintColor(1, 0.8, 0.2, 0.05));
                paint.circle(above(along(at, dir, 1.8 + progress * 3.5), 0.12), 0, 0.3, light);
            }
        } else if (boss.pattern === 'wall' && charging) {
            // Show the incoming edge and the entire safe corridor.
            const direction = boss.patternDirection,
                axis = boss.patternAxis,
                gap = boss.patternGap;
            for (const [a, b] of BossPatterns.wallSegments(axis, -direction * (ARENA.radius - 95), gap, spec.gap)) {
                paint.line(place(a.x, a.y, GROUND), place(b.x, b.y, GROUND), 0.65, line);
            }
            const half = Math.sqrt(Math.max(0, ARENA.radius ** 2 - gap ** 2));
            const a = axis
                ? place(ARENA.x + gap, ARENA.y - half, GROUND)
                : place(ARENA.x - half, ARENA.y + gap, GROUND);
            const b = axis
                ? place(ARENA.x + gap, ARENA.y + half, GROUND)
                : place(ARENA.x + half, ARENA.y + gap, GROUND);
            paint.line(a, b, metres(spec.gap) * 0.7, paintColor(0.35, 1, 0.68, 0.13));
        } else if (boss.pattern === 'double') {
            for (let i = 0; i < 2; i++) {
                if (!charging && i === 0 && elapsed > 150) {
                    continue;
                }
                const a = boss.angle + i * Math.PI,
                    current = !charging && BossPatterns.group(boss) === i;
                const color = i === 0 ? RED : paintColor(1, 0.65, 0.2);
                paint.arc(
                    above(at, 0.015 * i),
                    0,
                    radius,
                    a - spec.halfAngle,
                    a + spec.halfAngle,
                    withAlpha(color, current ? 0.55 : 0.18),
                );
                paint.arc(above(at, 0.03), radius - LINE, radius, a - spec.halfAngle, a + spec.halfAngle, color);
            }
        } else if (boss.pattern === 'marks') {
            for (const [i, p] of BossPatterns.marks(boss, spec).entries()) {
                if (!charging && elapsed > i * 580 + 150) {
                    continue;
                }
                const pos = place(p.x, p.y, GROUND + 0.012 * i);
                const color = i === 0 ? RED : i === 1 ? paintColor(1, 0.52, 0.2) : YELLOW;
                const current = !charging && BossPatterns.group(boss) === i;
                paint.circle(pos, 0, radius, withAlpha(color, current ? 0.56 : 0.18));
                outline(above(pos, 0.02), radius, color);
                const inner = radius * (0.2 + 0.18 * i);
                outline(above(pos, 0.04), inner, color);
            }
        } else if (boss.pattern === 'beam') {
            const a = BossPatterns.beamAngle(boss, spec, charging ? 0 : elapsed);
            const end = along(at, directionOf(a), metres(spec.length));
            if (charging) {
                const final = BossPatterns.beamAngle(boss, spec, spec.activeMs);
                paint.arc(
                    at,
                    metres(spec.length) - 0.11,
                    metres(spec.length),
                    boss.angle,
                    final,
                    paintColor(0.76, 0.48, 1, 0.85),
                );
                paint.line(at, end, 0.12, paintColor(0.76, 0.48, 1, 0.9));
                const tip = along(at, directionOf(final), metres(spec.length));
                paint.line(
                    along(tip, directionOf(final + boss.patternDirection * 2.35), 0.55),
                    tip,
                    0.13,
                    paintColor(0.76, 0.48, 1),
                );
            } else {
                paint.capsule(at, end, radius, withAlpha(RED, 0.4), RED_LIGHT);
                paint.line(above(at, 0.65), above(end, 0.65), 0.22, RED_LIGHT);
            }
        }
    }

    #hazards(hazards) {
        const paint = this.paint;
        for (const hazard of hazards) {
            if (hazard.type === 'orb') {
                const at = place(hazard.x, hazard.y, 1.0);
                const color = hazard.friendly ? paintColor(0.25, 1, 0.62) : RED_LIGHT;
                const end = place(hazard.x - hazard.vx * 0.07, hazard.y - hazard.vy * 0.07, 1.0);
                paint.line(end, at, metres(hazard.radius), withAlpha(color, 0.08), color);
                paint.circle(at, 0, metres(hazard.radius), color);
                paint.circle(place(hazard.x, hazard.y, GROUND), 0, metres(hazard.radius), withAlpha(color, 0.4));
            } else if (hazard.type === 'ring') {
                const at = place(hazard.x, hazard.y, GROUND);
                const radius = metres(hazard.radius),
                    width = metres(hazard.width);
                paint.circle(at, radius - width, radius + width, paintColor(0.75, 0.48, 1, 0.75));
                this.#waveCrest(at, radius, paintColor(0.75, 0.48, 1), paintColor(0.95, 0.74, 1));
            } else if (hazard.type === 'wall') {
                const color = paintColor(0.63, 0.35, 1, 0.88);
                for (const [a, b] of BossPatterns.wallSegments(hazard.axis, hazard.x, hazard.gap, hazard.width)) {
                    const start = place(a.x, a.y, GROUND),
                        end = place(b.x, b.y, GROUND);
                    paint.line(start, end, 2 * metres(hazard.radius), withAlpha(color, 0.55));
                    paint.quad(
                        start,
                        above(start, 1.15),
                        above(end, 1.15),
                        end,
                        color,
                        withAlpha(color, 0.12),
                        withAlpha(color, 0.12),
                        color,
                    );
                }
            }
        }
    }

    #warnCleave(boss, spec, { charging, progress, radius, fill, line, light, at }) {
        const { paint: PAINT } = this;
        const [FROM, TO] = [boss.angle - spec.halfAngle, boss.angle + spec.halfAngle];
        const EDGE = at.clone().add(LAYER);
        PAINT.arc(at, 0, radius, FROM, TO, fill);
        PAINT.arc(EDGE, radius - LINE, radius, FROM, TO, line);
        PAINT.line(EDGE, along(EDGE, directionOf(FROM), radius), LINE, line);
        PAINT.line(EDGE, along(EDGE, directionOf(TO), radius), LINE, line);
        if (charging) {
            const REACHED = radius * progress;
            PAINT.arc(along(at, LAYER, 2), Math.max(0, REACHED - LINE), REACHED, FROM, TO, light);
        }
    }

    #warnRush(boss, { charging, progress, radius, fill, line, light, at }) {
        const { paint: PAINT } = this;
        const TARGET = place(boss.targetX, boss.targetY, GROUND);
        const START = charging ? at : place(boss.x, boss.y, GROUND);
        if (TARGET.distanceToSquared(START) < 0.01) {
            return;
        }
        PAINT.capsule(START, TARGET, radius, fill, line);
        if (!charging) {
            return;
        }
        const FORWARD = directionOf(boss.angle);
        const SIDE = new THREE.Vector3(-FORWARD.z, 0, FORWARD.x);
        const LENGTH = TARGET.distanceTo(at);
        for (let x = 1.4; x < LENGTH; x += 1.4) {
            const MARK = x / LENGTH < progress ? light : line;
            const TIP = along(along(at, LAYER, 2), FORWARD, x + 0.22);
            const BACK = along(TIP, FORWARD, -0.36);
            PAINT.line(along(BACK, SIDE, 0.36), TIP, 0.09, MARK);
            PAINT.line(along(BACK, SIDE, -0.36), TIP, 0.09, MARK);
        }
    }

    #warnWave(boss, { charging, progress, radius, fill, line, light, at }, spec) {
        const { paint: PAINT } = this;
        const [EDGE, TOP] = [along(at, LAYER, 1), along(at, LAYER, 2)];
        if (charging) {
            const SIZE = boss.variantId === 3 ? metres((spec.speed * spec.activeMs) / 1000) : 2.4;
            PAINT.circle(at, 0, SIZE, fill);
            PAINT.circle(EDGE, SIZE - LINE, SIZE, line);
            PAINT.circle(TOP, SIZE * progress - LINE, SIZE * progress, light);
            // 바깥으로 뻗는 눈금은 퍼져 나가는 공격이라는 뜻입니다.
            for (let i = 0; i < 16; i++) {
                const D = directionOf((i * Math.PI) / 8);
                PAINT.line(
                    along(EDGE, D, SIZE + 0.2),
                    along(EDGE, D, SIZE + 0.4 + progress * 0.7),
                    0.09,
                    line,
                    withAlpha(line, 0),
                );
            }
            return;
        }
        const WAVE = metres(boss.waveRadius);
        PAINT.arc(at, Math.max(0, WAVE - 1.1), WAVE, 0, TAU, withAlpha(line, 0), withAlpha(line, 0.5));
        PAINT.circle(EDGE, WAVE - radius, WAVE + radius, line);
        PAINT.circle(TOP, WAVE - 0.05, WAVE + 0.05, light);
        this.#waveCrest(at, WAVE, line, light);
    }

    // 퍼지는 충격파가 3D에서도 잘 보이도록 낮은 빛의 벽을 세웁니다.
    #waveCrest(center, radius, line, light) {
        const STEPS = 72;
        const [TOP, BOTTOM] = [withAlpha(line, 0), withAlpha(light, 0.55)];
        const SHIFT = Math.floor(radius * 3);
        const at = (i) => along(center, directionOf((i * TAU) / STEPS), radius);
        const heightAt = (i) => 0.45 + 0.35 * noise((i % STEPS) + SHIFT);
        for (let i = 0; i < STEPS; i++) {
            const [A, B] = [at(i), at(i + 1)];
            this.paint.quad(A, above(A, heightAt(i)), above(B, heightAt(i + 1)), B, BOTTOM, TOP, TOP, BOTTOM);
        }
    }

    #warnSmash(boss, { progress, radius, fill, line, light }) {
        const { paint: PAINT } = this;
        const BRAND = place(boss.targetX, boss.targetY, GROUND);
        const EDGE = along(BRAND, LAYER, 1);
        PAINT.circle(BRAND, 0, radius, fill);
        PAINT.circle(EDGE, radius - LINE, radius, line);
        PAINT.circle(along(BRAND, LAYER, 2), radius * progress - LINE, radius * progress, light);
        for (let i = 0; i < 4; i++) {
            const D = directionOf((i * Math.PI) / 2 + Math.PI / 4);
            PAINT.line(along(EDGE, D, 0.35), along(EDGE, D, 0.95), 0.08, line);
        }
    }

    #warnCross(boss, spec, { charging, progress, radius, fill, line, light, at }) {
        const ARM = metres(spec.length);
        for (let i = 0; i < 2; i++) {
            const D = directionOf(boss.angle + (i * Math.PI) / 2);
            const CENTER = along(at, LAYER, i);
            this.paint.capsule(along(CENTER, D, -ARM), along(CENTER, D, ARM), radius, fill, line);
            if (charging) {
                const TOP = along(at, LAYER, 3);
                this.paint.line(along(TOP, D, -ARM * progress), along(TOP, D, ARM * progress), 0.06, light);
            }
        }
    }

    #impact(boss, attacks = BOSS_ATTACKS) {
        const SPEC = attackSpec(boss, attacks);
        const SINCE_MS = boss.durationMs - boss.timerMs;
        let ageMs;
        if (boss.state === 'active') {
            ageMs = SINCE_MS;
        } else if (boss.state === 'recovery' && !boss.parried) {
            ageMs = (SPEC.activeMs ?? 0) + SINCE_MS;
        } else {
            return;
        }
        if (ageMs > IMPACT_MS) {
            return;
        }
        const FADE = 1 - ageMs / IMPACT_MS;
        const RADIUS = metres(SPEC.radius);
        const DRAW = {
            smash: () => this.#cracks(place(boss.targetX, boss.targetY, 0.06), RADIUS * 1.15, FADE),
            wave: () => this.#cracks(place(boss.originX, boss.originY, 0.06), 2, FADE),
            rush: () => {
                if (boss.state === 'recovery') {
                    this.#cracks(place(boss.x, boss.y, 0.06), 1.5, FADE);
                }
            },
            cleave: () => this.#cleaveTrail(boss, SPEC, RADIUS, ageMs),
            cross: () => this.#crossBlast(boss, metres(SPEC.length) * Math.min(1, 0.35 + ageMs / SPEC.activeMs), FADE),
        };
        DRAW[boss.pattern]?.();
    }

    #cleaveTrail(boss, spec, radius, ageMs) {
        const SWEEP = clamp01(ageMs / spec.activeMs);
        const BLADE = 1 - clamp01((ageMs - spec.activeMs) / 200);
        const spin = boss.variantId === 2;
        // Match the physical sweep of the blade, including an ordinary
        // shadow's second, reversed cut.
        const reverse = spin || (boss.shadow ? !!boss.second : !boss.second);
        const FIRST = boss.angle + (spin ? 0 : reverse ? -spec.halfAngle : spec.halfAngle);
        const LEAD = FIRST + (reverse ? 1 : -1) * 2 * spec.halfAngle * SWEEP;
        const TAIL = reverse ? Math.max(FIRST, LEAD - 1.6) : Math.min(FIRST, LEAD + 1.6);
        const CENTER = place(boss.originX, boss.originY, boss.shadow ? 0.95 : 1.5);
        const [INNER, OUTER] = [paintColor(1, 0.6, 0.2, 0), paintColor(1, 0.72, 0.3, 0.75 * BLADE)];
        this.paint.arc(CENTER, radius * 0.4, radius, TAIL, LEAD, INNER, OUTER, 0);
        this.paint.arc(CENTER, radius * 0.95, radius, TAIL, LEAD, paintColor(1, 0.96, 0.8, BLADE), undefined, 0);
    }

    #crossBlast(boss, reach, fade) {
        const AT = place(boss.originX, boss.originY, 0.09);
        const CLEAR = paintColor(1, 0.2, 0.1, 0);
        for (let i = 0; i < 4; i++) {
            const END = along(AT, directionOf(boss.angle + (i * Math.PI) / 2), reach);
            this.paint.line(AT, END, 0.24, paintColor(1, 0.7, 0.55, fade), paintColor(1, 0.3, 0.2, 0));
            this.paint.quad(
                AT,
                above(AT, 1.1 * fade),
                above(END, 0.3 * fade),
                END,
                paintColor(1, 0.55, 0.35, 0.7 * fade),
                CLEAR,
                CLEAR,
                paintColor(1, 0.4, 0.25, 0.4 * fade),
            );
        }
    }

    #cracks(at, radius, fade) {
        const { paint: PAINT } = this;
        const DARK = paintColor(0.02, 0.015, 0.01, 0.85 * fade);
        const GLOW = paintColor(1, 0.5, 0.18, fade);
        const BENDS = [0.17, -0.12, 0];
        for (let i = 0; i < 9; i++) {
            const ANGLE = (i * TAU) / 9 + noise(i + 82) * 0.28;
            const LENGTH = radius * (0.6 + noise(i + 210) * 0.4);
            let from = at;
            BENDS.forEach((bend, j) => {
                const NEXT = along(at, directionOf(ANGLE + bend), (LENGTH * (j + 1)) / 3);
                PAINT.line(from, NEXT, 0.15 / (j + 1) + 0.03, DARK);
                PAINT.line(above(from, 0.01), above(NEXT, 0.01), 0.05 / (j + 1) + 0.012, GLOW);
                from = NEXT;
            });
        }
        const RING = radius * (1.1 - fade * 0.9);
        PAINT.circle(at, RING, RING + 0.12 * fade, paintColor(0.9, 0.72, 0.5, 0.6 * fade));
    }
}
