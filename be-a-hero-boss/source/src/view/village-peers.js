import * as THREE from 'three';
import { RigidBatch } from '../../vendor/gamekit/three-kit.js';
import { createBattle } from '../sim/core.js';
import { HeroView } from './hero-view.js';
import { CharacterRig } from './rig.js';
import { approach } from './space.js';

// Each remote body has its own skeleton. Stage.dispose deduplicates shared
// geometry, materials and textures, including those in the hidden village.
function makeActor({ hero, villagePeers }, index) {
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
    villagePeers.add(group);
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
    #actors = [];
    constructor(stage) {
        this.stage = stage;
    }
    update(dt, peers, local) {
        for (const actor of this.#actors) {
            if (!peers.some((peer) => peer.id === actor.id)) {
                actor.group.visible = false;
                actor.id = null;
            }
        }
        for (const peer of peers) {
            let actor =
                this.#actors.find((item) => item.id === peer.id) ?? this.#actors.find((item) => item.id === null);
            if (!actor) {
                if (this.#actors.length === offsets.length) {
                    break;
                }
                actor = makeActor(this.stage, this.#actors.length);
                this.#actors.push(actor);
            }
            const init = actor.id !== peer.id;
            actor.id = peer.id;
            actor.group.visible = true;
            const [dx, dy] = actor.offset;
            let distance = Math.hypot(peer.x - local.x, peer.y - local.y);
            for (const other of peers) {
                if (other.id !== peer.id) {
                    distance = Math.min(distance, Math.hypot(peer.x - other.x, peer.y - other.y));
                }
            }
            const spread = 1 - THREE.MathUtils.smoothstep(distance, 2, 34);
            const { pose, view } = actor;
            const blend = init ? 1 : approach(22, dt);
            pose.timeMs = peer.timeMs;
            pose.hero.x = THREE.MathUtils.lerp(pose.hero.x, peer.x + dx * spread, blend);
            pose.hero.y = THREE.MathUtils.lerp(pose.hero.y, peer.y + dy * spread, blend);
            pose.hero.angle = peer.angle;
            pose.hero.walk = peer.walk;
            if (init) {
                view.reset(pose);
            }
            view.tick(pose, dt);
        }
    }
}
