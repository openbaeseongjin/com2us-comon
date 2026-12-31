import { alignEnemyBlade } from '../src/view/enemy-blade.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Bone, Vector3, Quaternion, Matrix4 } from 'three';
import { BattleMotion } from '../src/view/battle-motion.js';
import { CharacterRig } from '../src/view/rig.js';
import { createHuntCreatures } from '../src/view/hunt-creatures.js';
import { BOSS_ATTACKS, createBattle } from '../src/sim/core.js';
import { createHunt } from '../src/sim/hunt.js';

const read = (name) => JSON.parse(gunzipSync(readFileSync(new URL('../assets/' + name + '.json.gz', import.meta.url))));
const hero = read('knight').models,
    boss = read('warden').models;
const { rigs } = read('models');
const actors = ['hero', 'boss'];
// Drive actual trained joints and compare equal, opposite solver samples.
// A change of facing must not turn a world-space hit into its opposite.
function lean(sign, yaw, impulse) {
    const motion = new BattleMotion({ hero, boss });
    const view = { ...createBattle(), state: 'playing' };
    const characters = actors.map(
        (name) =>
            new CharacterRig(
                rigs[name],
                rigs[name].joints.map(() => new Bone()),
                0.1,
            ),
    );
    const last = impulse ? 16 : 25;
    try {
        for (let frame = 0; frame <= last; frame++) {
            if (frame === 14 && impulse) {
                for (const type of ['hit', 'hurt']) {
                    motion.hit({
                        type,
                        impulseX: sign * 160,
                        impulseY: 31,
                        impulseZ: -10,
                        contactX: -0.12,
                        contactY: 0.18,
                        contactZ: -0.08,
                    });
                }
            }
            for (const [i, key] of actors.entries()) {
                view[key].rigLeanX = !impulse && frame >= 14 ? sign * 0.32 : 0;
                view[key].rigLeanZ = 0;
                characters[i].root.rotation.y = yaw;
            }
            motion.update(view, 1 / 60, 1 / 60);
            for (const [i, key] of actors.entries()) {
                motion[key].apply(characters[i]);
                for (const node of characters[i].nodes) {
                    assert.ok(node.matrixWorld.elements.every(Number.isFinite));
                }
            }
        }
        return characters.map(
            (rig) => new Vector3(0, 1, 0).applyQuaternion(rig.joints.torso.getWorldQuaternion(new Quaternion())).x,
        );
    } finally {
        motion.dispose();
    }
}
for (const yaw of [0, 1.4, Math.PI]) {
    const left = lean(-1, yaw, false),
        right = lean(1, yaw, false);
    const hitLeft = lean(-1, yaw, true),
        hitRight = lean(1, yaw, true);
    for (const [i, name] of actors.entries()) {
        assert.ok(right[i] - left[i] > 0.35, name + ' torso lean ignored the solver direction');
        assert.ok(Math.abs(hitLeft[i] - hitRight[i]) > 0.00001, name + ' rendered identical impacts');
    }
}

function centroid(monster, leanX) {
    const view = createHuntCreatures();
    const hunt = { monsters: [{ ...monster, x: 560, y: 408, rigLeanX: leanX, angle: Math.PI * 0.67 }], drops: [] };
    try {
        for (let i = 0; i < 22; i++) {
            view.update(hunt, 0, 1 / 60, {});
        }
        const m = new Matrix4();
        let sum = 0,
            count = 0;
        view.group.traverse((item) => {
            if (!item.isInstancedMesh || !item.visible) {
                return;
            }
            for (let i = 0; i < item.count; i++) {
                item.getMatrixAt(i, m);
                assert.ok(m.elements.every(Number.isFinite));
                sum += m.elements[12];
                count++;
            }
        });
        assert.ok(count > 0);
        return sum / count;
    } finally {
        view.dispose();
    }
}
const { monsters } = createHunt();
for (const kind of new Set(monsters.map((m) => m.kind))) {
    const m = monsters.find((v) => v.kind === kind);
    const a = centroid(m, -0.28),
        b = centroid(m, 0),
        c = centroid(m, 0.28);
    assert.ok(a < b - 0.08 && c > b + 0.08, kind + ' ignored directional contact tilt');
}
console.log('Physical pose: opposed contact impulses, three character headings and all hunting rigs passed.');

// Check both blade conventions against the same physical grip with a rotated
// parent and a leaning chest. Never let the animation's parent transform
// rotate an already world-aligned collision normal a second time.
for (const [height, upperLength, foreLength, bladeAlongZ] of [
    [1.75, 0.56, 0.56, false],
    [0.95, 0.343, 0.282, true],
]) {
    const root = new Bone(),
        chest = new Bone(),
        arm = new Bone(),
        fore = new Bone(),
        blade = new Bone();
    root.position.set(4, 0.23, -7);
    root.rotation.set(0.09, 1.25, -0.14);
    root.add(chest);
    chest.add(arm);
    arm.add(fore);
    fore.add(blade);
    chest.position.set(0, height - 0.12, 0);
    chest.rotation.set(-0.11, 0.75, 0.14);
    arm.position.set(upperLength, 0.32, 0);
    fore.position.set(0, -upperLength, 0);
    blade.position.set(0, -foreLength, 0);
    const shoulder = arm.getWorldPosition(new Vector3());
    const target = shoulder.clone().add(new Vector3(-0.12, -0.35, 0.25));
    const grip = target.clone().sub(root.position);
    const sample = {
        hp: 1,
        pattern: 'cleave',
        rigWeight: 1,
        rigGripX: grip.x,
        rigGripY: grip.y - height,
        rigGripZ: grip.z,
        rigShaftX: 1,
        rigShaftY: 0,
        rigShaftZ: 0,
        rigFaceX: 0,
        rigFaceY: 0,
        rigFaceZ: -1,
    };
    const align = () => alignEnemyBlade(sample, root, arm, fore, blade, height, bladeAlongZ);
    sample.rigWeight = 0;
    align();
    assert.ok(arm.quaternion.equals(new Quaternion()));
    sample.rigWeight = 1;
    align();
    const q = blade.getWorldQuaternion(new Quaternion());
    const shaft = new Vector3(0, bladeAlongZ ? 0 : 1, bladeAlongZ ? 1 : 0).applyQuaternion(q);
    const edge = new Vector3(bladeAlongZ ? 0 : 1, bladeAlongZ ? 1 : 0, 0).applyQuaternion(q);
    assert.ok(shaft.x > 0.99999 && edge.z < -0.99999);
    assert.ok(blade.getWorldPosition(new Vector3()).distanceTo(target) < 1e-5);
    sample.rigGripX += 5;
    align();
    assert.ok(Math.abs(blade.getWorldPosition(new Vector3()).distanceTo(shoulder) - upperLength - foreLength) < 1e-5);
}
console.log('Boss and challenger blade world alignment, weight gating and reach passed.');

// The torso keeps guarding the target. The trained lower body steps along
// the measured path, reversing the foot cycle for diagonal retreats.
for (const [dx, dy, action, side] of [
    [1, 0, 'stepRight', 1],
    [-1, 0, 'stepLeft', -1],
    [1, 1, 'backRight', -1],
    [-1, 1, 'backLeft', 1],
    [0, -1, 'run', 0],
]) {
    const motion = new BattleMotion({ hero, boss });
    const view = createBattle();
    const rig = new CharacterRig(
        rigs.boss,
        rigs.boss.joints.map(() => new Bone()),
        0.1,
    );
    view.boss.angle = -Math.PI / 2;
    try {
        for (let frame = 0; frame < 76; frame++) {
            view.boss.x += dx;
            view.boss.y += dy;
            motion.update(view, 1 / 60, 1 / 60);
            motion.boss.apply(rig);
        }
        assert.equal(motion.boss.action, action);
        const right = (joint) => new Vector3(0, 0, -1).applyQuaternion(joint.quaternion).x;
        const hip = right(rig.joints.hips);
        assert.ok(side ? hip * side > 0.4 : Math.abs(hip) < 0.15, action);
        assert.ok(Math.abs(right(rig.joints.torso)) < 0.4, action);
    } finally {
        motion.dispose();
    }
}
console.log('Warden: trained forward, lateral and reverse strides follow displacement with stable upper-body aim.');

for (const [pattern, spec] of Object.entries(BOSS_ATTACKS)) {
    const motion = new BattleMotion({ hero, boss });
    const view = createBattle();
    const rig = new CharacterRig(
        rigs.boss,
        rigs.boss.joints.map(() => new Bone()),
        0.1,
    );
    view.boss.pattern = pattern;
    try {
        for (const [state, durationMs] of [
            ['windup', spec.windupMs],
            ['active', spec.activeMs ?? 650],
            ['recovery', spec.recoveryMs],
        ]) {
            view.boss.state = state;
            view.boss.durationMs = durationMs;
            for (let ms = 0; ms <= durationMs; ms += 1000 / 60) {
                view.boss.timerMs = Math.max(0, durationMs - ms);
                motion.update(view, 1 / 60, 1 / 60);
                motion.boss.apply(rig);
                assert.ok(rig.root.matrixWorld.elements.every(Number.isFinite), pattern + ' ' + state);
                for (const node of rig.nodes) {
                    assert.ok(node.matrixWorld.elements.every(Number.isFinite), pattern);
                }
            }
        }
    } finally {
        motion.dispose();
    }
}
console.log('All 13 guardian patterns: real 60Hz trained controller, windup, active and recovery passed.');
