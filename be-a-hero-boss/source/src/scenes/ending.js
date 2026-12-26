// 승리한 뒤의 장면입니다. 쓰러진 파수꾼 뒤의 무덤들, 직접 걸어가는 길, 왕좌, 그리고 마을의 동상.
import * as THREE from 'three';
import { createBattle } from '../sim/core.js';
import { DAWN, MORNING } from '../view/looks.js';
import { FULLY_SHOWN } from '../view/materials.js';
import { headingToward } from '../view/npc-view.js';
import { PoseWriter } from '../view/rig.js';
import { approach, ease, lerp, place, toBattle, turn } from '../view/space.js';
import { Camera, countOf, spot } from './film.js';

/** 왕좌 장면의 시각은 음악(assets/crown.aac)과 맞춰져 있습니다. */
const REVEAL = { cut: 3.8, end: 8.5 };
const CROWN = { seated: 7, named: 12.5, titled: 22, end: 28 };
const RISE = { begin: 1.1, end: 4.2, base: 1.4, height: 3.6 };
const NAME_SHOT = 5.6;
const BOSS_AHEAD = -5;
const BOSS_BODY = 1.45;
const THRONE_AHEAD = 23.2;
const SEAT_HEIGHT = 0.66;
const SIT = { from: 19.6, side: 1.6 };
const AISLE = 1.05;
const WALK = { pace: 2.5, run: 4.4, back: -11, front: 22.1 };
const GRAVES = Array.from({ length: 12 }, (_, i) => `grave${i}`);
const SQUARE = place(560, 323);
const THRONE = spot(0, SEAT_HEIGHT, THRONE_AHEAD);

/** 왕좌는 넓은 계단 세 칸 위에 있습니다. */
const heightAt = (ahead) =>
    0.2 * ease((ahead - 20.85) / 0.3) + 0.24 * ease((ahead - 21.55) / 0.3) + 0.22 * ease((ahead - 22.1) / 0.3);
const near = (center, right, up, ahead) => spot(right, up, ahead).add(center);
const flash = (t, at) => Math.max(0, 1 - Math.abs(t - at) / 0.14) * 0.8;

function lineFor(ahead) {
    if (ahead < -2 || ahead >= SIT.from) {
        return null;
    }
    if (ahead < 6) {
        return '먼저 도전한 이들이 이 길에 잠들어 있다.';
    }
    return ahead < 13 ? '그들의 이름을 밟지 않고는, 누구도 앞으로 나아갈 수 없었다.' : '길의 끝에, 단 하나의 자리.';
}

export class EndingScene {
    #battle = createBattle();
    #writer = new PoseWriter();
    #at = { side: 0, ahead: 0, height: 0 };
    #heading = new THREE.Quaternion();
    #wantedHeading = new THREE.Quaternion();
    #clock = 0;
    #stride = 0;
    #landed = false;
    #inVillage = false;
    /** @type {'reveal' | 'walk' | 'crowning'} */
    part = 'reveal';
    time = 0;
    black = 1;
    caption = null;
    captionAge = 0;

    /** @param {import('../view/stage.js').Stage} stage */
    constructor(stage) {
        this.stage = stage;
        this.camera = new Camera(stage, { smoothness: 0.6, shakeScale: 0.4 });
    }

    /** @param {string} name 동상에 새길 영웅의 이름 */
    enter(name) {
        const { stage: STAGE } = this;
        this.name = name;
        STAGE.dress(DAWN, ['field', 'aisleGraves', 'throne', 'dawnGlow', 'hero', 'boss']);
        STAGE.hero.wearCloak(0);
        STAGE.hero.silhouette.visible = false;
        STAGE.hero.glow.value.setRGB(0, 0, 0);
        STAGE.hero.rig.unarmed = false;
        STAGE.hero.rig.joints.hips.quaternion.identity();
        STAGE.hero.rig.reset();
        const { boss: BOSS } = this.#battle;
        const { x: X, y: Y } = toBattle(spot(0, 0, BOSS_AHEAD));
        Object.assign(BOSS, { x: X, y: Y, angle: Math.PI / 2, hp: 0 });
        this.#battle.status = 'won';
        STAGE.boss.view.reset(this.#battle);
        this.#at = { side: 0.35, ahead: -8.4, height: 0 };
        this.#heading.identity();
        this.#inVillage = this.#landed = false;
        this.camera.shake = 0;
        this.#start('reveal');
        this.update(0, { x: 0, y: 0, fast: false });
    }

    exit() {
        this.stage.hero.rig.unarmed = false;
        this.stage.statue.reveal.value = FULLY_SHOWN;
    }

    /** 길 가운데에서 오른쪽으로, 왕좌 쪽으로 몇 m인지 */
    get heroAt() {
        return this.#at;
    }

    get canSit() {
        return this.part === 'walk' && this.#at.ahead > SIT.from && Math.abs(this.#at.side) < SIT.side;
    }

    get finished() {
        return this.part === 'crowning' && this.time >= CROWN.end;
    }

    /** 이름과 제목을 보여 주는 때. 화면 글자가 이 값을 씁니다. */
    get titleTime() {
        return this.part === 'crowning' ? this.time - CROWN.titled : -1;
    }

    get titleLeft() {
        return CROWN.end - this.time;
    }

    get nameTime() {
        const SHOWN = this.part === 'crowning' && this.time >= CROWN.seated && this.time < CROWN.named;
        return SHOWN ? this.time - CROWN.seated : -1;
    }

    /** 용사가 무덤보다 얼마나 앞에 있는지(m)로 이름의 진하기를 정합니다. */
    nameStones() {
        return this.stage.nameStones.map((position) => {
            const AHEAD = -position.z - this.#at.ahead;
            return { position, alpha: ease((AHEAD + 0.6) / 0.8) * ease((6.2 - AHEAD) / 1.6) };
        });
    }

    beginWalk() {
        if (this.part === 'reveal') {
            this.#start('walk');
        }
    }

    sit() {
        if (this.canSit) {
            this.#start('crowning');
        }
    }

    #start(part) {
        this.part = part;
        this.time = 0;
        this.#say(null);
        if (part === 'crowning') {
            const { rig: RIG } = this.stage.hero;
            this.stage.setVisible('sword', true);
            RIG.unarmed = true;
            RIG.reset();
            turn(0, 180, 0, this.#heading);
        }
    }

    #say(text) {
        if (this.caption !== text) {
            this.caption = text;
            this.captionAge = 0;
        }
    }

    /** @param {{ x: number, y: number, fast: boolean }} move y는 아래(왕좌 반대쪽)입니다. */
    update(dt, move) {
        const { stage: STAGE, camera: CAMERA } = this;
        this.#clock += dt;
        STAGE.time.value += dt;
        this.time += dt;
        this.captionAge += dt;
        if (this.part === 'reveal' && this.time >= REVEAL.end) {
            this.#start('walk');
        }
        this.#battle.time += dt;
        this.black = 0;
        if (this.part === 'reveal') {
            this.#reveal(dt);
        } else if (this.part === 'walk') {
            this.#walk(move, dt);
            this.#say(lineFor(this.#at.ahead));
            this.#follow(dt);
        } else {
            this.#crown(dt);
        }
        if (STAGE.isVisible('boss')) {
            STAGE.boss.view.tick(this.#battle, dt);
        }
        CAMERA.settle(this.#clock, dt);
        this.#drift(dt);
        STAGE.effects.particles.update(dt, STAGE.camera);
    }

    // ------------------------------------------------------------ 용사

    #walk({ x, y, fast }, dt) {
        const { side: SIDE, ahead: AHEAD } = this.#at;
        if (x * x + y * y > 0.01) {
            this.#step(new THREE.Vector3(x, 0, y).normalize(), (fast ? WALK.run : WALK.pace) * dt);
            this.#heading.slerp(turn(0, headingToward({ x, z: y }), 0, this.#wantedHeading), approach(10, dt));
        }
        const MOVED = Math.hypot(this.#at.side - SIDE, this.#at.ahead - AHEAD);
        const SPEED = dt > 0 ? MOVED / dt : 0;
        this.#pose(SPEED, fast, MOVED, dt);
    }

    #step(direction, distance) {
        let side = this.#at.side + direction.x * distance;
        let ahead = this.#at.ahead - direction.z * distance;
        // 쓰러진 파수꾼은 돌아서 갑니다.
        const APART = new THREE.Vector2(side, ahead - BOSS_AHEAD);
        if (APART.length() < BOSS_BODY) {
            APART.x = Math.abs(APART.x) < 0.05 ? 0.05 : APART.x;
            APART.setLength(BOSS_BODY);
            side = APART.x;
            ahead = BOSS_AHEAD + APART.y;
        }
        ahead = Math.min(WALK.front, Math.max(WALK.back, ahead));
        // 파수꾼 뒤로는 무덤이 좁혀 와 길만 남고, 계단에서 다시 넓어집니다.
        const PATH = lerp(3.6, AISLE, ease((ahead + 3.9) / 2));
        const HALF = lerp(PATH, 1.5, ease(ahead - 20.4));
        side = Math.min(HALF, Math.max(-HALF, side));
        this.#at = { side, ahead, height: heightAt(ahead) };
    }

    #placeHero() {
        const { rig: RIG } = this.stage.hero;
        RIG.root.position.copy(spot(this.#at.side, this.#at.height, this.#at.ahead));
        RIG.root.quaternion.copy(this.#heading);
        return RIG;
    }

    #pose(speed, fast, moved, dt) {
        const MOVING = speed > 0.2;
        const STILL = MOVING ? 0 : 1;
        this.#stride += moved * (fast ? 3.6 : 4.9);
        const SWING = MOVING ? Math.sin(this.#stride) * (fast ? 32 : 22) : 0;
        const BREATH = Math.sin(this.#clock * 2.2);
        const LEAN = fast ? 7 : 3;
        this.#writer
            .offset(0, MOVING ? Math.abs(Math.cos(this.#stride)) * 0.05 : -0.02 + BREATH * 0.006)
            .set('body', MOVING ? LEAN : 0)
            .set('torso', 2 + BREATH, SWING * 0.25)
            .set('head', 0, Math.sin(this.#clock * 0.5) * 5)
            .set('armR', -20 - SWING * 0.35, 10, 13)
            .set('armL', -8 + SWING * 0.9, -6, -13)
            .set('weapon', 118)
            .set('legR', SWING + 6 * STILL, 0, 4)
            .set('legL', -SWING - 6 * STILL, 0, -4)
            .set('cape', 12 + Math.min(26, speed * 6) + BREATH * 2);
        this.#writer.speed = 14;
        this.#placeHero().apply(this.#writer, dt);
    }

    #sit(dt) {
        const DOWN = ease((this.time - 0.9) / 1.3);
        const BREATH = Math.sin(this.#clock * 1.8);
        this.#at = { side: 0, ahead: THRONE_AHEAD - lerp(0.62, 0.13, DOWN), height: SEAT_HEIGHT };
        this.#writer
            // 허벅지가 수평이면 낮아진 몸이 무릎을 직각으로 굽힙니다.
            .offset(0, lerp(-0.02, -0.62, DOWN))
            .set('body', 0)
            .set('torso', Math.sin(DOWN * Math.PI) * 24 + DOWN * 2 + BREATH * 0.8)
            .set('head', lerp(8, 3, DOWN) + BREATH * 0.6, Math.sin(this.#clock * 0.6) * 3)
            .set('armR', -14, 0, 13)
            .set('armL', -14, 0, -13)
            .set('weapon', 0)
            .set('legR', lerp(-4, -45, DOWN), 7 * DOWN, 4)
            .set('legL', lerp(4, -45, DOWN), -7 * DOWN, -4)
            .set('cape', 6);
        this.#writer.speed = 30;
        const REST = ease((this.time - 1.7) / 0.7);
        this.#placeHero().apply(this.#writer, dt, ({ armR, armL, foreR, foreL }) => {
            // 두 팔을 팔걸이에 올립니다.
            armR.quaternion.slerp(turn(-4, 0, 27), REST);
            armL.quaternion.slerp(turn(-4, 0, -27), REST);
            foreR.quaternion.slerp(turn(-80, 0, 5), REST);
            foreL.quaternion.slerp(turn(-80, 0, -5), REST);
        });
    }

    // ------------------------------------------------------------ 장면

    #reveal(dt) {
        const { camera: CAMERA, time: T } = this;
        this.#pose(0, false, 0, dt);
        if (T < REVEAL.cut) {
            this.#say('파수꾼이 쓰러졌다.');
            CAMERA.move(
                [spot(2.5, 0.75, -11.6), spot(1.95, 1.05, -10.9)],
                [spot(0, 1.1, -6), spot(0, 1.1, -5.4)],
                T / REVEAL.cut,
                42,
            );
        } else {
            this.#say('그의 뒤에는 수많은 패배자들의 무덤이 있었다.');
            CAMERA.move(
                [spot(-0.5, 1.5, -10.6), spot(0, 4.4, -13.2)],
                [spot(0, 0.9, 0), spot(0, 1, 7)],
                (T - REVEAL.cut) / (REVEAL.end - REVEAL.cut),
                44,
            );
        }
        this.black = Math.max(1 - ease(T / 0.7), flash(T, REVEAL.cut));
    }

    /** 용사의 뒤에서 늘 왕좌 쪽을 봅니다. 그래서 위쪽 키가 왕좌로 가는 길입니다. */
    #follow(dt) {
        const { camera: CAMERA } = this;
        const { side: SIDE, ahead: AHEAD, height: HEIGHT } = this.#at;
        // 파수꾼의 등은 뚫지 않고 넘어갑니다.
        const OVER = 1 - ease((Math.abs(-CAMERA.at.z - BOSS_AHEAD - 0.2) - 1.6) / 1.8);
        const K = approach(3.2, dt);
        CAMERA.at.lerp(spot(SIDE * 0.55, HEIGHT + 2.15 + OVER * 2.1, AHEAD - 4.5), K);
        CAMERA.target.lerp(spot(SIDE * 0.35, HEIGHT + 1.25, AHEAD + 3.2), K);
        CAMERA.setLens(lerp(this.stage.lens, 46, K));
    }

    #crown(dt) {
        const { camera: CAMERA, time: T } = this;
        if (T < CROWN.named) {
            this.#sit(dt);
            this.stage.crownLight = 13 * ease((T - 2.2) / 2.5);
        }
        if (T < CROWN.seated) {
            this.#say(T < 0.4 ? null : '비어 있던 영웅의 왕좌에, 마침내 주인이 앉았다.');
            CAMERA.move(
                [near(THRONE, 2.5, 0.75, -4.4), near(THRONE, 0.7, 0.95, -4.9)],
                [near(THRONE, 0, 0.95, 0), near(THRONE, 0, 1.2, 0)],
                T / CROWN.seated,
                40,
            );
            this.black = 1 - ease(T / 0.35);
        } else if (T < CROWN.named) {
            this.#say(null);
            CAMERA.move(
                [spot(0, 2.6, 15.8), spot(0, 5.8, 7.2)],
                [near(THRONE, 0, 1.1, 0), near(THRONE, 0, 0.4, -1)],
                (T - CROWN.seated) / (CROWN.named - CROWN.seated),
                42,
            );
            this.black = ease((T - CROWN.named + 0.5) / 0.5);
        } else {
            this.#remember(T - CROWN.named);
        }
    }

    #remember(t) {
        const { camera: CAMERA } = this;
        if (!this.#inVillage) {
            this.#inVillage = true;
            this.stage.dress(MORNING, ['village', 'statue', 'bars', 'townsfolk', ...GRAVES]);
        }
        this.#raiseStatue(t);
        const LINE = t < NAME_SHOT ? '그날, 마을 한가운데에 동상이 세워졌다.' : '그 이름은 오래도록 기억될 것이다.';
        this.#say(t < 0.5 ? null : LINE);
        // 동상 전체를 보여 준 다음 발치의 이름을 비춥니다.
        if (t < NAME_SHOT) {
            CAMERA.move(
                [near(SQUARE, -2.6, 1.7, -6.4), near(SQUARE, -0.9, 1.9, -6.2)],
                [near(SQUARE, 0, 2.3, 0), near(SQUARE, 0, 2.4, 0)],
                t / NAME_SHOT,
                54,
            );
        } else {
            CAMERA.move(
                [near(SQUARE, -0.45, 1.35, -2.9), near(SQUARE, 0, 1.6, -4.1)],
                [near(SQUARE, 0, 0.32, -0.5), near(SQUARE, 0, 0.62, -0.2)],
                Math.min(1, (t - NAME_SHOT) / (CROWN.titled - CROWN.named - NAME_SHOT)),
                42,
            );
        }
        const ENDING = ease((this.time - CROWN.titled + 0.7) / 0.7);
        this.black = Math.max(1 - ease(t / 0.6), flash(t, NAME_SHOT), ENDING);
    }

    /** 받침대에서 동상이 빛나는 선을 따라 자라고, 이름이 새겨집니다. */
    #raiseStatue(t) {
        const { stage: STAGE } = this;
        const { random: R } = STAGE;
        const GROWN = Math.min(1, Math.max(0, (t - RISE.begin) / (RISE.end - RISE.begin)));
        const LINE = RISE.base + ease(GROWN) * RISE.height;
        const GROWING = GROWN < 1 ? LINE : FULLY_SHOWN;
        STAGE.statue.reveal.value = t < RISE.begin ? RISE.base - 0.05 : GROWING;
        STAGE.setVisible('empty', t < RISE.begin);
        STAGE.nameplate.show(this.name, ease((t - RISE.end - 0.9) / 1.2));
        if (GROWN > 0 && GROWN < 1) {
            for (let i = 0; i < 3; i++) {
                this.#mote(
                    near(SQUARE, R.range(-0.5, 0.5), LINE, R.range(-0.4, 0.4)),
                    spot(R.range(-0.5, 0.5), R.range(0.2, 1.1), R.range(-0.5, 0.5)),
                    { color: [1, 0.78, 0.35], opacity: 1, size: 0.05 },
                );
            }
        }
        if (GROWN === 1 && !this.#landed) {
            this.#landed = true;
            this.camera.shake = 0.14;
            this.#puff();
        }
        this.#cheer(t);
    }

    #puff() {
        const { effects: EFFECTS, random: R } = this.stage;
        for (let i = 0; i < 26; i++) {
            const [SIDE, AHEAD] = [Math.sin(i * 0.7), Math.cos(i * 0.7)];
            EFFECTS.particles.emit('smoke', {
                position: near(SQUARE, SIDE * 1.1, 0.165, AHEAD * 1.1),
                velocity: spot(SIDE * 1.4, 0.4, AHEAD * 1.4),
                color: [0.6, 0.55, 0.45],
                opacity: 0.35,
                size: R.range(0.4, 0.9),
                life: R.range(0.8, 1.6),
            });
        }
    }

    #cheer(t) {
        const JOY = ease((t - RISE.end) / 0.4);
        this.stage.townsfolk.forEach(({ root }, i) => {
            // 카메라를 가리지 않게 기념비 좌우로 나뉘어 섭니다.
            const SIDE = i % 2 === 0 ? -1 : 1;
            const ANGLE = ((180 + SIDE * (52 + Math.floor(i / 2) * 27)) * Math.PI) / 180;
            const AWAY = 2.75 + (i % 3) * 0.35;
            const HOP = Math.abs(Math.sin(t * (5.4 + (i % 3) * 0.6) + i * 1.3)) * 0.2 * JOY;
            const OUT = spot(Math.sin(ANGLE), 0, Math.cos(ANGLE));
            root.position.copy(SQUARE).addScaledVector(OUT, AWAY);
            root.position.y += HOP;
            turn(0, headingToward(OUT.negate()), 0, root.quaternion);
        });
    }

    #mote(position, velocity, { color, opacity, size }) {
        const { effects: EFFECTS, random: R } = this.stage;
        EFFECTS.particles.emit('glints', { position, velocity, color, opacity, size, life: R.range(1.6, 3.4) });
    }

    #drift(dt) {
        const { random: R } = this.stage;
        for (let i = countOf(R, 34, dt); i > 0; i--) {
            this.#mote(
                this.camera.somewhereAhead(R, -3, 4),
                spot(R.range(-0.3, 0.2), R.range(0.05, 0.45), R.range(-0.2, 0.2)),
                { color: [1, 0.8, 0.45], opacity: 0.55, size: R.range(0.02, 0.045) },
            );
        }
    }
}
