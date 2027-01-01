import * as THREE from 'three';
import { TICK_RATE } from '../sim/frame.js';
import { rivalName, seatColors } from '../ui/rival-labels.js';
import { Paint, withAlpha } from './paint.js';
import { place, placeInto } from './space.js';

const lifetime = 1.2 * TICK_RATE;
const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3(),
    d = new THREE.Vector3();
const side = new THREE.Vector3(),
    eye = new THREE.Vector3(),
    screen = new THREE.Vector3();

// A single world-space ribbon per leap, with the terrain depth test left on.
function ribbon(paint, path, camera, tick, tint) {
    let previous;
    for (let i = 0; i < path.length; i++) {
        const { point, at } = path[i];
        const fade = 1 - (tick - at) / lifetime;
        eye.subVectors(camera.position, point);
        const width = Math.min(1.8, 0.09 + eye.length() * 0.0025) * fade;
        side.subVectors(path[Math.min(path.length - 1, i + 1)].point, path[Math.max(0, i - 1)].point);
        side.cross(eye).normalize().multiplyScalar(width);
        c.copy(point).add(side);
        d.copy(point).sub(side);
        const color = withAlpha(tint, 0.82 * fade);
        if (previous) {
            paint.quad(a, b, d, c, previous, previous, color, color);
        }
        previous = color;
        a.copy(c);
        b.copy(d);
    }
}

function showMarker(marker, label, point, distance, camera, used) {
    if (distance < 18) {
        return false;
    }
    screen.copy(point).project(camera);
    if (Math.abs(screen.z) > 1 || Math.abs(screen.y) > 1 || Math.abs(screen.x) > 1) {
        return false;
    }
    const x = ((1 + screen.x) * innerWidth) / 2;
    const y = ((1 - screen.y) * innerHeight) / 2 - 8;
    // Reserve the status strip, map, local hero and touch controls. When
    // several rivals line up, only label the nearest one at that point.
    if (
        x < 64 ||
        x > innerWidth - 64 ||
        y < 132 ||
        y > innerHeight * 0.77 ||
        (y < 0.26 * innerHeight + 36 && (x < 0.28 * innerWidth || x > 0.78 * innerWidth)) ||
        (Math.abs(screen.x) < 0.14 && screen.y < -0.04) ||
        used.some((p) => Math.abs(x - p.x) < 124 && Math.abs(y - p.y) < 30)
    ) {
        return false;
    }
    used.push({ x, y });
    const text = label + ' · ' + Math.round(distance) + 'm';
    if (marker.textContent !== text) {
        marker.textContent = text;
    }
    marker.style.transform = 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px) translate(-50%, -100%)';
    return true;
}

export class RivalSignals {
    #paint = new Paint();
    #reduced = matchMedia('(prefers-reduced-motion: reduce)');
    #tracks = new Map();
    #online;

    constructor(group, signal) {
        const mesh = this.#paint.mesh;
        mesh.visible = false;
        mesh.material.color.setScalar(1.25);
        group.add(mesh);
        signal.addEventListener(
            'abort',
            () => {
                mesh.removeFromParent();
                mesh.geometry.dispose();
                mesh.material.dispose();
                this.exit();
            },
            { once: true },
        );
    }

    enter(online) {
        this.#online = online;
    }

    exit() {
        for (const track of this.#tracks.values()) {
            track.marker.remove();
        }
        this.#tracks.clear();
        this.#paint.mesh.visible = false;
    }

    #create(seat) {
        const marker = document.createElement('span');
        marker.className = 'rival-marker';
        marker.style.setProperty('--seat', seatColors[seat]);
        document.querySelector('#hunt-ui').prepend(marker);
        const track = {
            marker,
            label: rivalName(seat, this.#online),
            tint: new THREE.Color(seatColors[seat]),
            point: new THREE.Vector3(),
            path: [],
        };
        this.#tracks.set(seat, track);
        return track;
    }

    draw(camera, peers, hero, tick) {
        const local = place(hero.x, hero.y, hero.ground + hero.z + 1);
        const visible = [];
        this.#paint.begin();
        for (const [seat, track] of this.#tracks) {
            if (!peers.some((peer) => peer.seat === seat + 1 && peer.battle)) {
                track.marker.remove();
                this.#tracks.delete(seat);
            }
        }
        for (const peer of peers) {
            if (!peer.battle) {
                continue;
            }
            const seat = peer.seat - 1;
            const track = this.#tracks.get(seat) ?? this.#create(seat);
            const { path, tint } = track;
            const other = peer.battle.hero;
            const point = placeInto(track.point, peer.x, peer.y, peer.ground + other.z + 1);
            const last = path.at(-1);
            if (last && (last.at > tick || last.point.distanceTo(point) > 70 || this.#reduced.matches)) {
                path.length = 0;
            }
            while (path.length && tick - path[0].at >= lifetime) {
                path.shift();
            }
            if (other.leapPower && !this.#reduced.matches && last?.at !== tick) {
                if (!track.inFlight) {
                    path.length = 0;
                }
                path.push({ point: point.clone(), at: tick });
            }
            track.inFlight = !!other.leapPower;
            if (path.length > 1) {
                ribbon(this.#paint, path, camera, tick, tint);
            }
            track.distance = local.distanceTo(point);
            point.y += 1.25;
            visible.push(track);
        }
        const used = [];
        for (const track of visible.sort((a, b) => a.distance - b.distance)) {
            track.marker.hidden = !showMarker(track.marker, track.label, track.point, track.distance, camera, used);
        }
        this.#paint.mesh.visible = this.#paint.count > 0;
        if (this.#paint.mesh.visible) {
            this.#paint.end();
        }
    }
}
