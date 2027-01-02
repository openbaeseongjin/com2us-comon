import * as THREE from 'three';
import { OVERWORLD } from '../view/looks.js';
import { approach, placeInto, place } from '../view/space.js';
import { VillagePeers } from '../view/village-peers.js';
import { LeapWind } from '../view/leap-wind.js';
import { RivalSignals } from '../view/rival-signals.js';
import { getHuntTerrain } from '../view/hunt-terrain.js';
import { createHuntCreatures } from '../view/hunt-creatures.js';
import { STEP_MS } from '../sim/frame.js';
import { toScreen } from '../ui/parts.js';

import { groundHeight, villageToField, hasLine, fieldLayout } from '../sim/world-map.js';
const EVENTS = {
    'hunt-hit': 'hit',
    'hunt-kill': 'impact',
    'hunt-hurt': 'hurt',
    'hunt-parry': 'parrySuccess',
    'hunt-guard': 'parrySuccess',
    leap: 'leap',
    leapLand: 'leapLand',
};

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
    #grade = 0;
    #flight = 0;
    #wind;
    #signals;
    #arc = null;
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
        this.#wind = new LeapWind(this.#group, stage.signal);
        this.#signals = new RivalSignals(this.#group, stage.signal);
        this.#peers = new VillagePeers(stage, this.#group);
        this.#labels.className = 'texts';
        this.#labels.setAttribute('aria-hidden', 'true');
        stage.signal.addEventListener(
            'abort',
            () => {
                this.exit();
                this.#creatures?.dispose();
            },
            { once: true },
        );
        this.project = this.project.bind(this);
    }
    enter(world, id, online) {
        const self = world.players.find((p) => p.id === id);
        if (!self?.battle) {
            return;
        }
        this.#id = id;
        this.#view = { ...self.battle, hero: { ...self.battle.hero }, status: 'fighting', state: 'playing' };
        this.#elapsed = 0;
        this.#grade = 0;
        this.#flight = 0;
        this.#wind.reset();
        this.#signals.enter(online);
        this.#arc = null;
        this.#since = 0;
        this.#sample = -1;
        if (this.#field?.seed !== world.hunt.seed) {
            this.#creatures?.dispose();
            this.#creatures?.group.removeFromParent();
            this.#monsters.clear();
            this.#field = getHuntTerrain(this.stage, world.hunt.seed);
            this.#creatures = createHuntCreatures();
            this.#group.add(this.#creatures.group);
            this.stage.scene.add(this.#group);
        }
        this.#group.add(this.#field.group);
        this.#field.group.position.set(0, 0, 0);
        this.#group.visible = true;
        document.querySelector('#hunt-ui')?.append(this.#labels);
        const rig = this.cameraRig;
        const { yaw, pitch } = rig;
        this.#view.hero.ground = groundHeight(self.battle.hero.x, self.battle.hero.y, world.hunt.seed);
        rig.enter(OVERWORLD);
        rig.reset(this.#view);
        rig.targetYaw = rig.yaw = yaw;
        rig.pitch = rig.targetPitch = pitch;
        rig.distance = rig.zoom = 7.55;
        this.stage.setLens(this.stage.camera.aspect < 1 ? 70 : 56);
        this.stage.hero.silhouette.visible = false;
        this.stage.setVisible('villageProps', true);
        this.update(world, id, 1 / 60);
    }
    exit() {
        if (!this.#view) {
            return;
        }
        this.#group.visible = false;
        this.stage.setLens(this.stage.camera.aspect < 1 ? 70 : 56);
        this.stage.setVisible('villageProps', false);
        this.#labels.remove();
        this.#labels.replaceChildren();
        this.#peers.sleep();
        this.#signals.exit();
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
        const p = placeInto(this.#dot, x, y, height + groundHeight(x, y, this.#field.seed)).project(camera);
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
            if (m.hp <= 0 || Math.hypot(m.x - hero.x, m.y - hero.y) > 1100 || !hasLine(hero, m, this.#field.seed)) {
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
        const ground = groundHeight(origin.x, origin.y, this.#field.seed);
        const half = origin === hero ? 0.85 : boss.kind === 'wolf' ? 0.625 : boss.kind === 'challenger' ? 0.95 : 1;
        const surfacePoint = Number.isFinite(event.contactY)
            ? place(
                  origin.x + event.contactX * 40,
                  origin.y + event.contactZ * 40,
                  ground + (origin.z ?? 0) + half + event.contactY,
              )
            : null;
        this.cameraRig.handle({ ...event, type, x: origin.x, y: origin.y, ground, surfacePoint }, at, at);
    }
    update(world, id, dt, villagers = []) {
        const local = world.players.find((p) => p.id === id);
        if (!this.#view || !local?.battle) {
            return;
        }
        const elapsed = Math.min(Math.max(dt, 0), 0.1);
        this.#elapsed += elapsed;
        const first = this.#sample < 0,
            blend = first ? 1 : approach(31, elapsed);
        const battle = local.battle;
        const hero = this.#view.hero;
        if (this.#sample !== world.tick) {
            // Full power covers five metres per tick, beyond the normal
            // teleport threshold. Interpolate the actual path in world space.
            this.#arc =
                battle.hero.leapPower || hero.leapPower
                    ? { x: hero.x, y: hero.y, height: hero.ground + hero.z, phase: 0 }
                    : null;
            this.#sample = world.tick;
            this.#since = 0;
        } else {
            this.#since = Math.min(STEP_MS, this.#since + elapsed * 1000);
        }
        follow(hero, battle.hero, blend);
        if (this.#arc) {
            const arc = this.#arc;
            arc.phase = Math.min(1, arc.phase + (elapsed * 1000) / STEP_MS);
            hero.x = THREE.MathUtils.lerp(arc.x, battle.hero.x, arc.phase);
            hero.y = THREE.MathUtils.lerp(arc.y, battle.hero.y, arc.phase);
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
        hero.ground = groundHeight(hero.x, hero.y, hunt.seed);
        if (this.#arc) {
            // The arc is smooth in world space, even above steep drops. Blending
            // height relative to the ground would copy bumps into the camera.
            const h = battle.hero;
            const height = groundHeight(h.x, h.y, hunt.seed) + h.z;
            hero.z = Math.max(0, THREE.MathUtils.lerp(this.#arc.height, height, this.#arc.phase) - hero.ground);
        }
        this.#creatures.update({ ...hunt, monsters }, this.#elapsed, elapsed, hero);
        const peers = villagers
            .map((p) => {
                const at = villageToField(p, hunt.seed);
                return { ...p, ...at, ground: groundHeight(at.x, at.y, hunt.seed) };
            })
            .filter((p) => Math.hypot(p.x - hero.x, p.y - hero.y) < 2600);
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
                ground: groundHeight(other.x, other.y, hunt.seed),
                battle: p.battle,
            });
        }
        this.#peers.update(elapsed, peers, hero, world.players.indexOf(local) + 1);
        this.cameraRig.update(this.#view, elapsed, elapsed, null);
        const cam = this.stage.camera;
        const at = place(hero.x, hero.y, hero.ground);
        const terrain = fieldLayout(hunt.seed).terrain;
        // Read the rise of the road ahead instead of copying each bump underfoot.
        // Keep the castle in sight on the final climb without turning the player's aim.
        const ahead = terrain.ground(
            at.x + Math.sin(this.cameraRig.yaw) * 12,
            at.z - Math.cos(this.cameraRig.yaw) * 12,
        );
        const ascent = THREE.MathUtils.clamp(Math.atan2(ahead - hero.ground, 12) - 0.055, 0, 0.34);
        this.#grade += (ascent - this.#grade) * approach(3.2, elapsed);
        const lift = this.#arc ? hero.z : Math.max(0, hero.z - 0.75) * 0.13;
        const flight = this.#arc ? THREE.MathUtils.smoothstep(hero.z, 0, 18) : 0;
        this.#flight += (flight - this.#flight) * approach(7, elapsed);
        const pitch = THREE.MathUtils.lerp(
                THREE.MathUtils.degToRad(this.cameraRig.pitch) - this.#grade,
                THREE.MathUtils.degToRad(30 + this.cameraRig.pitch * 0.65),
                this.#flight,
            ),
            distance = this.cameraRig.distance + 2.6 * this.#flight;
        const span = distance * Math.cos(pitch),
            dx = -Math.sin(this.cameraRig.yaw) * span,
            dz = Math.cos(this.cameraRig.yaw) * span;
        at.y += lift;
        const eye = at.y + 1.62 + this.#wind.lens(this.stage, hero, elapsed);
        let rise = distance * Math.sin(pitch);
        for (let n = 1; n <= 14; n++) {
            const t = n / 14,
                x = at.x + t * dx,
                z = at.z + t * dz;
            rise = Math.max(rise, (Math.max(terrain.ground(x, z), terrain.waterAt(x, z)) + 1.15 - eye) / t);
        }
        cam.position.set(at.x + dx, eye + rise, at.z + dz);
        this.#field.avoidCamera(at, cam.position);
        cam.lookAt(at.x, eye, at.z);
        cam.updateMatrixWorld();
        this.#signals.draw(cam, peers, hero, world.tick);
        this.#wind.draw(cam);

        this.#field.update(hero, this.#elapsed, this.stage.camera);
        this.stage.lights.aimShadow(placeInto(this.#dot, hero.x, hero.y, hero.ground));
        this.#drawHits();
    }
}
