import * as THREE from 'three';
import { createBattle } from '../sim/core.js';
import { UNARMED } from '../sim/gear.js';
import { createHuntCreatures } from '../view/hunt-creatures.js';
import { fieldLayout, groundHeight, villageToField } from '../sim/world-map.js';
import { LANDMARKS, START } from '../sim/village.js';
import { VillagePeers } from '../view/village-peers.js';
import { createAltar } from '../view/altar.js';
import { getHuntTerrain } from '../view/hunt-terrain.js';
import { OVERWORLD } from '../view/looks.js';
import { approach, place } from '../view/space.js';

const CAMERA = { pitch: (0.058 * 180) / Math.PI, distance: 7.55, height: 1.62 };
const landmarks = Object.fromEntries(LANDMARKS.map((item) => [item.id, item]));
const labels = [
    ['smith', '대장간', 2.25],
    ['altar', '마왕의 제단', 2.13],
    ['monument', '영웅의 기념비', 2.41],
    ['graves', '도전자의 묘지', 1.31],
    ['elder', '마을지기', 2.1],
];

function stone(parent, x, y, z, width, height, depth, color) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshStandardMaterial({ color }));
    mesh.position.set(x, y, z);
    parent.add(mesh);
}

export class VillageScene {
    #terrain;
    #world;
    #creatures;
    #stand = createBattle();
    #peers;
    #altar;
    #props = new Map();
    #focus = new THREE.Vector3();

    constructor(stage, records, walker, rig) {
        this.rig = rig ?? {};
        this.walker = walker;
        this.stage = stage;
        this.records = records;
        this.labels = labels.map(([landmark, title, height]) => ({ landmark, title, height, at: new THREE.Vector3() }));
        this.nearby = null;
        for (const id of ['altar', 'monument', 'graves']) {
            const anchor = new THREE.Group();
            stage.villageProps.add(anchor);
            this.#props.set(id, anchor);
        }
        const altar = new THREE.Group();
        this.#props.get('altar').add(altar);
        altar.scale.setScalar(0.51);
        this.#altar = createAltar(altar, 560, 408);

        // Preserve the ending's original authored positions. Recenter the copies
        // around each interactive landmark before rotating into valley coordinates.
        const monument = new THREE.Group();
        this.#props.get('monument').add(monument);
        monument.scale.setScalar(0.62);
        for (const part of [stage.memorialBase, stage.memorialStatue, stage.memorialFlame]) {
            part.position.copy(place(560, 323)).negate();
            monument.add(part);
        }
        const graves = this.#props.get('graves');
        stone(graves, 0, 0.056, 0, 1.04, 0.25, 0.88, 0x766751);
        stone(graves, 0, 0.35, -0.34, 0.84, 0.53, 0.15, 0x9c917e);
        stone(graves, 0, 0.63, -0.34, 0.935, 0.1, 0.25, 0x695c50);
        stone(graves, 0, 0.392, -0.26, 0.367, 0.157, 0.032, 0xdaa76d);
        stage.memorialGraves.forEach((grave, i) => {
            const anchor = new THREE.Group();
            graves.add(anchor);
            anchor.position.set(((i % 4) - 1.5) * 0.235, 0.186, Math.floor(i / 4) * 0.198 - 0.146);
            anchor.scale.setScalar(0.245);
            grave.position.copy(place(105 + (i % 4) * 48, 369 + Math.floor(i / 4) * 48)).negate();
            anchor.add(grave);
        });
    }

    enter(at, seed = 1) {
        const { stage, rig } = this;
        stage.dress(OVERWORLD, ['villageProps', 'villagers', 'hero']);
        this.village = { ...START, angle: -Math.PI / 2, walk: 0, timeMs: 0, ...at };
        this.setMap(seed);
        if (!at || !Number.isFinite(rig.yaw)) {
            rig.targetYaw = rig.yaw = this.#world.journey.yaw;
            rig.targetPitch = rig.pitch = CAMERA.pitch;
            rig.distance = rig.zoom = CAMERA.distance;
        }
        rig.locked = rig.recenter = false;
        stage.setLens(stage.camera.aspect < 1 ? 70 : 56);
        stage.effects.cinematic = false;
        stage.hero.wearCloak(0);
        stage.hero.silhouette.visible = false;
        this.nearby = null;
        this.#syncHero();
        stage.hero.view.reset(this.#stand);
        this.refresh();
        this.update(0, { x: 0, y: 0 }, false);
    }

    refresh() {
        const { graves, champion } = this.records.data;
        const stage = this.stage;
        stage.memorialGraves.forEach((grave, i) => {
            grave.visible = i < graves.length;
        });
        stage.memorialStatue.visible = !!champion;
        stage.memorialFlame.visible = !champion;
        if (champion) {
            stage.memorialName.show(champion.name);
        }
    }

    #field(p) {
        const at = villageToField(p, this.#terrain.seed);
        return {
            ...p,
            ...at,
            spawnDistance: Math.hypot(p.x - START.x, p.y - START.y),
            ground: groundHeight(at.x, at.y, this.#terrain.seed),
        };
    }
    #position(p) {
        const at = this.#field(p);
        return place(at.x, at.y, at.ground);
    }
    #syncHero() {
        const { timeMs, x, y, angle, walk } = this.village;
        this.#stand.timeMs = timeMs;
        Object.assign(this.#stand.hero, this.#field({ x, y, angle, walk }));
    }
    relative(move) {
        const yaw = this.rig.yaw - this.#world.journey.yaw;
        const c = Math.cos(yaw),
            s = Math.sin(yaw),
            length = Math.max(1, Math.hypot(move.x, move.y));
        return { x: (move.x * c - move.y * s) / length, y: (move.x * s + move.y * c) / length, fast: move.fast };
    }

    setMap(seed) {
        if (this.#terrain?.seed === seed) {
            return;
        }
        const previous = this.#world?.journey.yaw;
        this.#world = fieldLayout(seed).terrain;
        const yaw = this.#world.journey.yaw;
        if (previous !== undefined && this.#terrain) {
            this.rig.yaw += yaw - previous;
            this.rig.targetYaw += yaw - previous;
        }
        this.#terrain = getHuntTerrain(this.stage, seed);
        this.stage.scene.add(this.#terrain.group);
        this.#creatures?.group.removeFromParent();
        this.#creatures?.dispose();
        this.#creatures = createHuntCreatures();
        this.stage.scene.add(this.#creatures.group);
        for (const [id, group] of this.#props) {
            group.position.copy(this.#position(landmarks[id]));
            group.rotation.y = -yaw;
        }
        this.stage.villagers.forEach((villager, i) => {
            const at = this.#position(i === 0 ? landmarks.elder : landmarks.smith);
            villager.settle(at, 180 + (yaw * 180) / Math.PI);
        });
        for (const label of this.labels) {
            label.at.copy(this.#position(landmarks[label.landmark]));
            label.at.y += label.height;
        }
        // A new session can arrive after the name prompt's preview. Do not
        // interpolate the player or follow camera from another valley.
        this.#syncHero();
        this.stage.hero.view.reset(this.#stand);
        this.#focus.y = this.#stand.hero.ground + CAMERA.height;
    }
    /** 마을 지도에 그릴 집과 담. 출발점에서 잰 미터 단위입니다. */
    get blocks() {
        return this.#world.journey.blocks;
    }
    exit() {
        this.#creatures?.group.removeFromParent();
        this.#creatures?.dispose();
        this.#creatures = null;
        this.#terrain?.group.removeFromParent();
        this.#terrain = null;
        this.#peers?.sleep();
    }

    update(dt, move, _busy, peers = [], weapon = UNARMED, seat, world) {
        const { stage, rig } = this;
        stage.time.value += dt;
        this.#altar(stage.time.value);
        Object.assign(this.village, this.walker.frame(dt, move));
        this.nearby = landmarks[this.village.nearby] ?? null;
        this.#syncHero();
        const hero = this.#stand.hero;
        hero.weapon = weapon;
        stage.hero.view.tick(this.#stand, dt, null, true);
        const at = place(hero.x, hero.y, hero.ground);
        for (const villager of stage.villagers) {
            villager.tick(at, stage.time.value, dt);
        }
        const people = peers.map((p) => this.#field(p));
        if (world) {
            this.#creatures.update(world.hunt, stage.time.value, dt, hero);
            for (const [index, p] of world.players.entries()) {
                if (p.place !== 'field' || !p.battle || index + 1 === seat) {
                    continue;
                }
                const h = p.battle.hero;
                if (Math.hypot(h.x - hero.x, h.y - hero.y) > 2600) {
                    continue;
                }
                people.push({
                    id: p.id,
                    seat: index + 1,
                    battle: p.battle,
                    x: h.x,
                    y: h.y,
                    angle: h.angle,
                    walk: h.walk,
                    timeMs: p.battle.timeMs,
                    ground: groundHeight(h.x, h.y, world.hunt.seed),
                });
            }
        }
        if (people.length) {
            this.#peers ??= new VillagePeers(stage);
        }
        this.#peers?.update(dt, people, hero, seat);
        rig.yaw += (rig.targetYaw - rig.yaw) * approach(28, dt);
        rig.pitch += (rig.targetPitch - rig.pitch) * approach(26, dt);
        const camera = stage.camera;
        const pitch = THREE.MathUtils.degToRad(rig.pitch);
        const span = rig.distance * Math.cos(pitch);
        const dx = -Math.sin(rig.yaw) * span,
            dz = Math.cos(rig.yaw) * span;
        this.#focus.set(
            at.x,
            dt
                ? Math.max(
                      at.y + CAMERA.height - 0.2,
                      THREE.MathUtils.lerp(this.#focus.y, at.y + CAMERA.height, approach(18, dt)),
                  )
                : at.y + CAMERA.height,
            at.z,
        );
        let rise = rig.distance * Math.sin(pitch);
        for (let i = 1; i <= 14; i++) {
            const fraction = i / 14;
            const floor = this.#world.ground(at.x + dx * fraction, at.z + dz * fraction);
            rise = Math.max(rise, (floor + 0.36 - this.#focus.y) / fraction);
        }
        camera.position.set(at.x + dx, this.#focus.y + rise, at.z + dz);
        this.#terrain.avoidCamera?.(at, camera.position);
        camera.lookAt(this.#focus);
        camera.updateMatrixWorld();
        this.#terrain.update(hero, stage.time.value, camera);
    }
    heroAnchors() {
        const { x, y, ground } = this.#stand.hero;
        return { feet: place(x, y, ground - 0.08), body: place(x, y, ground + 0.8) };
    }
}
