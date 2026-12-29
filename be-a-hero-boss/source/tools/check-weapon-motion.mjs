import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Vector3 } from 'three';
import { CharacterRig } from '../src/view/rig.js';
import { WeaponMotion } from '../src/view/weapon-motion.js';
import { weaponAttack } from '../src/sim/weapons.js';

const model = JSON.parse(gunzipSync(readFileSync(new URL('../assets/models.json.gz', import.meta.url)))).rigs.hero;
const rig = new CharacterRig(model, [], 0.05);
const tip = new Vector3();
function simulate(weapon, heavy, index, contact) {
    const motion = new WeaponMotion();
    const h = { weapon, walk: 0, chain: heavy ? 0 : index, reach: heavy ? index : 0, contactMs: 0, contactForce: 0 };
    const move = weaponAttack(h, heavy, index);
    Object.assign(h, { strikeStart: move.startMs, strikeEnd: move.endMs, strikeHits: move.hits });
    h.attack = { heavy, durationMs: move.durationMs };
    const samples = [];
    for (let time = 0; time <= move.durationMs; time += 1000 / 60) {
        for (const node of rig.nodes) {
            node.quaternion.identity();
        }
        h.attack.timeMs = time;
        if (contact && time >= move.startMs) {
            h.contactMs = Math.max(0, 160 - time + move.startMs);
            h.contactForce = 0.85;
        }
        motion.apply(rig, h, 1 / 60);
        rig.root.updateMatrixWorld(true);
        for (const joint of ['torso', 'foreR', 'foreL', 'armR', 'armL', 'weapon']) {
            assert.ok(Math.abs(rig.joints[joint].quaternion.lengthSq() - 1) < 1e-5, joint);
        }
        tip.set(0, 1, 0).applyMatrix4(rig.joints.weapon.matrixWorld);
        samples.push(tip.clone());
    }
    return samples;
}
for (let w = 0; w < 5; w++) {
    for (let i = 0; i < 12; i++) {
        const move = [w, i >= 4, i >= 4 ? i - 4 : i + 1];
        const miss = simulate(...move, false),
            hit = simulate(...move, true);
        const delta = hit.map((v, j) => v.distanceTo(miss[j]));
        assert.equal(delta[0], 0);
        assert.ok(Math.max(...delta) > 0.005, 'contact recoil ' + move);
    }
}
console.log('60 weapon actions: stable joint rotations, hit and miss poses differ.');
