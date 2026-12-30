import * as THREE from 'three';
import { WARDEN_HALF_HEIGHT, WARDEN_RADIUS } from '../sim/arena.js';
import { approach, metres, placeInto, turn } from './space.js';

// Fit the ground under the hero and the top of the warden to two rays of
// a fixed lens. The arm moves back as the projected distance closes.
// Camera coordinates are in metres; only presentation reads this state.
export class DuelCamera {
    pivot = new THREE.Vector3();
    target = new THREE.Vector3();
    distance = 0;
    pitch = 0;
    side = 0;

    reset() {
        this.distance = 0;
    }

    update(camera, view, dt, yaw, pitchTrim, zoomTrim) {
        const { hero, boss } = view;
        const fresh = !this.distance;
        const dx = metres(boss.x - hero.x);
        const dz = metres(boss.y - hero.y);
        const gap = Math.hypot(dx, dz);
        const close = 1 - THREE.MathUtils.smoothstep(gap, 2, 14);
        const maxPitch = THREE.MathUtils.clamp(9 + pitchTrim, 3, 28);
        const pitch = THREE.MathUtils.lerp(THREE.MathUtils.clamp(pitchTrim, -6, 15), maxPitch, close);
        this.pitch = fresh ? pitch : THREE.MathUtils.lerp(this.pitch, pitch, approach(6, dt));
        const elevation = THREE.MathUtils.degToRad(this.pitch);
        // A small offset keeps the two silhouettes apart on approach.
        const azimuth = yaw - 0.23;
        const sin = Math.sin(azimuth),
            cos = Math.cos(azimuth);
        placeInto(this.target, hero.x, hero.y);
        if (fresh) {
            this.pivot.copy(this.target);
        } else {
            this.pivot.lerp(this.target, approach(18, dt));
            this.pivot.sub(this.target).clampLength(0, 0.5).add(this.target);
        }
        const toward = (this.target.x - this.pivot.x + dx) * sin - (this.target.z - this.pivot.z + dz) * cos;
        const across = dx * cos + dz * sin;
        const half = Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5);
        const down = Math.tan(elevation + Math.atan(0.68 * half));
        const up = Math.tan(Math.atan(0.67 * half) - elevation);
        const head = 2 * WARDEN_HALF_HEIGHT + (boss.z ?? 0);
        const front = toward - metres(WARDEN_RADIUS) * 0.7;
        const fitHeight = (head - front * up) / (down + up);
        const fitWidth = (Math.abs(across) * 0.65 + metres(WARDEN_RADIUS)) / (0.85 * half * camera.aspect) - front;
        // A manual turn away must not pull the camera across the arena.
        const arm = Math.max(
            6.4 + zoomTrim,
            Math.min(20, fitHeight + Math.max(0, zoomTrim) * 0.65),
            Math.min(18, fitWidth),
        );
        // Pull back faster than the return. Bound lag on jumps and rushes
        // so the warden does not outrun the upper edge during an attack.
        const eased = THREE.MathUtils.lerp(this.distance, arm, approach(arm > this.distance ? 12 : 5, dt));
        this.distance = fresh ? arm : Math.max(arm - 0.75, eased);
        const shift = THREE.MathUtils.clamp(across * 0.42, -1.6, 1.6);
        this.side = fresh ? shift : THREE.MathUtils.lerp(this.side, shift, approach(10, dt));
        turn(this.pitch, THREE.MathUtils.radToDeg(azimuth), 0, camera.quaternion);
        camera.position.copy(this.pivot);
        camera.position.x += -sin * this.distance + cos * this.side;
        camera.position.z += cos * this.distance + sin * this.side;
        camera.position.y = this.distance * down;
    }
}
