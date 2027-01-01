import * as THREE from 'three';
import { RigidBatch } from '../../vendor/gamekit/three-kit.js';
import { createBattle } from '../sim/core.js';
import { UNARMED } from '../sim/gear.js';
import { BattleMotion } from './battle-motion.js';
import { HeroView } from './hero-view.js';
import { CharacterRig } from './rig.js';
import { approach } from './space.js';

// Each remote body has its own skeleton. Stage.dispose deduplicates shared
// geometry, materials and textures, including those in the hidden village.
function makeActor({ hero }, index, parent) {
    const skin = new RigidBatch(THREE);
    for (let i = 0; i < hero.source.joints.length; i++) {
        skin.add();
    }
    const rig = new CharacterRig(hero.source, skin.bones, hero.rig.sole);
    hero.group.traverse((mesh) => {
        if (!mesh.isSkinnedMesh || mesh === hero.silhouette) {
            return;
        }
        const material = hero.cloakMaterials.includes(mesh.material) ? hero.cloakMaterials[index + 1] : mesh.material;
        const copy = skin.mesh(mesh.geometry, material);
        copy.receiveShadow = true;
        copy.castShadow = true;
        copy.renderOrder = mesh.renderOrder;
    });
    const group = new THREE.Group();
    group.add(rig.root, skin.root);
    parent.add(group);
    return {
        group,
        offset: offsets[index],
        view: new HeroView(rig, { value: new THREE.Color() }),
        pose: createBattle(),
        id: null,
    };
}

// The simulation allows heroes to share a point. Fan out only the drawings
// near a shared spawn, leaving the input samples and local position untouched.
const offsets = [
    [-40, 0],
    [40, 0],
    [0, -73],
];
export class VillagePeers {
    #actors = new Map();
    constructor(stage, parent = stage.villagePeers) {
        this.stage = stage;
        this.parent = parent;
    }
    sleep() {
        for (const actor of this.#actors.values()) {
            actor.motion?.dispose();
            actor.motion = null;
            actor.group.visible = false;
            actor.id = null;
        }
    }
    update(dt, peers, local, localSeat) {
        for (const actor of this.#actors.values()) {
            if (!peers.some((peer) => peer.id === actor.id)) {
                actor.motion?.dispose();
                actor.motion = null;
                actor.group.visible = false;
                actor.id = null;
            }
        }
        for (const peer of peers) {
            // Reserve each cloak by seat, even while its owner is in another scene.
            const index = peer.seat - 1 - Number(peer.seat > localSeat);
            let actor = this.#actors.get(index);
            if (!actor) {
                actor = makeActor(this.stage, index, this.parent);
                this.#actors.set(index, actor);
            }
            const init = actor.id !== peer.id || !!actor.motion !== !!peer.battle;
            if (!peer.battle && actor.motion) {
                actor.motion.dispose();
                actor.motion = null;
                actor.pose = createBattle();
            }
            actor.id = peer.id;
            actor.group.visible = true;
            const [dx, dy] = actor.offset;
            let distance = Math.hypot(peer.x - local.x, peer.y - local.y);
            for (const other of peers) {
                if (other.id !== peer.id) {
                    distance = Math.min(distance, Math.hypot(peer.x - other.x, peer.y - other.y));
                }
            }
            // Keep waiting heroes in their own spots when the local player walks past the spawn.
            if (!peer.battle) {
                distance = Math.min(distance, peer.spawnDistance ?? Infinity);
            }
            const spread = 1 - THREE.MathUtils.smoothstep(distance, 2, 34);
            const { pose, view } = actor;
            const blend = init ? 1 : approach(22, dt);
            const previousX = pose.hero.x,
                previousY = pose.hero.y;
            if (peer.battle) {
                actor.motion ??= new BattleMotion({ hero: this.stage.motion.hero });
                Object.assign(pose.hero, peer.battle.hero);
                pose.state = 'playing';
                pose.status = 'fighting';
            } else {
                pose.hero.weapon = peer.weapon ?? UNARMED;
            }
            pose.timeMs = peer.timeMs;
            pose.hero.x = THREE.MathUtils.lerp(previousX, peer.x + dx * spread, blend);
            pose.hero.y = THREE.MathUtils.lerp(previousY, peer.y + dy * spread, blend);
            pose.hero.ground = peer.ground ?? 0;
            pose.hero.angle = peer.angle;
            pose.hero.walk = peer.walk;
            if (init) {
                view.reset(pose);
            }
            actor.motion?.update(pose, dt, dt);
            view.tick(pose, dt, actor.motion?.hero, !peer.battle);
        }
    }
}
