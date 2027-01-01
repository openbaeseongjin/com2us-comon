import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Vector3 } from 'three';
import { CharacterRig } from '../src/view/rig.js';
import { WeaponMotion } from '../src/view/weapon-motion.js';
import { createBattle, equip } from '../src/sim/core.js';
import { createCombatSpace } from '../src/sim/physics.js';
import { fieldLayout } from '../src/sim/world-map.js';
import { weaponAttack } from '../src/sim/weapons.js';

const model = JSON.parse(gunzipSync(readFileSync(new URL('../assets/models.json.gz', import.meta.url)))).rigs.hero;
const rig = new CharacterRig(model, [], 0.05);
const tip = new Vector3();
const wall = fieldLayout().staticBoxes.find((b) => b.id === 'castle');
const clearing = fieldLayout().spawns[12];
function simulate(weapon, heavy, index, obstacle) {
    const motion = new WeaponMotion();
    const h = createBattle().hero;
    equip(h, weapon);
    const enemy = createBattle().boss;
    Object.assign(h, {
        x: obstacle === 'wall' ? wall.x : clearing.x,
        y: obstacle === 'wall' ? wall.y + wall.h / 2 + 48 : clearing.y,
        angle: -Math.PI / 2,
        chain: heavy ? 0 : index,
        reach: heavy ? index : 0,
    });
    Object.assign(enemy, { x: h.x, y: h.y - 66, state: 'idle', pattern: 'cleave' });
    const move = weaponAttack(h, heavy, index);
    Object.assign(h, { strikeStart: move.startMs, strikeEnd: move.endMs, strikeHits: move.hits });
    h.attack = { heavy, angle: h.angle, durationMs: move.durationMs, timeMs: 0 };
    const physics = createCombatSpace(true);
    const actors = [{ key: 'hero', kind: 'hero', actor: h }];
    if (obstacle === 'body') {
        actors.push({ key: 'boss', kind: 'boss', actor: enemy });
    }
    const samples = [];
    try {
        for (let time = 0; time <= move.durationMs; time += 50) {
            for (const node of rig.nodes) {
                node.quaternion.identity();
            }
            h.attack.timeMs = time;
            physics.begin(actors);
            physics.advance(50);
            assert.equal(h.rigWeight, 1);
            motion.apply(rig, h, 1 / 20);
            rig.root.updateMatrixWorld(true);
            for (const joint of ['torso', 'foreR', 'foreL', 'armR', 'armL', 'weapon']) {
                assert.ok(Math.abs(rig.joints[joint].quaternion.lengthSq() - 1) < 1e-5, joint);
            }
            tip.set(0, 1, 0).applyMatrix4(rig.joints.weapon.matrixWorld);
            samples.push({
                tip: tip.clone(),
                hand: rig.joints.weapon.getWorldPosition(new Vector3()),
                axis: new Vector3(h.rigShaftX, h.rigShaftY, h.rigShaftZ),
                force: Math.hypot(h.rigImpulseX, h.rigImpulseZ),
            });
        }
    } finally {
        physics.free();
    }
    return samples;
}
for (let w = 0; w < 5; w++) {
    for (let i = 0; i < 12; i++) {
        const args = [w, i >= 4, i >= 4 ? i - 4 : i + 1];
        const miss = simulate(...args, 'air');
        for (const obstacle of ['body', 'wall']) {
            const hit = simulate(...args, obstacle);
            const difference = (k) => Math.max(...hit.map((p, j) => p[k].distanceTo(miss[j][k])));
            assert.ok(
                hit.some((p) => p.force > 0),
                args + ' ' + obstacle + ' no impulse',
            );
            assert.ok(
                difference('tip') > 0.005 && difference('axis') > 0.005 && difference('hand') > 0.001,
                args + ' ' + obstacle,
            );
        }
    }
}
console.log('All 60 attacks: physics changes the grip, arm pose and weapon axis at walls and targets.');
