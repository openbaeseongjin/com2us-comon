import * as THREE from 'three';
import { Paint, paintColor, withAlpha } from './paint.js';
import { approach, clamp01, metres } from './space.js';
import { LEAP_CHARGE_MS } from '../sim/leap.js';

const air = paintColor(0.86, 0.98, 1);
const clear = withAlpha(air, 0);
const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3(),
    d = new THREE.Vector3();
const velocity = new THREE.Vector3();

// A thin layer of passing air in camera space. Perspective gives each
// streak its own direction, even when looking sideways or falling vertically.
export class LeapWind {
    #paint = new Paint();
    #phase = 0;
    #lens = 0;
    #kick = 0;
    #speed = 0;
    #reduced = matchMedia('(prefers-reduced-motion: reduce)');

    constructor(group, signal) {
        const mesh = this.#paint.mesh;
        mesh.visible = false;
        mesh.renderOrder = 28;
        group.add(mesh);
        signal.addEventListener(
            'abort',
            () => {
                mesh.geometry.dispose();
                mesh.material.dispose();
            },
            { once: true },
        );
    }

    reset() {
        this.#kick = this.#speed = this.#lens = 0;
        this.#paint.mesh.visible = false;
    }

    // Compression before launch, a fast opening, then a damped rebound.
    lens(stage, hero, dt) {
        const reduced = this.#reduced.matches;
        const charge = (hero.leapMs || 0) / LEAP_CHARGE_MS;
        const v = velocity.set(metres(hero.vx), hero.vz, metres(hero.vy));
        const speed = hero.leapPower ? clamp01((v.length() - 22) / 200) : 0;
        if (this.#speed && !speed && hero.landingMs) {
            this.#kick = this.#speed;
        }
        this.#speed = speed;
        this.#phase += dt * (1.7 + 2.3 * speed);
        const target = reduced ? 0 : 13 * speed - 5 * charge;
        this.#lens += (target - this.#lens) * approach(speed ? 17 : 10, dt);
        const base = stage.camera.aspect < 1 ? 70 : 56;
        if (Math.abs(stage.lens - base - this.#lens) > 0.02) {
            stage.setLens(base + this.#lens);
        }
        const recoil = this.#kick;
        this.#kick *= Math.exp(-dt * 14);
        return reduced ? 0 : -0.24 * recoil + 0.42 * speed * clamp01(hero.vz / 180);
    }

    draw(camera) {
        const paint = this.#paint,
            mesh = paint.mesh;
        const speed = this.#speed;
        mesh.visible = speed > 0 && !this.#reduced.matches;
        if (!mesh.visible) {
            return;
        }
        mesh.position.copy(camera.position);
        mesh.quaternion.copy(camera.quaternion);
        const v = velocity.transformDirection(camera.matrixWorldInverse);
        const h = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)),
            w = h * camera.aspect;
        paint.begin();
        for (let i = 0; i < 76; i++) {
            const phase = (i * 0.75487766 + this.#phase * (0.8 + (i % 7) / 12)) % 1;
            const angle = i * 2.399963;
            const r = 0.46 + ((i * 0.381966) % 0.72);
            const x = w * r * Math.cos(angle),
                y = h * r * Math.sin(angle);
            const dx = -v.x - x * v.z,
                dy = -v.y - y * v.z;
            const t = (phase - 0.5) * 0.68;
            const u = x + dx * t,
                f = y + dy * t;
            const edge = clamp01((Math.hypot(u / w, f / h) - 0.42) * 2);
            const alpha = edge * Math.sin(phase * Math.PI) * speed * (i % 5 ? 0.56 : 0.82);
            if (alpha < 0.015) {
                continue;
            }
            const length = (0.07 + 0.24 * speed) * (0.5 + (i % 9) / 11);
            const width = (h * (i % 5 ? 0.0036 : 0.006)) / Math.max(0.4, Math.hypot(dx, dy));
            const tint = withAlpha(air, alpha);
            a.set(u - dx * length, f - dy * length, -1);
            b.set(u + dy * width, f - dx * width, -1);
            c.set(u + dx * length * 0.4, f + dy * length * 0.4, -1);
            d.set(u - dy * width, f + dx * width, -1);
            paint.quad(b, c, d, a, tint, clear, tint, clear);
        }
        paint.end();
    }
}
