// 오프닝 영상입니다. 게임의 배경, 인물, 전투 규칙으로 그 자리에서 연기합니다.
// 장면이 바뀌는 시각은 음악(assets/intro.aac)과 맞춰져 있습니다.
import * as THREE from 'three';
import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { createBattle, stepBattle } from '../sim/core.js';
import { STEP_MS, TICK_TIME } from '../sim/frame.js';
import { createPhysics } from '../sim/physics.js';
import { DUSK, GARDEN, MARCH, MOURNING, SIEGE } from '../view/looks.js';
import { headingToward } from '../view/npc-view.js';
import { clamp01, lerp, place, turn } from '../view/space.js';
import { Camera, countOf, spot } from './film.js';

export const INTRO_LENGTH = 67;
/** 음악이 시작되기 전, 어둠 속에서 기다리는 시간(초) */
const LEAD_IN = 0.4;
/** 소리와 그림이 이만큼(초) 어긋나면 음악의 시각에 맞춥니다. */
const DRIFT_LIMIT = 0.12;
const FACING_DOWN = Math.PI / 2;
const FACING_UP = -Math.PI / 2;
const STILL = ['village', 'empty', 'townsfolk'];
const EMPTY_VILLAGE = ['village', 'empty'];
const LAST_TICKS = TICK_TIME.ceilTicks(1250);
const SMASH = { raise: 0.9, hit: 2.1, active: 0.2, hold: 0.36, end: 5 };
const UP = new THREE.Vector3(0, 1, 0);

const above = (point, height) => point.clone().setY(point.y + height);

// 짧은 전투를 한 번 계산한 뒤 마지막 1.25초를 재생합니다.
// 영상 도중 건너뛰거나 다시 봐도 물리 월드는 남지 않습니다.
function recordDefeat(killer) {
    const FIGHT = createBattle();
    const { hero, boss } = FIGHT;
    // 무덤으로 이어지는 오프닝의 마지막 일격만 재연한다.
    // The scripted close-up starts midway through the approach.
    hero.y = 588;
    boss.y = 300;
    hero.hp = 1;
    boss.plan = { pattern: killer, forward: 1, side: 0 };
    boss.timerMs = boss.durationMs = 650;
    const PHYSICS = createPhysics();
    const frames = [];
    try {
        let remainder = 0;
        let attackClock = 0;
        while (FIGHT.timeMs < 6000 && FIGHT.status === 'fighting') {
            const dtMs = TICK_TIME.fires(remainder, 1);
            remainder = TICK_TIME.every(remainder, 1);
            const swing = TICK_TIME.fires(attackClock, 420) > 0;
            attackClock = TICK_TIME.every(attackClock, 420);
            const DISTANCE = M.hypot(boss.x - hero.x, boss.y - hero.y);
            const APPROACH = killer === 'rush' ? 195 : 75;
            const input = {
                moveY: DISTANCE > APPROACH ? -1 : 0,
                aimX: boss.x,
                aimY: boss.y,
                attackPressed: DISTANCE < 100 && swing,
            };
            stepBattle(FIGHT, input, dtMs, PHYSICS);
            frames.push({
                timeMs: FIGHT.timeMs,
                status: FIGHT.status,
                hero: { ...hero, attack: hero.attack && { ...hero.attack } },
                boss: { ...boss },
                events: FIGHT.events.slice(),
            });
        }
    } finally {
        PHYSICS.free();
    }
    return { frames: frames.slice(-LAST_TICKS - 1), grave: place(hero.x, hero.y) };
}

export class IntroScene {
    #shots = [];
    #current = -1;
    #time = 0;
    #battle = createBattle();
    /** 전투 규칙이 직접 시간을 재는 장면인지 */
    #fighting = false;
    #slow = 1;
    #hot = false;
    #marched = 0;
    #beat = 0;

    /** @param {import('../view/stage.js').Stage} stage */
    constructor(stage) {
        this.stage = stage;
        this.camera = new Camera(stage, { smoothness: 0.55, shakeScale: 0.5 });
        this.#script();
    }

    enter({ leadIn = LEAD_IN } = {}) {
        this.#current = -1;
        this.#time = -leadIn;
        this.stage.effects.cinematic = true;
        this.stage.hero.rig.unarmed = false;
        this.stage.hero.silhouette.visible = false;
        this.#advance(0);
    }

    get finished() {
        return this.#time >= INTRO_LENGTH;
    }

    /** @param {number | null} musicTime 음악이 흐른 시간(초). 소리가 없으면 null입니다. */
    update(dt, musicTime) {
        this.#time += dt;
        if (musicTime !== null && Math.abs(musicTime - this.#time) > DRIFT_LIMIT) {
            this.#time = musicTime;
        }
        if (!this.finished) {
            this.#advance(dt);
        }
    }

    /** 자막과 화면 가림에 쓰는 지금 장면의 시각 */
    state() {
        const NOW = Math.max(0, this.#time);
        const END = this.#shots[this.#current + 1]?.start ?? INTRO_LENGTH;
        const { start, caption, cut = false, sharp = cut } = this.#shots[this.#current];
        const TITLE = this.#current === this.#shots.length - 1;
        return { time: this.#time, local: NOW - start, left: END - NOW, caption, cut, sharp, title: TITLE };
    }

    // ------------------------------------------------------------ 대본

    #set(look, show) {
        this.stage.dress(look, show);
        this.#battle = createBattle();
        this.#fighting = false;
        this.#slow = 1;
        this.#marched = 0;
        this.#hot = look === SIEGE || look === MARCH;
        this.stage.hero.wearCloak(0);
    }

    #placeBoss(x, y) {
        Object.assign(this.#battle.boss, { x, y, angle: FACING_DOWN, state: 'idle', phase: 2 });
        this.stage.boss.view.reset(this.#battle);
    }

    #placeHero(y) {
        Object.assign(this.#battle.hero, { y, angle: FACING_UP });
        this.stage.hero.view.reset(this.#battle);
    }

    #add(start, caption, enter, tick, options) {
        this.#shots.push({ start, caption, enter, tick, ...options });
    }

    #script() {
        const { camera: CAMERA } = this;
        const FIELD = [
            [spot(-3.4, 5.2, -13), spot(2.6, 8.4, -18)],
            [spot(0, 1.2, 8), spot(0, 0.8, 9)],
        ];

        // 1. 평화
        this.#add(
            0,
            '잿빛 마을. 한때는 평화로운 곳이었다.',
            () => {
                this.#set(DUSK, STILL);
                this.stage.townsfolk.forEach(({ root, start }) => {
                    root.position.copy(start.position);
                    root.quaternion.copy(start.quaternion);
                });
            },
            (_t, p) => {
                CAMERA.move(
                    [place(700, 790, 6.2), place(610, 640, 3.6)],
                    [place(540, 330, 1.2), place(540, 300, 1.4)],
                    p,
                );
            },
        );

        // 2. 정원 문을 지나오는 파수꾼
        this.#add(
            6.5,
            '어느 날, 파수꾼이 마을을 침공했다.',
            () => {
                this.#set(SIEGE, [...EMPTY_VILLAGE, 'fires', 'boss']);
                this.#placeBoss(560, 22);
            },
            (t, p) => {
                this.#battle.boss.y = 22 + t * 36;
                const BEAT = Math.floor(t / 0.95);
                if (BEAT !== this.#beat) {
                    this.#beat = BEAT;
                    CAMERA.shake = 0.07;
                }
                CAMERA.move(
                    [place(650, 372, 0.6), place(634, 344, 0.7)],
                    [place(562, 100, 2), place(562, 180, 2.3)],
                    p,
                    38,
                );
            },
        );

        // 3. 불타는 마을
        this.#addBurning(11.5);

        // 4~5. 도전자들
        this.#add(
            17.5,
            '그를 쓰러뜨리는 자만이 용사가 된다.',
            () => this.#set(MARCH, ['field', 'siegeGlow', 'crowd']),
            (t, p) => {
                const FRONT = 13 + t * 0.85;
                CAMERA.move(
                    [spot(2.3, 0.75, FRONT + 3.4), spot(0.2, 1.05, FRONT + 4.2)],
                    [spot(0, 1.05, FRONT - 1), spot(-0.5, 1.15, FRONT - 1)],
                    p,
                );
            },
        );
        this.#add(
            22,
            '수많은 사람들이 검을 들었다.',
            () => {
                this.#set(MARCH, ['field', 'siegeGlow', 'crowd', 'boss']);
                this.#placeBoss(560, -690);
                this.#marched = 4.5;
            },
            (_t, p) => CAMERA.move(...FIELD, p),
        );

        // 6~8. 한 사람씩 쓰러집니다. 게임의 규칙으로 벌이는 진짜 전투입니다.
        this.#addDefeat(28.5, '한 사람이 쓰러지고', { cloak: 1, killer: 'rush', side: 1 });
        this.#addDefeat(31.5, '또 한 사람이 쓰러지고', { cloak: 2, killer: 'cleave', side: -1 }, { cut: true });
        this.#addDefeat(34.5, '그다음 사람도 쓰러졌다.', { cloak: 3, killer: 'smash', side: 1 }, { cut: true });

        // 9. 무덤으로 가득한 같은 벌판
        this.#add(
            38,
            '남은 것은 수많은 패배자들의 무덤.',
            () => this.#set(MOURNING, ['field', 'siegeGlow', 'fieldGraves']),
            (_t, p) => CAMERA.move(...FIELD, p),
            { sharp: true },
        );

        // 10. 비어 있는 받침대
        this.#add(
            45,
            '용사의 자리는 단 하나. 아직 비어 있다.',
            () => this.#set(DUSK, EMPTY_VILLAGE),
            (_t, p) => {
                const CENTER = place(560, 323);
                const AT = spot(0, 0, lerp(5.4, 4.4, p))
                    .applyQuaternion(turn(0, lerp(152, 206, p)))
                    .add(CENTER);
                CAMERA.move([above(AT, 3.1), above(AT, 2.9)], [above(CENTER, 1.25), above(CENTER, 1.35)], p, 36);
            },
        );

        // 11. 그 모두를 지나 걸어가는 마지막 한 사람
        this.#add(
            50.5,
            '수많은 패배자들 위에 설, 오직 한 사람.',
            () => {
                this.#set(MOURNING, ['field', 'siegeGlow', 'fieldGraves', 'hero', 'boss']);
                this.#placeBoss(560, -640);
                this.#placeHero(640);
            },
            (t, p) => {
                const { hero: HERO } = this.#battle;
                HERO.y = 640 - t * 74;
                HERO.walk = t * 5.6;
                const AT = place(560, HERO.y);
                CAMERA.move(
                    [spot(0.9, 0.95, -2.7).add(AT), spot(0, 3.1, -6.4).add(AT)],
                    [spot(0.1, 1.15, 3).add(AT), spot(0, 1.7, 6).add(AT)],
                    p,
                );
            },
        );

        // 12. 마주 선 둘
        this.#add(
            56.5,
            '이제, 당신의 차례다.',
            () => {
                this.#set(GARDEN, ['arena', 'hero', 'boss']);
                this.#placeBoss(560, 262);
                this.#battle.boss.phase = 1;
                this.#placeHero(455);
            },
            (t, p) => {
                if (t > 1.6) {
                    this.#battle.boss.phase = 2;
                }
                if (t > 1.6 && t < 1.7) {
                    CAMERA.shake = Math.max(CAMERA.shake, 0.12);
                }
                const HERO_AT = place(560, 455);
                CAMERA.move(
                    [spot(1.25, 0.85, -2.7).add(HERO_AT), spot(0.85, 0.95, -1.9).add(HERO_AT)],
                    [place(560, 262, 1.7), place(560, 262, 2.05)],
                    p,
                    38,
                );
            },
        );

        // 13. 제목
        this.#add(
            61,
            null,
            () => this.#set(GARDEN, []),
            () => {},
        );
    }

    #addBurning(start) {
        const { camera: CAMERA } = this;
        let struck = false;
        let runners = [];
        this.#add(
            start,
            '집은 불타고, 사람들은 달아났다.',
            () => {
                this.#set(SIEGE, [...EMPTY_VILLAGE, 'fires', 'boss', 'townsfolk']);
                this.#placeBoss(560, 396);
                struck = false;
                const COUNT = this.stage.townsfolk.length;
                runners = this.stage.townsfolk.map(({ root }, i) => {
                    const ANGLE = ((-150 + (i * 300) / (COUNT - 1)) * Math.PI) / 180;
                    const FROM = place(560 + Math.sin(ANGLE) * 96, 470 - Math.cos(ANGLE) * 34);
                    return { root, from: FROM, away: FROM.clone().sub(place(560, 420)).setY(0).normalize() };
                });
            },
            (t, p) => {
                const { boss: BOSS } = this.#battle;
                this.#smashGround(BOSS, t);
                if (t >= SMASH.hit && !struck) {
                    struck = true;
                    CAMERA.shake = 0.5;
                    this.stage.effects.handle(
                        { type: 'release', pattern: 'smash', x: BOSS.x, y: BOSS.y },
                        this.#battle,
                    );
                }
                runners.forEach(({ root, from, away }, i) => {
                    const RUN = Math.max(0, t - 0.25 - i * 0.05) * (2.6 + (i % 3) * 0.4);
                    const SWAY = Math.sin(t * 11 + i);
                    root.position.copy(from).addScaledVector(away, RUN);
                    root.position.y += Math.abs(SWAY) * 0.12;
                    root.quaternion.copy(turn(0, headingToward(away))).multiply(turn(13, 0, SWAY * 7));
                });
                CAMERA.move(
                    [place(690, 700, 3.4), place(650, 660, 2.9)],
                    [place(560, 400, 1.5), place(560, 410, 1.6)],
                    p,
                    42,
                );
            },
        );
    }

    /** 칼을 들어 올려 내리꽂고, 꽂은 자세로 멈춥니다. */
    #smashGround(boss, t) {
        const { raise: RAISE, hit: HIT, active: ACTIVE, hold: HOLD, end: END } = SMASH;
        Object.assign(boss, { pattern: 'smash', targetX: 560, targetY: 462 });
        if (t < RAISE) {
            Object.assign(boss, { state: 'idle', y: 384 + t * 14 });
        } else if (t < HIT) {
            Object.assign(boss, { state: 'windup', durationMs: (HIT - RAISE) * 1000, timerMs: (HIT - t) * 1000 });
        } else if (t < HIT + ACTIVE) {
            Object.assign(boss, { state: 'active', durationMs: ACTIVE * 1000, timerMs: (HIT + ACTIVE - t) * 1000 });
        } else {
            const TIMER = Math.max(0.01, END - t);
            const HELD = Math.min(t - HIT - ACTIVE, HOLD);
            Object.assign(boss, { state: 'recovery', timerMs: TIMER * 1000, durationMs: (TIMER + HELD) * 1000 });
        }
    }

    #addDefeat(start, caption, { cloak, killer, side }, options) {
        const { camera: CAMERA } = this;
        let fight;
        // 첫 물리 계산 비용이 컷 전환을 멈추지 않도록 장면 구성 때 준비합니다.
        const clip = recordDefeat(killer);
        let tick;
        let pendingMs;
        let eye;

        const enter = () => {
            this.#set(GARDEN, ['arena', 'hero', 'boss']);
            this.#fighting = true;
            this.stage.hero.wearCloak(cloak);
            fight = this.#battle;
            const first = clip.frames[0];
            Object.assign(fight.hero, first.hero);
            Object.assign(fight.boss, first.boss);
            fight.timeMs = first.timeMs;
            this.stage.hero.view.reset(fight);
            this.stage.boss.view.reset(fight);
            tick = pendingMs = 0;
            eye = this.#openSide(fight, clip.grave, side);
        };

        const run = (dt) => {
            const { frames } = clip;
            pendingMs += dt * 1000 * this.#slow;
            while (pendingMs >= STEP_MS && tick + 1 < frames.length) {
                pendingMs -= STEP_MS;
                tick++;
                for (const event of frames[tick].events) {
                    this.stage.effects.handle(event, frames[tick]);
                    if (event.type === 'hurt') {
                        CAMERA.shake = 0.4;
                        this.#slow = 0.45;
                    }
                }
            }
            const current = frames[tick];
            const next = frames[tick + 1] ?? current;
            const blend = clamp01(pendingMs / STEP_MS);
            fight.timeMs = current.timeMs + pendingMs;
            fight.status = current.status;
            for (const name of ['hero', 'boss']) {
                const body = Object.assign(fight[name], current[name]);
                for (const axis of ['x', 'y', 'z']) {
                    body[axis] = lerp(current[name][axis], next[name][axis], blend);
                }
            }
        };

        this.#add(
            start,
            caption,
            enter,
            (_t, p, dt) => {
                run(dt);
                const BETWEEN = place(fight.hero.x, fight.hero.y).lerp(place(fight.boss.x, fight.boss.y), 0.42);
                CAMERA.move(
                    [above(eye, 1.9), above(eye.clone().lerp(clip.grave, 0.16), 1.5)],
                    [above(BETWEEN, 1.6), above(BETWEEN, 1.35)],
                    p,
                    54,
                );
            },
            options,
        );
    }

    /** 돌기둥에 가리지 않는, 경기장 안쪽의 트인 자리를 고릅니다. */
    #openSide({ boss }, grave, side) {
        const LINE = place(boss.x, boss.y).sub(grave).setY(0);
        if (LINE.lengthSq() > 0.1) {
            LINE.normalize();
        } else {
            LINE.set(0, 0, -1);
        }
        // 좌우가 뒤집힌 좌표계라, 원본과 같은 쪽을 보려면 외적의 순서도 뒤집습니다.
        const ACROSS = new THREE.Vector3().crossVectors(LINE, UP).multiplyScalar(side);
        if (ACROSS.dot(grave) > 0) {
            ACROSS.negate();
        }
        return grave.clone().addScaledVector(ACROSS, 4.6).addScaledVector(LINE, -2.2);
    }

    // ------------------------------------------------------------ 재생

    #advance(dt) {
        const { stage: STAGE, camera: CAMERA } = this;
        const NOW = Math.max(0, this.#time);
        const NEXT = this.#shots.findLastIndex(({ start }) => start <= NOW);
        if (NEXT !== this.#current) {
            this.#current = NEXT;
            this.#beat = 0;
            CAMERA.shake = 0;
            this.#shots[NEXT].enter();
        }
        const { start: START, tick } = this.#shots[NEXT];
        const END = this.#shots[NEXT + 1]?.start ?? INTRO_LENGTH;
        const LOCAL = NOW - START;
        STAGE.time.value += dt;
        tick(LOCAL, clamp01(LOCAL / (END - START)), dt);

        const ACTION_DT = dt * this.#slow;
        if (!this.#fighting) {
            this.#battle.timeMs += dt * 1000;
        }
        for (const NAME of ['boss', 'hero']) {
            if (STAGE.isVisible(NAME)) {
                STAGE[NAME].view.tick(this.#battle, ACTION_DT);
            }
        }
        if (STAGE.isVisible('crowd')) {
            STAGE.crowd.tick(LOCAL + this.#marched, dt);
        }
        if (STAGE.isVisible('fires')) {
            STAGE.fires.tick(NOW);
        }
        CAMERA.settle(NOW, dt);
        this.#stir(dt);
        STAGE.effects.tick(this.#battle, ACTION_DT, null, STAGE.camera, dt);
    }

    /** 공기 중에 떠다니는 재와 불티, 불길에서 오르는 연기 */
    #stir(dt) {
        const { random: R, effects: EFFECTS, fires: FIRES } = this.stage;
        if (this.#current === this.#shots.length - 1) {
            return;
        }
        for (let i = countOf(R, this.#hot ? 60 : 24, dt); i > 0; i--) {
            EFFECTS.particles.emit('glints', {
                position: this.camera.somewhereAhead(R, -4, 4),
                velocity: spot(
                    R.range(-0.5, 0.2),
                    this.#hot ? R.range(0.2, 1) : R.range(-0.35, -0.05),
                    R.range(-0.3, 0.1),
                ),
                color: this.#hot ? [1, 0.45, 0.15] : [0.55, 0.58, 0.6],
                opacity: this.#hot ? 0.9 : 0.25,
                size: R.range(0.02, 0.055),
                life: R.range(1.6, 3.4),
            });
        }
        if (!this.stage.isVisible('fires')) {
            return;
        }
        for (const { node } of FIRES.flames) {
            if (R.next() > dt * 2.4) {
                continue;
            }
            const SHADE = R.range(0.05, 0.12);
            EFFECTS.particles.emit('smoke', {
                position: above(node.position, 0.9),
                velocity: spot(R.range(-0.5, 0.1), R.range(0.8, 1.7), 0),
                color: [SHADE * 1.5, SHADE, SHADE],
                opacity: 0.42,
                size: R.range(1.1, 2.4),
                life: R.range(2, 3.6),
                spin: R.range(0, Math.PI * 2),
            });
        }
    }
}
