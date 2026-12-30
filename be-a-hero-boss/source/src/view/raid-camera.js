import * as T from 'three';
import { RigidBatch } from '../../vendor/gamekit/three-kit.js';
import { ARENA, WARDEN_HALF_HEIGHT, WARDEN_RADIUS, WARDEN_SCALE } from '../sim/arena.js';
import { AttackIndicators } from './effects.js';
import { Paint } from './paint.js';
import { CharacterRig } from './rig.js';
import { HeroView } from './hero-view.js';
import { BossView } from './boss-view.js';
import { ShadowViews } from './shadow-view.js';
import { metres, placeInto, approach, deltaAngle } from './space.js';

// The little camera reads the most recent arena sample directly. Only the bones
// and camera belong to this view; never borrow a local actor's transforms.
function fighter(scene, actor, hero) {
    const batch = new RigidBatch(T);
    for (let i = 0; i < actor.source.joints.length; i++) {
        batch.add();
    }
    const rig = new CharacterRig(actor.source, batch.bones, actor.rig.sole);
    if (!hero) {
        rig.root.scale.setScalar(WARDEN_SCALE);
    }
    const colors = [];
    let cloak;
    actor.group.traverse((part) => {
        if (!part.isSkinnedMesh || part === actor.silhouette) {
            return;
        }
        const material = new T.MeshLambertMaterial({ color: part.userData.watchColor });
        if (part.name === 'BossEmber' || part.name === 'BossBladeCore') {
            material.emissive.set(0xff571e);
        } else {
            colors.push(material);
        }
        if (actor.cloakMaterials?.includes(part.material)) {
            cloak = material;
        }
        batch.mesh(part.geometry, material);
    });
    scene.add(rig.root, batch.root);
    const view = hero ? new HeroView(rig, { value: new T.Color() }) : new BossView(rig);
    return (frame, dt, fresh, tint) => {
        if (fresh) {
            view.reset(frame);
            cloak?.color.set(tint);
        }
        const pose = hero ? frame.hero : frame.boss;
        const flash = pose.hurtMs > 0 ? 0xffc288 : pose.state === 'windup' ? 0xff5026 : 0;
        for (const material of colors) {
            material.emissive.set(flash).multiplyScalar(Math.min(0.34, (pose.hurtMs || 30) / 340));
        }
        view.tick(frame, dt, null, hero);
    };
}

// One baked tile pattern instead of drawing a second full arena and its lights.
function stoneFloor(scene) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 512;
    const ctx = tile.getContext('2d');
    ctx.translate(256, 256);
    ctx.fillStyle = '#372c27';
    ctx.fillRect(-256, -256, 512, 512);
    for (let ring = 0; ring < 8; ring++) {
        const count = Math.max(1, ring * 4);
        const step = (2 * Math.PI) / count;
        for (let i = 0; i < count; i++) {
            const a = (i + (ring % 2) * 0.5) * step;
            ctx.beginPath();
            ctx.arc(0, 0, 32 * ring + 1, a, a + step);
            ctx.arc(0, 0, 32 * ring + 31, a + step, a, true);
            ctx.closePath();
            ctx.fillStyle = ['#70594a', '#725c4e', '#665348', '#715848', '#695447'][(i * 2 + ring) % 5];
            ctx.fill();
            ctx.lineWidth = 1;
            ctx.strokeStyle = '#42332c';
            ctx.stroke();
        }
    }
    ctx.strokeStyle = '#c4a16a';
    ctx.lineWidth = 3;
    for (const radius of [62, 190, 245, 252]) {
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, 2 * Math.PI);
        ctx.stroke();
    }
    const texture = new T.CanvasTexture(tile);
    texture.colorSpace = T.SRGBColorSpace;
    const floor = ground(scene, new T.CircleGeometry(metres(ARENA.radius), 64), 0xffffff);
    floor.material.map = texture;
}

function ground(scene, geometry, color, opacity = 1) {
    const mesh = new T.Mesh(geometry, new T.MeshBasicMaterial({ color, transparent: opacity < 1, opacity }));
    mesh.rotation.x = -Math.PI / 2;
    scene.add(mesh);
    return mesh;
}

export class RaidCamera {
    scene = new T.Scene();
    camera = new T.OrthographicCamera(-8, 8, 4.5, -4.5, 0.1, 70);
    focus = new T.Vector3();
    last = -Infinity;
    angle = 0;
    constructor(stage, canvas) {
        const scene = this.scene;
        // A small independent surface stays visible inside native shop dialogs.
        // It has no bloom, depth prepass or shadow maps.
        this.renderer = new T.WebGLRenderer({ canvas, antialias: true });
        this.renderer.setSize(320, 180, false);
        scene.background = new T.Color(0x211918);
        const key = new T.DirectionalLight(0xffe2bb, 3.2);
        key.position.set(4, 8, 5);
        scene.add(key, new T.HemisphereLight(0xfff5df, 0xbb7571, 1.85));
        stoneFloor(scene);
        this.paint = new Paint();
        this.indicators = new AttackIndicators(this.paint);
        scene.add(this.paint.mesh);
        this.hero = fighter(scene, stage.hero, true);
        this.boss = fighter(scene, stage.boss, false);
        this.shadows = new ShadowViews({ scene, boss: stage.boss });
        this.heroMark = ground(scene, new T.RingGeometry(0.48, 0.59, 24), 0xafffff);
        this.bossMark = ground(scene, new T.CircleGeometry(metres(WARDEN_RADIUS), 32), 0x160904, 0.65);
        stage.signal.addEventListener('abort', () => this.dispose(), { once: true });
    }
    draw(arena, challenge, tint) {
        const now = performance.now();
        const fresh = this.challenge !== challenge;
        if (!fresh && (this.arena === arena || now - this.last < 1000 / 15)) {
            return;
        }
        const dt = Math.min(0.1, (now - this.last) / 1000);
        this.last = now;
        this.challenge = challenge;
        this.arena = arena;
        const { hero, boss } = arena;
        this.hero(arena, dt, fresh, tint);
        this.boss(arena, dt, fresh);
        this.shadows.update(arena, dt);
        placeInto(this.heroMark.position, hero.x, hero.y, 0.04);
        placeInto(this.bossMark.position, boss.x, boss.y, 0.03);
        this.bossMark.material.color.set(boss.state === 'windup' ? 0xcd4118 : 0x160904);
        // Keep a slight overhead angle and both players in shot when they
        // separate. The tilt leaves room for the boss's jumping attack.
        const dx = boss.x - hero.x,
            dy = boss.y - hero.y;
        const angle = T.MathUtils.radToDeg(Math.atan2(dy, dx));
        this.angle = fresh ? angle : this.angle + deltaAngle(this.angle, angle) * approach(10, dt);
        const theta = T.MathUtils.degToRad(this.angle + 19);
        const height = Math.max(hero.z + 1.8, boss.z + 2 * WARDEN_HALF_HEIGHT);
        placeInto(this.focus, (hero.x + boss.x) / 2, (hero.y + boss.y) / 2, height * 0.46);
        const camera = this.camera;
        camera.position.set(-20 * Math.sin(theta), 14, 20 * Math.cos(theta)).add(this.focus);
        camera.lookAt(this.focus);
        const spread = metres(Math.hypot(dx, dy));
        const zoom = 16 / Math.max(spread + 6.5, 1.9 * height + 1.2);
        camera.zoom = fresh ? zoom : Math.min(zoom, T.MathUtils.lerp(camera.zoom, zoom, approach(4, dt)));
        camera.updateProjectionMatrix();
        this.paint.begin();
        this.indicators.draw(arena, camera);
        this.paint.end();
        this.renderer.render(this.scene, this.camera);
    }
    dispose() {
        this.scene.traverse((part) => {
            part.skeleton?.dispose();
            part.material?.map?.dispose();
            part.material?.dispose();
            if (!part.isSkinnedMesh) {
                part.geometry?.dispose();
            }
        });
        this.renderer.dispose();
    }
}
