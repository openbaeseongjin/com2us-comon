import { alignWardenBlade } from './enemy-blade.js';
import * as THREE from 'three';
import { WeaponMotion } from './weapon-motion.js';
import RAPIER from '../../vendor/rapier.js';
import { createMotionController, createMotionRig, driveMotionRig } from '../../vendor/gamekit/motion-matching.js';
import { REACTION_MS, DODGE_MS, LANDING_MS } from '../sim/core.js';
import { STEP_MS } from '../sim/frame.js';
import { PHYSICS_HZ } from '../sim/physics.js';
import { LEAP_CHARGE_MS } from '../sim/leap.js';
import { turn, clamp01 } from './space.js';

const DT_MS = 1000 / PHYSICS_HZ;
// 망토가 목표 각도에 접근하는 시간 상수. 물리 주기가 달라져도 감쇠 시간을 유지한다.
const CAPE_RESPONSE_MS = 70.7;
const CAPE_BLEND = 1 - Math.exp(-DT_MS / CAPE_RESPONSE_MS);
const REACTIONS = ['', 'hit', 'knock', 'rise'];
const AIR = ['', 'takeoff', 'air1', 'air2', 'air3', 'air', 'air3'];
const GOAL = [0];

// The motion rig still drives weapon grips and the landing. Only the held
// compression and long flight need poses beyond the normal jump clip.
function poseLeap(j, hero) {
    if (hero.leapMs > 0) {
        const power = clamp01(hero.leapMs / LEAP_CHARGE_MS);
        const bend = (32 + 30 * power) * clamp01(hero.leapMs / 250);
        // Equal and opposite shin and thigh angles keep both soles planted.
        j.body.position.set(0, 0.78 * (Math.cos(THREE.MathUtils.degToRad(bend)) - 1), 0.001 * bend);
        j.hips.quaternion.identity();
        turn(bend * 0.8, -12, 0, j.torso.quaternion);
        turn(-bend * 0.61, 10, 0, j.head.quaternion);
        turn(-bend, 0, 8, j.legR.quaternion);
        turn(-bend, 0, -8, j.legL.quaternion);
        turn(2 * bend, 0, 0, j.shinR.quaternion);
        j.shinL.quaternion.copy(j.shinR.quaternion);
        turn(-bend, 0, 0, j.footR.quaternion);
        j.footL.quaternion.copy(j.footR.quaternion);
        turn(12 + 12 * power, 0, 0, j.cape.quaternion);
    } else if (hero.leapPower > 0 && hero.air === 1) {
        // Extend at launch, lead with one knee at the apex, then drop the
        // trailing foot in time to meet the terrain.
        const dive = clamp01(0.5 - hero.vz / (40 + 320 * hero.leapPower));
        const tuck = Math.sin(Math.PI * dive);
        const forward = clamp01(Math.hypot(hero.vx, hero.vy) / 400);
        const lean = (1 - dive) * (10 + 32 * forward);
        turn(lean, -16, 0, j.torso.quaternion);
        turn(-lean * 0.76 + 12 * dive, 12, 0, j.head.quaternion);
        turn(-24 - 55 * tuck, 0, 11, j.legR.quaternion);
        turn(34 + 50 * tuck, 0, 0, j.shinR.quaternion);
        turn(lean * 0.7 - 18 * dive, 0, -11, j.legL.quaternion);
        turn(16 + 33 * tuck, 0, 0, j.shinL.quaternion);
        turn(38 + 70 * dive, 0, 0, j.cape.quaternion);
    }
}

function selectHero(actor, h, moving) {
    if (h.air) {
        const id = h.air === 1 && h.vz < 4 ? 'air' : AIR[h.air];
        actor.drive(id, id === 'takeoff' ? 320 : 0);
    } else if (h.dodgeMs > 0) {
        actor.drive('roll', DODGE_MS);
    } else if (h.parryMs > 0 || h.parryFlashMs > 0 || h.parryRecoveryMs > 0) {
        actor.drive('parry');
    } else if (h.attack) {
        const action = h.attack.heavy
            ? h.reach === 7
                ? 'air3'
                : 'smash' + h.reach
            : 'light' + THREE.MathUtils.clamp(h.chain, 1, 4);
        actor.drive(action, h.attack.durationMs, h.attack.timeMs);
    } else if (h.landingMs > 0) {
        actor.drive('land', LANDING_MS);
    } else {
        actor.drive(moving ? 'run' : 'idle');
    }
}
const reverseGaits = new Set(['backLeft', 'backRight']);
const gaits = new Set(['run', 'stepLeft', 'stepRight', 'backLeft', 'backRight']);

// Pick a trained lower-body trajectory from actual displacement, not the
// intended action. Wall contacts can redirect a step or bring it to a halt.
function bossGait(b, dx, dy) {
    const x = Math.cos(b.angle),
        y = Math.sin(b.angle);
    const forward = dx * x + dy * y;
    const right = dy * x - dx * y;
    if (forward < -0.4 * Math.abs(right)) {
        return right < 0 ? 'backLeft' : 'backRight';
    }
    if (Math.abs(right) > forward) {
        return right < 0 ? 'stepLeft' : 'stepRight';
    }
    return 'run';
}
// Each pattern deliberately selects a compatible trained body trajectory.
// Multi-hit timing is composed from the same validated cut clips, while the
// independent ground/energy geometry retains the exact combat timing.
const BOSS_MOTION_FAMILY = Object.freeze({
    cleave: 'cleave',
    rush: 'rush',
    wave: 'wave',
    smash: 'smash',
    cross: 'cross',
    jab: 'rush',
    slam: 'smash',
    volley: 'wave',
    wall: 'cross',
    donut: 'wave',
    double: 'cleave',
    beam: 'cross',
    marks: 'smash',
});

function selectBoss(actor, b, moving) {
    if (b.parried) {
        actor.drive('stagger', b.durationMs, b.durationMs - b.timerMs);
    } else if (b.state !== 'idle') {
        const family = BOSS_MOTION_FAMILY[b.pattern];
        const elapsed = b.durationMs - b.timerMs;
        if (b.pattern === 'double' && b.state === 'active') {
            if (elapsed <= 150) {
                actor.drive('cleave-active', 150, elapsed);
            } else if (elapsed < 850) {
                actor.drive('cleave-windup', 700, elapsed - 150);
            } else {
                actor.drive('cleave-active', 250, elapsed - 850);
            }
        } else {
            actor.drive(family + '-' + b.state, b.durationMs, elapsed);
        }
    } else {
        actor.drive(moving ? actor.gait : 'idle');
    }
}
class MotionBody {
    #controllers = new Map();
    #cursorMs = 0;
    #durationMs = 0;
    #lastTimeMs = 0;
    #previousX;
    #previousY;
    #movingForMs = 0;
    #travelMs = 0;
    #blendMs = 150;
    #blend = 0;
    #cape = -0.28;
    alpha = 0;
    renderDt = 0;
    #impact = new THREE.Vector3();
    #point = new THREE.Vector3();
    #impulse = new THREE.Vector3();
    #offset = new THREE.Vector3();
    #toLocal = new THREE.Quaternion();
    #axis = new THREE.Vector3();
    #lean = new THREE.Vector3();
    #leanRotation = new THREE.Quaternion();
    #mass;
    #torso;
    // Body is the local parent of the chest. Keep the feet planted while
    // tilting the shoulders, then solve both hands from these shoulders.
    #applyLean = () => {
        const angle = this.#lean.length();
        if (angle > 1e-6) {
            this.#axis.copy(this.#lean).applyQuaternion(this.#toLocal).normalize();
            this.#torso.premultiply(this.#leanRotation.setFromAxisAngle(this.#axis, angle));
        }
    };
    #lead = new THREE.Vector3();
    #inverse = new THREE.Quaternion();
    action = '';
    gait = 'run';
    inputId = 0;
    previousId = 0;

    constructor(world, models, select) {
        this.models = models;
        this.select = select;
        this.rig = models.idle.rig;
        this.#mass = this.rig.reduce((sum, part) => sum + part.mass, 0);
        this.physical = createMotionRig({ world, rig: this.rig, three: THREE, rapier: RAPIER });
        this.actual = this.rig.flatMap((b) => b.rest);
        this.goals = this.rig.map(() => ({
            center: new THREE.Vector3(),
            rotation: new THREE.Quaternion(),
            previous: new THREE.Vector3(),
            from: new THREE.Vector3(),
            facing: new THREE.Quaternion(),
            displayed: new THREE.Quaternion(),
        }));
    }

    step(body, rate, first) {
        this.rate = rate;
        // 같은 위치가 잠깐 반복되어도 걷기 주기를 처음부터 다시 시작하지 않는다.
        this.#movingForMs = Math.max(0, this.#movingForMs - DT_MS);
        if (first) {
            const walkingBoss = this.select === selectBoss && body.state === 'idle' && !body.reaction;
            const dx = body.x - this.#previousX;
            const dy = body.y - this.#previousY;
            // Accumulate a little travel before picking a new direction.
            // Subpixel corrections against a wall are not a new step.
            this.#travelMs += this.renderDt * 1000;
            const distance = Math.hypot(dx, dy);
            const moved = walkingBoss ? distance > Math.max(1.25, (25 * this.#travelMs) / 1000) : distance > 0.12;
            if (moved) {
                this.#movingForMs = STEP_MS + 2 * DT_MS;
                if (walkingBoss) {
                    this.gait = bossGait(body, dx, dy);
                }
            }
            if (!walkingBoss || moved || this.#previousX === undefined || this.#travelMs >= STEP_MS * 2) {
                this.#travelMs = 0;
                this.#previousX = body.x;
                this.#previousY = body.y;
            }
        }
        if (body.reaction) {
            this.drive(REACTIONS[body.reaction], REACTION_MS[body.reaction], body.reactionTimeMs);
        } else {
            this.select(this, body, this.#movingForMs > 0);
        }
        if (!gaits.has(this.action)) {
            this.#movingForMs = 0;
        }
        this.#cape += ((gaits.has(this.action) ? -0.74 : -0.28) - this.#cape) * CAPE_BLEND;
    }

    // The physics event is already signed in world coordinates. Convert it
    // once, in the frame actually used to display this combatant.
    strike(event) {
        this.#impulse.set(event.impulseX ?? 0, event.impulseY ?? 0, event.impulseZ ?? 0);
        if (!this.#impulse.lengthSq()) {
            return;
        }
        this.#impact.add(this.#impulse.applyQuaternion(this.#toLocal));
        this.#point.set(event.contactX ?? 0, event.contactY ?? 0, event.contactZ ?? 0).applyQuaternion(this.#toLocal);
    }

    drive(id, durationMs = 0, timeMs = 0) {
        const model = this.models[id];
        if (!this.#controllers.has(id)) {
            if (!model || model.driveHz !== PHYSICS_HZ) {
                throw new Error(String(PHYSICS_HZ) + 'Hz 동작 모델 확인 필요: ' + id);
            }
            this.#controllers.set(id, createMotionController(model));
        }
        const controller = this.#controllers.get(id);
        const loop = gaits.has(id) || id === 'idle' || id === 'air';
        const restart =
            id !== this.action || timeMs + 20 < this.#lastTimeMs || (loop && this.#cursorMs >= this.#durationMs);
        this.#lastTimeMs = timeMs;
        if (restart) {
            // 동작 전환 때만 직전 목표를 이어 받는다. 다음 공격과 피격은 지연시키지 않는다.
            this.#blend =
                this.action && id !== this.action && (id === 'idle' || gaits.has(id) || id.endsWith('-windup')) ? 1 : 0;
            if (this.#blend) {
                for (const g of this.goals) {
                    g.from.copy(g.previous);
                    g.facing.copy(g.rotation);
                }
            }
            // All warden steps share the same source gait. Retain its phase
            // on a turn, including when the new clip runs in reverse.
            const turning = this.action !== id && gaits.has(id) && gaits.has(this.action);
            this.#blendMs = this.select === selectBoss && gaits.has(id) ? 220 : 150;
            let phase = turning ? this.#cursorMs / this.#durationMs : 0;
            if (turning && reverseGaits.has(this.action) !== reverseGaits.has(id)) {
                phase = 1 - phase;
            }
            this.action = id;
            this.#durationMs = controller.start(GOAL).durationMs;
            this.#cursorMs = (phase % 1) * this.#durationMs;
            if (this.#cursorMs > 0) {
                controller.step(this.#cursorMs);
            }
        }
        const { bodies } = this.physical;
        for (const [i, b] of bodies.entries()) {
            const p = b.translation(),
                q = b.rotation(),
                r = this.rig[i].rest;
            const sign = q.x * r[3] + q.y * r[4] + q.z * r[5] + q.w * r[6] < 0 ? -1 : 1;
            const j = i * 7;
            this.actual[j] = p.x;
            this.actual[j + 1] = p.y;
            this.actual[j + 2] = p.z;
            this.actual[j + 3] = q.x * sign;
            this.actual[j + 4] = q.y * sign;
            this.actual[j + 5] = q.z * sign;
            this.actual[j + 6] = q.w * sign;
        }
        // 기술별 판정 시간과 보스 단계별 예고 시간에 맞춰 모델 시계를 조정한다.
        const scale = this.#durationMs / (durationMs || this.#durationMs);
        const desired = Math.min(
            this.#durationMs,
            Math.max(timeMs * scale, this.#cursorMs + DT_MS * this.rate * scale),
        );
        const { pose } = controller.step(Math.max(0.001, desired - this.#cursorMs), this.actual);
        this.#cursorMs = desired;
        this.#blend = Math.max(0, this.#blend - DT_MS / this.#blendMs);
        const weight = THREE.MathUtils.smoothstep(this.#blend, 0, 1);
        for (const [i, g] of this.goals.entries()) {
            g.center.fromArray(pose, 7 * i).lerp(g.from, weight);
            g.rotation.fromArray(pose, 7 * i + 3).slerp(g.facing, weight);
            this.#lead
                .subVectors(g.center, g.previous)
                .multiplyScalar(restart ? 0 : (model.drive.leadMs || 0) / DT_MS)
                .clampLength(0, 0.2);
            g.previous.copy(g.center);
            g.center.add(this.#lead);
        }
        const loose = id === 'knock' ? THREE.MathUtils.clamp(1 - this.#cursorMs / 460, 0, 1) : 0;
        const drive = model.drive;
        driveMotionRig(
            bodies,
            this.goals,
            loose
                ? {
                      ...drive,
                      damping: (drive.damping ?? 0.6) * (1 - 0.85 * loose),
                      angularBlend: (drive.angularBlend ?? 0.65) * (1 - 0.91 * loose),
                  }
                : drive,
        );
        if (this.#impact.lengthSq()) {
            const origin = bodies[0].translation();
            this.#point.add(origin);
            // Distribute the measured change in velocity across the exposed
            // upper-body masses. The joint solver carries the rest of the load.
            const dv = this.#impact.divideScalar(this.#mass).clampLength(0, drive.maxSpeed ?? 12);
            for (const [i, part] of this.rig.entries()) {
                if (part.name !== 'Torso' && !part.name.startsWith('Arm ')) {
                    continue;
                }
                const body = bodies[i],
                    centre = body.translation();
                const at = this.#offset.subVectors(this.#point, centre).clampLength(0, part.radius).add(centre);
                body.applyImpulseAtPoint(this.#impulse.copy(dv).multiplyScalar(body.mass()), at, true);
            }
            this.#impact.set(0, 0, 0);
        }
    }

    apply(rig) {
        // 부모의 월드 회전을 제거해 스킨의 로컬 회전을 얻는다. 위치는 뼈 길이를 유지한다.
        const { bodies } = this.physical;
        const { body, cape } = rig.joints;
        // actual은 마지막 물리 스텝 직전의 값이다. 화면 주기가 어긋나도 두 표본 사이를 그린다.
        body.position.fromArray(this.actual).lerp(bodies[0].translation(), this.alpha);
        body.position.y -= rig.hipHeight;
        body.quaternion.identity();
        for (const [i, { parent, j }] of this.rig.entries()) {
            const rotation = this.goals[i].displayed
                .fromArray(this.actual, 7 * i + 3)
                .slerp(this.#inverse.copy(bodies[i].rotation()), this.alpha);
            const q = rig.nodes[j].quaternion.copy(rotation);
            if (parent >= 0 && rig.nodes[j].parent !== body) {
                q.premultiply(this.#inverse.copy(this.goals[parent].displayed).invert());
            }
        }
        cape.rotation.x = this.#cape;
        this.#torso = rig.joints.torso.quaternion;
        this.#toLocal.copy(rig.root.quaternion).invert();
        // Up rotated about (Z,0,-X) points along the solver's horizontal lean.
        const actor = this.actor;
        if (this.weaponPose && actor && !actor.reaction) {
            poseLeap(rig.joints, actor);
        }
        this.#axis.set(actor?.rigLeanZ ?? 0, 0, -(actor?.rigLeanX ?? 0));
        this.#lean.lerp(this.#axis, 1 - Math.exp(-0.5 * PHYSICS_HZ * this.renderDt));
        if (this.weaponPose && actor) {
            this.weaponPose.apply(rig, actor, this.renderDt, this.#applyLean);
        } else {
            this.#applyLean();
            if (!this.weaponPose) {
                alignWardenBlade(actor, rig);
            }
        }
        rig.root.updateMatrixWorld(true);
        rig.writeBones();
    }
}

// 판정 월드와 분리된 자세 전용 월드. 두 골격은 바닥과만 충돌하고 루트 이동은 전투 규칙이 맡는다.
export class BattleMotion {
    #pendingMs = 0;
    #world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    constructor({ hero, boss }) {
        this.#world.timestep = DT_MS / 1000;
        this.#world.createCollider(
            RAPIER.ColliderDesc.cuboid(10, 0.1, 10).setTranslation(0, -0.1, 0).setCollisionGroups(0x20001),
        );
        this.hero = new MotionBody(this.#world, hero, selectHero);
        this.hero.weaponPose = new WeaponMotion();
        this.boss = boss ? new MotionBody(this.#world, boss, selectBoss) : null;
    }

    hit(event) {
        (event.type === 'hurt' ? this.hero : this.boss)?.strike(event);
    }

    update(view, dt, actionDt) {
        if (view.status !== 'fighting' || view.state === 'paused') {
            return;
        }
        this.hero.actor = view.hero;
        if (this.boss) {
            this.boss.actor = view.boss;
            this.boss.renderDt = dt;
        }
        this.hero.renderDt = dt;
        this.#pendingMs += dt * 1000;
        const rate = dt ? actionDt / dt : 1;
        let first = true;
        while (this.#pendingMs + 1e-8 >= DT_MS) {
            // 자세 보간의 앞 표본은 이번 물리 스텝의 입력을 아직 포함하지 않는다.
            if (view.actionId) {
                this.hero.previousId = this.hero.inputId;
                this.hero.inputId = view.actionId;
            }
            this.hero.step(view.hero, rate, first);
            this.boss?.step(view.boss, rate, first);
            first = false;
            this.#world.step();
            this.#pendingMs -= DT_MS;
        }
        this.hero.alpha = Math.max(0, this.#pendingMs / DT_MS);
        if (this.boss) {
            this.boss.alpha = this.hero.alpha;
        }
    }

    dispose() {
        this.hero.physical.dispose();
        this.boss?.physical.dispose();
        this.#world.free();
    }
}
