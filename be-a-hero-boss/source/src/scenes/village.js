// 잿빛 마을: 걸어 다니며 말을 걸고, 무덤과 영웅의 기록을 보고, 파수꾼에게 도전하러 갑니다.
import * as THREE from 'three';
import { createBattle } from '../sim/core.js';
import { UNARMED } from '../sim/gear.js';
import { GATE_WAIT_MS } from '../sim/world-map.js';
import { EXITS, GRAVE_SLOTS, LANDMARKS, START } from '../sim/village.js';
import { VillagePeers } from '../view/village-peers.js';
import { createAltar } from '../view/altar.js';
import { VILLAGE } from '../view/looks.js';
import { paintColor } from '../view/paint.js';
import { approach, place, turn } from '../view/space.js';

const CAMERA = { fov: 40, pitch: 47, distance: 16, height: 0.8, rate: 6 };
/** 화면이 마을 밖을 비추지 않게 하는 한계(m) */
const FOCUS_LIMIT = { side: 7, near: 4.2, far: -5.2 };
const VILLAGERS = [
    { x: 427, y: 552 },
    { x: 234, y: 283 },
];
/** 마을 사람은 카메라 쪽을 봅니다(도). */
const FACING_CAMERA = 180;
const MARK = { small: 0.62, monument: 1.75, monumentY: 323 };

const label = (landmark, title, x, y, height) => ({ landmark, title, at: place(x, y, height) });
const LABELS = [
    ...EXITS.map((g) =>
        label(
            g.id,
            g.title,
            g.x - (g.id === 'hunt' ? 57 : 0),
            g.y + (g.id === 'ruins' ? 63 : 0),
            g.id === 'boss' ? 4.3 : g.id === 'ruins' ? 0.12 : 2.0,
        ),
    ),
    label('monument', '영웅의 기념비', 560, 323, 4.5),
    label('graves', '도전자의 묘지', 178, 334, 1.5),
    label('smith', '대장간', 232, 247, 2.5),
    label('altar', '마왕의 제단', 880, 244, 2.85),
    label('elder', '마을지기', 427, 552, 2.15),
];

export class VillageScene {
    #focus = new THREE.Vector3();
    #wanted = new THREE.Vector3();
    #tilt = turn(CAMERA.pitch);
    /** 용사의 몸짓은 전투용 그림을 그대로 씁니다. 자리와 걸음만 마을의 값을 넣습니다. */
    #stand = createBattle();
    #peers;
    #altar;

    /** @param {import('../view/stage.js').Stage} stage @param {import('../records.js').Records} records */
    constructor(stage, records, walker) {
        this.walker = walker;
        this.stage = stage;
        this.records = records;
        this.labels = LABELS;
        this.#altar = createAltar(stage.villagePeers.parent, 880, 267);
        /** @type {import('../sim/village.js').LANDMARKS[number] | null} */
        this.nearby = null;
    }

    /** @param {{ x: number, y: number }} [at] 처음 설 자리(px) */
    enter(at) {
        const { stage: STAGE } = this;
        STAGE.dress(VILLAGE, ['village', 'villagers', 'hero']);
        STAGE.setLens(CAMERA.fov);
        STAGE.effects.cinematic = false;
        STAGE.hero.wearCloak(0);
        STAGE.hero.silhouette.visible = true;
        STAGE.villagers.forEach((villager, i) => villager.settle(place(VILLAGERS[i].x, VILLAGERS[i].y), FACING_CAMERA));
        this.village = { ...START, ...at, angle: -Math.PI / 2, walk: 0, timeMs: 0 };
        this.nearby = null;
        this.#syncHero();
        STAGE.hero.view.reset(this.#stand);
        this.#focus.copy(this.#aimFocus());
        this.refresh();
        this.update(0, { x: 0, y: 0 }, false);
    }

    /** 기록에 맞춰 무덤, 석상, 정원 문을 바꿉니다. */
    refresh() {
        const { graves: GRAVES, champion: CHAMPION } = this.records.data;
        for (let i = 0; i < GRAVE_SLOTS; i++) {
            this.stage.setVisible(`grave${i}`, i < GRAVES.length);
        }
        this.stage.setVisible('statue', CHAMPION !== null);
        this.stage.setVisible('empty', CHAMPION === null);
        this.stage.setVisible('bars', CHAMPION !== null);
        if (CHAMPION) {
            this.stage.nameplate.show(CHAMPION.name);
        }
    }

    #syncHero() {
        const { timeMs, x, y, angle, walk } = this.village;
        this.#stand.timeMs = timeMs;
        Object.assign(this.#stand.hero, { x, y, angle, walk });
    }

    #aimFocus() {
        const { x, z } = place(this.village.x, this.village.y);
        return this.#wanted.set(
            Math.max(-FOCUS_LIMIT.side, Math.min(FOCUS_LIMIT.side, x)),
            CAMERA.height,
            Math.max(FOCUS_LIMIT.far, Math.min(FOCUS_LIMIT.near, z)),
        );
    }

    /** @param {{ x: number, y: number }} move @param {boolean} busy 창이 열려 있어 장소 표시를 쉬는지 */
    update(dt, move, busy, peers = [], waitMs = 0, weapon = UNARMED, seat) {
        const { stage: STAGE, village: VILLAGE_NOW } = this;
        STAGE.time.value += dt;
        this.#altar(STAGE.time.value);
        Object.assign(VILLAGE_NOW, this.walker.frame(dt, move));
        this.nearby = LANDMARKS.find((item) => item.id === VILLAGE_NOW.nearby) ?? null;
        this.#syncHero();
        this.#stand.hero.weapon = weapon;
        STAGE.hero.view.tick(this.#stand, dt, null, true);
        const AT = place(VILLAGE_NOW.x, VILLAGE_NOW.y);
        for (const VILLAGER of STAGE.villagers) {
            VILLAGER.tick(AT, STAGE.time.value, dt);
        }
        if (peers.length) {
            this.#peers ??= new VillagePeers(STAGE);
        }
        this.#peers?.update(dt, peers, VILLAGE_NOW, seat);
        this.#paint(AT, busy, waitMs);
        this.#focus.lerp(this.#aimFocus(), approach(CAMERA.rate, dt));
        const { camera: VIEW } = STAGE;
        VIEW.quaternion.copy(this.#tilt);
        VIEW.position.set(0, 0, CAMERA.distance).applyQuaternion(this.#tilt).add(this.#focus);
        VIEW.updateMatrixWorld();
        STAGE.lights.aimShadow(this.#focus);
    }

    #paint(at, busy, waitMs) {
        const { paint: PAINT } = this.stage.effects;
        PAINT.begin();
        PAINT.circle(at.setY(0.06), 0.36, 0.41, paintColor(0.8, 0.95, 0.8, 0.3));
        for (const gate of EXITS) {
            const c = place(gate.x, gate.y, 0.075);
            const radius = gate.radius / 40;
            const active = this.nearby?.id === gate.id && !busy;
            const color = gate.id === 'hunt' ? [0.45, 1, 0.79] : gate.id === 'ruins' ? [1, 0.58, 0.31] : [1, 0.84, 0.5];
            PAINT.circle(c, 0, radius, paintColor(...color, active ? 0.24 : 0.09));
            PAINT.circle(c, radius - 0.055, radius, paintColor(...color, active ? 0.93 : 0.6));
            if (active && waitMs > 0) {
                PAINT.arc(
                    c,
                    radius - 0.13,
                    radius,
                    -Math.PI / 2,
                    -Math.PI / 2 + (Math.PI * 2 * waitMs) / GATE_WAIT_MS,
                    paintColor(1, 1, 0.82, 1),
                );
            }
        }
        if (this.nearby && !this.nearby.title && !busy) {
            const { id, x, y } = this.nearby;
            const MONUMENT = id === 'monument';
            const RADIUS = MONUMENT ? MARK.monument : MARK.small;
            const PULSE = 0.5 + 0.5 * Math.sin(this.stage.time.value * 4);
            const CENTER = place(x, MONUMENT ? MARK.monumentY : y, 0.07);
            PAINT.circle(CENTER, RADIUS, RADIUS + 0.07, paintColor(1, 0.84, 0.5, 0.5 + 0.4 * PULSE));
        }
        PAINT.end();
    }

    /** 이름표를 놓을 발밑과, 장소 이름이 가리지 않아야 할 몸의 자리 */
    heroAnchors() {
        const AT = place(this.village.x, this.village.y);
        return { feet: AT.clone().setZ(AT.z + 0.45), body: AT.setY(0.8) };
    }
}
