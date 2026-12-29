import * as THREE from 'three';
import { WeaponMotion } from './weapon-motion.js';
import RAPIER from '../../vendor/rapier.js';
import { createMotionController, createMotionRig, driveMotionRig } from '../../vendor/gamekit/motion-matching.js';
import { REACTION_MS, DODGE_MS, LANDING_MS } from '../sim/core.js';
import { STEP_MS } from '../sim/frame.js';
import { PHYSICS_HZ } from '../sim/physics.js';

const DT_MS = 1000 / PHYSICS_HZ;
// 망토가 목표 각도에 접근하는 시간 상수. 물리 주기가 달라져도 감쇠 시간을 유지한다.
const CAPE_RESPONSE_MS = 70.7;
const CAPE_BLEND = 1 - Math.exp(-DT_MS / CAPE_RESPONSE_MS);
const REACTIONS = ['', 'hit', 'knock', 'rise'];
const AIR = ['', 'takeoff', 'air1', 'air2', 'air3', 'air', 'air3'];
const GOAL = [0];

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
function selectBoss(actor, b, moving) {
    if (b.parried) {
        actor.drive('stagger', b.durationMs, b.durationMs - b.timerMs);
    } else if (b.state !== 'idle') {
        actor.drive(b.pattern + '-' + b.state, b.durationMs, b.durationMs - b.timerMs);
    } else {
        actor.drive(moving ? 'run' : 'idle');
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
    #blend = 0;
    #cape = -0.28;
    alpha = 0;
    #impact = 0;
    #lead = new THREE.Vector3();
    #inverse = new THREE.Quaternion();
    action = '';
    inputId = 0;
    previousId = 0;

    constructor(world, models, select) {
        this.models = models;
        this.select = select;
        this.rig = models.idle.rig;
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
            if (
                this.#previousX !== undefined &&
                Math.hypot(body.x - this.#previousX, body.y - this.#previousY) > 0.12
            ) {
                this.#movingForMs = STEP_MS + 2 * DT_MS;
            }
            this.#previousX = body.x;
            this.#previousY = body.y;
        }
        if (body.reaction) {
            this.drive(REACTIONS[body.reaction], REACTION_MS[body.reaction], body.reactionTimeMs);
        } else {
            this.select(this, body, this.#movingForMs > 0);
        }
        if (this.action !== 'run') {
            this.#movingForMs = 0;
        }
        this.#cape += ((this.action === 'run' ? -0.74 : -0.28) - this.#cape) * CAPE_BLEND;
    }

    // 이동은 전투 월드가 처리한다. 여기서는 맞은 쪽 어깨와 팔이 뒤늦게 따라오는 회전만 더한다.
    strike(side, strength) {
        this.#impact = strength;
        this.side = side;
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
        const loop = id === 'run' || id === 'idle' || id === 'air';
        const restart =
            id !== this.action || timeMs + 20 < this.#lastTimeMs || (loop && this.#cursorMs >= this.#durationMs);
        this.#lastTimeMs = timeMs;
        if (restart) {
            // 동작 전환 때만 직전 목표를 이어 받는다. 다음 공격과 피격은 지연시키지 않는다.
            this.#blend =
                this.action && id !== this.action && (id === 'idle' || id === 'run' || id.endsWith('-windup')) ? 1 : 0;
            if (this.#blend) {
                for (const g of this.goals) {
                    g.from.copy(g.previous);
                    g.facing.copy(g.rotation);
                }
            }
            this.action = id;
            this.#durationMs = controller.start(GOAL).durationMs;
            this.#cursorMs = 0;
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
        this.#blend = Math.max(0, this.#blend - DT_MS / 150);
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
        if (this.#impact) {
            for (const [i, part] of this.rig.entries()) {
                const weight = part.name === 'Torso' ? 1 : part.name.startsWith('Arm ') ? 0.65 : 0;
                if (!weight) {
                    continue;
                }
                const body = bodies[i];
                const speed = weight * this.#impact;
                const v = body.angvel();
                body.setAngvel({ x: v.x + speed, y: v.y + speed * this.side, z: v.z + speed * this.side * 0.55 }, true);
                body.applyImpulse({ x: 0, y: 0, z: speed * 0.32 * body.mass() }, true);
            }
            this.#impact = 0;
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
        if (this.weaponPose && this.viewHero) {
            this.weaponPose.apply(rig, this.viewHero, this.renderDt);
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

    hit(event, view) {
        const heroHit = event.type === 'hurt';
        const target = heroHit ? view.hero : view.boss;
        const attacker = heroHit ? view.boss : view.hero;
        const direction = Math.atan2(attacker.y - target.y, attacker.x - target.x);
        const side = Math.sin(direction - target.angle) >= 0 ? 1 : -1;
        (heroHit ? this.hero : this.boss)?.strike(side, event.poiseBreak ? 11 : event.heavy ? 5 : 3);
    }

    update(view, dt, actionDt) {
        if (view.status !== 'fighting' || view.state === 'paused') {
            return;
        }
        this.hero.viewHero = view.hero;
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
