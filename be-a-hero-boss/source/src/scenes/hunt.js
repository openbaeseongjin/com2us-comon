import * as THREE from 'three';
import { DUSK } from '../view/looks.js';
import { approach, placeInto } from '../view/space.js';
import { VillagePeers } from '../view/village-peers.js';
import { createHuntTerrain } from '../view/hunt-terrain.js';
import { createHuntCreatures } from '../view/hunt-creatures.js';
import { STEP_MS } from '../sim/frame.js';
import { toScreen } from '../ui/parts.js';

const LOOK = { ...DUSK, fog: { color: [0.38, 0.405, 0.36], near: 18, far: 48 }, shadow: { reach: 19, strength: 0.8 } };
const EVENTS = { 'hunt-hit': 'hit', 'hunt-kill': 'impact', 'hunt-hurt': 'hurt', 'hunt-parry': 'parrySuccess' };

// Only smooth displayed poses. Respawns and portals snap directly to the new point.
function follow(out, src, blend) {
    const { x, y, z, angle, walk } = out;
    Object.assign(out, src);
    if (x === undefined || Math.hypot(x - src.x, y - src.y) > 160) {
        return out;
    }
    out.x = THREE.MathUtils.lerp(x, src.x, blend);
    out.y = THREE.MathUtils.lerp(y, src.y, blend);
    if (Number.isFinite(z) && Number.isFinite(src.z)) {
        out.z = THREE.MathUtils.lerp(z, src.z, blend);
    }
    if (Number.isFinite(angle) && Number.isFinite(src.angle)) {
        const delta = src.angle - angle;
        out.angle = angle + Math.atan2(Math.sin(delta), Math.cos(delta)) * blend;
    }
    if (Number.isFinite(walk) && Number.isFinite(src.walk)) {
        out.walk = THREE.MathUtils.lerp(walk, src.walk, blend);
    }
    return out;
}

export class HuntScene {
    #dot = new THREE.Vector3();
    #elapsed = 0;
    #since = 0;
    #sample = -1;
    #monsters = new Map();
    #view = null;
    #group = new THREE.Group();
    #field;
    #creatures;
    #peers;
    #id;
    #hitLanes = new WeakMap();
    #lane = 0;
    #labels = document.createElement('div');

    constructor(stage, battleScene) {
        this.stage = stage;
        this.cameraRig = battleScene;
        this.#peers = new VillagePeers(stage, this.#group);
        this.#labels.className = 'texts';
        this.#labels.setAttribute('aria-hidden', 'true');
        stage.signal.addEventListener(
            'abort',
            () => {
                this.exit();
                this.#field?.dispose();
                this.#creatures?.dispose();
            },
            { once: true },
        );
        this.project = this.project.bind(this);
    }
    enter(world, id) {
        const self = world.players.find((p) => p.id === id);
        if (!self?.battle) {
            return;
        }
        this.#id = id;
        this.#view = { ...self.battle, hero: { ...self.battle.hero }, status: 'fighting', state: 'playing' };
        this.#elapsed = 0;
        this.#since = 0;
        this.#sample = -1;
        if (this.#field?.seed !== world.hunt.seed) {
            this.#field?.dispose();
            this.#creatures?.dispose();
            this.#creatures?.group.removeFromParent();
            this.#monsters.clear();
            this.#field = createHuntTerrain(world.hunt.seed);
            this.#creatures = createHuntCreatures();
            this.#group.add(this.#field.group, this.#creatures.group);
            this.stage.scene.add(this.#group);
        }
        this.#group.visible = true;
        document.querySelector('#hunt-ui')?.append(this.#labels);
        this.cameraRig.enter(LOOK);
        this.cameraRig.reset(this.#view);
        this.update(world, id, 1 / 60);
    }
    exit() {
        if (!this.#view) {
            return;
        }
        this.#group.visible = false;
        this.#labels.remove();
        this.#labels.replaceChildren();
        this.#peers.sleep();
        this.#monsters.clear();
        this.#view = null;
        this.cameraRig.exit();
    }
    #drawHits() {
        const texts = this.stage.effects.texts,
            labels = this.#labels;
        if (!texts.length && !labels.childElementCount) {
            return;
        }
        while (labels.childElementCount < texts.length) {
            labels.append(document.createElement('span'));
        }
        for (let i = 0; i < labels.childElementCount; i++) {
            const label = labels.children[i],
                text = texts[i];
            const at = text && toScreen(text.position, this.stage.camera);
            label.hidden = !at;
            if (!at) {
                continue;
            }
            // Preserve offsets when an earlier strike fades out of the text list.
            if (!this.#hitLanes.has(text)) {
                this.#hitLanes.set(text, [0, -1, 1][this.#lane++ % 3]);
            }
            at.x += this.#hitLanes.get(text) * Math.max(30, Math.min(innerWidth * 0.042, 76));
            if (label.textContent !== text.text) {
                label.textContent = text.text;
            }
            label.style.color = text.color;
            label.style.fontSize = 'clamp(15px, calc(' + text.size + ' * var(--u)), 42px)';
            label.style.opacity = Math.min(1, text.lifeMs / 220);
            label.style.transform =
                'translate(' + at.x.toFixed(1) + 'px,' + at.y.toFixed(1) + 'px) translate(-50%, -100%)';
        }
    }
    project(x, y, height = 0) {
        const camera = this.stage.camera;
        const p = placeInto(this.#dot, x, y, height).project(camera);
        if (p.z > 1 || p.z < -1) {
            return null;
        }
        return { x: 0.5 + 0.5 * p.x, y: 0.5 - 0.5 * p.y };
    }
    faceTarget() {
        if (!this.#view) {
            return;
        }
        const { hero } = this.#view;
        let nearest = null,
            best = Infinity;
        for (const m of this.#monsters.values()) {
            if (m.hp <= 0) {
                continue;
            }
            const distance = (hero.x - m.x) ** 2 + (hero.y - m.y) ** 2;
            if (distance < best) {
                nearest = m;
                best = distance;
            }
        }
        if (nearest) {
            this.cameraRig.faceBoss({ hero, boss: nearest });
        }
    }
    handle(event) {
        const type = EVENTS[event.type];
        if (!type || !this.#view || event.id !== this.#id) {
            return;
        }
        const hero = this.#view.hero,
            boss = this.#monsters.get(event.monster) ?? event;
        const at = { hero, boss };
        const origin = type === 'parrySuccess' || type === 'hurt' ? hero : boss;
        this.cameraRig.handle({ ...event, type, x: origin.x, y: origin.y }, at, at);
    }
    update(world, id, dt) {
        const local = world.players.find((p) => p.id === id);
        if (!this.#view || !local?.battle) {
            return;
        }
        const elapsed = Math.min(Math.max(dt, 0), 0.1);
        this.#elapsed += elapsed;
        const first = this.#sample < 0,
            blend = first ? 1 : approach(31, elapsed);
        const battle = local.battle;
        const hero = follow(this.#view.hero, battle.hero, blend);
        if (this.#sample !== world.tick) {
            this.#sample = world.tick;
            this.#since = 0;
        } else {
            this.#since = Math.min(STEP_MS, this.#since + elapsed * 1000);
        }
        if (hero.attack) {
            hero.attack = {
                ...hero.attack,
                timeMs: Math.min(hero.attack.durationMs, hero.attack.timeMs + this.#since),
            };
        }
        this.#view.timeMs = battle.timeMs + this.#since;
        const hunt = world.hunt;
        const monsters = hunt.monsters.map((m) => {
            let display = this.#monsters.get(m.id);
            if (!display) {
                display = {};
                this.#monsters.set(m.id, display);
            }
            return follow(display, m, display.state === 'dead' && m.hp > 0 ? 1 : blend);
        });
        if (this.#monsters.size !== monsters.length) {
            for (const key of this.#monsters.keys()) {
                if (!monsters.some((m) => m.id === key)) {
                    this.#monsters.delete(key);
                }
            }
        }
        this.#field.update(this.#elapsed);
        this.#creatures.update({ ...hunt, monsters }, this.#elapsed, elapsed, hero);
        const peers = [];
        for (const [index, p] of world.players.entries()) {
            if (p.id === id || p.place !== 'field' || !p.battle) {
                continue;
            }
            const other = p.battle.hero;
            peers.push({
                id: p.id,
                seat: index + 1,
                x: other.x,
                y: other.y,
                angle: other.angle,
                walk: other.walk,
                timeMs: p.battle.timeMs,
                battle: p.battle,
            });
        }
        this.#peers.update(elapsed, peers, hero, world.players.indexOf(local) + 1);
        this.cameraRig.update(this.#view, elapsed, elapsed, null);
        this.stage.lights.aimShadow(placeInto(this.#dot, hero.x, hero.y));
        this.#drawHits();
    }
}
