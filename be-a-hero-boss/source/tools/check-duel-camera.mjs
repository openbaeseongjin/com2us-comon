import assert from 'node:assert/strict';
import { PerspectiveCamera } from 'three';
import { createBattle } from '../src/sim/core.js';
import { WARDEN_HALF_HEIGHT } from '../src/sim/arena.js';
import { DuelCamera } from '../src/view/duel-camera.js';
import { place } from '../src/view/space.js';

for (const aspect of [844 / 390, 16 / 9, 4 / 3]) {
    const results = [];
    for (const fps of [30, 60, 120]) {
        const camera = new PerspectiveCamera(54, aspect, 0.25, 100);
        const rig = new DuelCamera();
        const view = createBattle();
        const { hero, boss } = view;
        const far = hero.y - boss.y;
        const near = hero.radius + boss.radius;
        let start, height;
        for (let i = 0; i <= fps * 5; i++) {
            const time = i / fps;
            const yaw = Math.max(0, time - 2);
            const gap = far + (near - far) * Math.min(1, time / 2);
            hero.x = boss.x - gap * Math.sin(yaw);
            hero.y = boss.y + gap * Math.cos(yaw);
            boss.z = 3.25 * Math.max(0, 1 - ((time - 3) * 2) ** 2);
            const last = rig.distance;
            rig.update(camera, view, 1 / fps, yaw, 0, 0);
            camera.updateMatrixWorld();
            assert.equal(camera.fov, 54);
            if (!i) {
                start = rig.distance;
                height = camera.position.y;
            } else {
                assert.ok(Math.abs(last - rig.distance) < 30 / fps);
            }
            for (const [actor, h] of [
                [hero, 0],
                [hero, 1.75],
                [boss, 0],
                [boss, 2 * WARDEN_HALF_HEIGHT],
            ]) {
                const p = place(actor.x, actor.y, h + actor.z).project(camera);
                assert.ok(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) < 1);
            }
        }
        assert.ok(rig.distance > start + 3 && camera.position.y > height + 2);
        results.push(rig.distance);
    }
    assert.ok(Math.max(...results) - Math.min(...results) < 0.05);
}
console.log('Fixed lens, approach, jump and orbit framing passed at 30/60/120 fps.');
