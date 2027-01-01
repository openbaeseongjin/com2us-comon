import { groundHeight } from './world-map.js';
import { WARDEN_SCALE, WARDEN_HALF_HEIGHT } from './arena.js';
import R from './attack-shapes.js';
import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { weaponTarget, gripSpacing, strikingRight } from './weapon-target.js';
import { UNARMED } from './gear.js';
import { STEP_MS } from './frame.js';

// A weapon is an independent dynamic body. Driven springs hold the grips;
// only the grip targets and preferred orientation come from the motion model.
const masses = [1.4, 3.4, 2.6, 4.2, 5.6, 10, 2.6, 3.2, 1.1, 1.1];
const lengths = [1.36, 2.01, 2.36, 2.02, 1.11, 2.8 * WARDEN_SCALE, 1.67];
export const WEAPON = 8,
    HOSTILE = 16;
const ZERO = { x: 0, y: 0, z: 0 };
const X = { x: 1, y: 0, z: 0 },
    Y = { x: 0, y: 1, z: 0 };
const vec = ([x, y, z]) => ({ x, y, z });
const add = (a, b, k = 1) => ({ x: a.x + k * b.x, y: a.y + k * b.y, z: a.z + k * b.z });
const mul = (a, k) => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const length = (a) => M.hypot(a.x, a.y, a.z);
const bound = (v, max) => mul(v, M.min(1, max / M.max(1e-8, length(v))));
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const rotate = (q, v) => add(v, cross(q, add(cross(q, v), v, q.w)), 2);
function basis(x, y) {
    const z = cross(x, y);
    // Largest diagonal avoids cancellation near a half-turn.
    const d = x.x + y.y + z.z;
    let a, b, c, w;
    if (d > 0) {
        a = y.z - z.y;
        b = z.x - x.z;
        c = x.y - y.x;
        w = d + 1;
    } else if (x.x > y.y && x.x > z.z) {
        a = 1 + x.x - y.y - z.z;
        b = x.y + y.x;
        c = x.z + z.x;
        w = y.z - z.y;
    } else if (y.y > z.z) {
        a = x.y + y.x;
        b = 1 + y.y - x.x - z.z;
        c = y.z + z.y;
        w = z.x - x.z;
    } else {
        a = x.z + z.x;
        b = y.z + z.y;
        c = 1 + z.z - x.x - y.y;
        w = x.y - y.x;
    }
    const mag = M.sqrt(a * a + b * b + c * c + w * w);
    return { x: a / mag, y: b / mag, z: c / mag, w: w / mag };
}
function rotationError(from, to) {
    const v = add(add(mul(to, from.w), from, -to.w), cross(from, to));
    const w = to.w * from.w + to.x * from.x + to.y * from.y + to.z * from.z;
    const l = length(v);
    return l < 1e-8 ? ZERO : mul(v, (2 * M.atan2(l, M.abs(w)) * (w < 0 ? -1 : 1)) / l);
}
const SHIELD = 7;
const RIGHT_FIST = 8,
    LEFT_FIST = 9;
const isFist = (w) => w === RIGHT_FIST || w === LEFT_FIST;
function fistStrike(h, w) {
    if (!h.attack || h.attack.timeMs < h.strikeStart || h.attack.timeMs > h.strikeEnd) {
        return false;
    }
    const beat = M.floor(((h.attack.timeMs - h.strikeStart) * h.strikeHits) / (h.strikeEnd - h.strikeStart + 1));
    return strikingRight(h, beat) === (w === RIGHT_FIST);
}
function shieldAttack(h) {
    return h.weapon === 0 && h.attack?.heavy && [0, 1, 3].includes(h.reach);
}
function shieldTarget(h, t) {
    const aim = h.attack?.angle ?? h.angle;
    const x = M.cos(aim),
        z = M.sin(aim);
    const {
        local: {
            support: [a, b, c],
        },
    } = weaponTarget(h, t);
    return { face: [x, 0, z], shaft: [0, 1, 0], grip: [-a * z - c * x, b, a * x - c * z] };
}
function handTarget(h, t) {
    if (!h.attack && [3, 4, 6].includes(h.air)) {
        const time = M.max(0, h.moveTimeMs + t);
        return weaponTarget(
            {
                ...h,
                chain: 1,
                strikeStart: 85,
                strikeEnd: 230,
                strikeHits: 1,
                attack: { angle: h.angle, timeMs: time, durationMs: 300, heavy: false },
            },
            M.min(300, time),
        );
    }
    return weaponTarget(h, M.max(0, t));
}
function dimensions(w, short) {
    if (isFist(w)) {
        return [[R.ColliderDesc.ball(0.112), 1]];
    }
    if (w === SHIELD) {
        return [[R.ColliderDesc.cuboid(0.095, 0.45, 0.305).setTranslation(0.13, 0, 0), 1]];
    }

    const len = lengths[w] - (short ? 0.52 : 0);
    if (w === 3 || w === 4) {
        const axe = w === 3;
        return [
            [R.ColliderDesc.capsule((len - 0.09) / 2, 0.046).setTranslation(0, len / 2, 0), 0.17],
            [
                R.ColliderDesc.cuboid(axe ? 0.52 : 0.615, axe ? 0.41 : 0.295, axe ? 0.095 : 0.28).setTranslation(
                    axe ? 0.295 : 0,
                    len,
                    0,
                ),
                0.83,
            ],
        ];
    }
    const width = [0.075, 0.132, 0.055, 0, 0, 0.16 * WARDEN_SCALE, 0.11][w];
    return [[R.ColliderDesc.capsule(len / 2 - width, width).setTranslation(0, len / 2, 0), 1]];
}
// Enemy cleaves use the committed telegraph to drive the same arm.
function cleaveTarget(row, remainingMs) {
    const h = row.actor,
        large = row.kind === 'boss' || row.kind === 'shadow';
    const f = M.max(0, 1 - (h.timerMs + remainingMs) / h.durationMs);
    // Shadows act on the release tick. Include that first sweep so the arc
    // reaches the starting direction again before the shadow recovers.
    const spin = h.variantId === 2 && h.state === 'active';
    const a = h.angle + (spin ? (f + (h.shadow ? STEP_MS / h.durationMs : 0)) * M.PI * 2 : 0);
    const sweep = h.state === 'windup' ? M.min(1, f * 1.7) : 1 - 2 * M.min(1, f * 1.5);
    const theta = a + (h.variantId === 2 ? 0 : (large ? -1 : 1) * (h.second ? -1 : 1) * sweep * 1.14);
    // The giant bends to sweep at the challenger's height. Raising the
    // blade with the torso would leave a standing hero completely below it.
    const forward = large ? 1.55 : 0.44;
    const right = large ? 0.85 : -0.18;
    const tilt = large ? -0.265 : -0.12;
    const c = M.cos(theta),
        s = M.sin(theta);
    return {
        grip: [
            forward * M.cos(a) - right * M.sin(a),
            large ? 2.2 - WARDEN_HALF_HEIGHT : 0.11,
            forward * M.sin(a) + right * M.cos(a),
        ],
        shaft: [c * M.cos(tilt), M.sin(tilt), s * M.cos(tilt)],
        face: large ? [-s, 0, c] : [s, 0, -c],
    };
}
function profile(row) {
    return row.kind === 'boss' || row.kind === 'shadow'
        ? 5
        : row.kind === 'challenger'
          ? 6
          : row.actor.weapon === UNARMED
            ? RIGHT_FIST
            : row.actor.weapon;
}
// Pitch the physical grip and blade as a rigid frame in the attack plane.
// The slope is sampled without a target, so missing and striking a wall are still possible.
function incline(row) {
    const h = row.actor;
    if (row.terrainSeed === undefined || h.air || h.z > 0 || (!h.attack && row.kind !== 'challenger' && !h.parryMs)) {
        return null;
    }
    const aim = h.attack?.angle ?? h.angle;
    const x = M.cos(aim),
        z = M.sin(aim);
    const run = 1.5;
    const rise = groundHeight(h.x + x * run * 40, h.y + z * run * 40, row.terrainSeed) - row.ground;
    const grade = M.min(0.85, M.max(-0.85, rise / run));
    if (M.abs(grade) < 0.12) {
        return null;
    }
    const half = M.atan(grade) * 0.5;
    const s = M.sin(half);
    return { x: -z * s, y: 0, z: x * s, w: M.cos(half), grade };
}
function targetOf(row, w, t, remainingMs = 0, lead = 0) {
    const h = row.actor;
    if (isFist(w)) {
        const target = weaponTarget(h, M.max(0, t + lead));
        if (w === LEFT_FIST) {
            target.grip = target.support;
        }
        return target;
    }
    if (w === SHIELD) {
        return shieldTarget(h, M.max(0, t));
    }
    return w < 5 ? handTarget(h, t + lead) : cleaveTarget(row, remainingMs);
}
function create(world, row, short, w = profile(row)) {
    const { body: torso } = row;
    const m = masses[w];
    const target = targetOf(row, w, 0);
    const p = add(torso.translation(), vec(target.grip));
    const body = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
            .setTranslation(p.x, p.y, p.z)
            .setRotation(basis(vec(target.face), vec(target.shaft)))
            .setCanSleep(false)
            .setCcdEnabled(true)
            .setSoftCcdPrediction(0.45)
            .setGravityScale(1),
    );
    for (const [shape, f] of dimensions(w, short)) {
        world.createCollider(
            shape
                .setMass(m * f)
                .setFriction(0.22)
                .setRestitution(0.06)
                .setCollisionGroups((WEAPON << 16) | 4),
            body,
        );
    }
    body.addForce({ x: 0, y: 30 * body.mass(), z: 0 }, true); // Muscle support offsets gravity at rest.
    const hands = gripSpacing[w] ? [0, gripSpacing[w]] : [0];
    const joints = hands.map((span) => {
        const anchor = add(vec(target.grip), vec(target.shaft), span);
        const spring = R.JointData.spring(0, 18500 / hands.length, 285 / hands.length, anchor, mul(Y, span));
        return world.createImpulseJoint(spring, torso, body, true);
    });
    // The shoulder cannot be pulled indefinitely away from its hand.
    const shoulder = world.createImpulseJoint(
        R.JointData.rope(w === 5 ? 1.5 * WARDEN_SCALE : 0.73, { x: 0, y: 0.36, z: 0 }, ZERO),
        torso,
        body,
        true,
    );
    return { w, body, joints, short, shoulder };
}
export function createWeapons(world, saved = []) {
    const rigs = new Map(
        saved.map(({ key, w, short, handle, joints, shoulder }) => [
            key,
            {
                w,
                short,
                body: world.getRigidBody(handle),
                shoulder: world.getImpulseJoint(shoulder),
                joints: joints.map((n) => world.getImpulseJoint(n)),
            },
        ]),
    );
    function prepare(rows) {
        const live = new Map();
        for (const r of rows) {
            const h = r.actor;
            h.rigWeight = 0;
            // A travel leap cannot strike. Stow the physical rig until landing
            // so the weapon mass cannot pull the hero off the launch arc.
            if (h.leapPower) {
                continue;
            }
            if (
                r.kind === 'hero' ||
                ((r.kind === 'boss' || r.kind === 'challenger' || r.kind === 'shadow') &&
                    h.pattern === 'cleave' &&
                    (h.state === 'windup' || h.state === 'active') &&
                    !h.reaction)
            ) {
                live.set(r.key, r);
                if (r.kind === 'hero' && (h.weapon === 0 || h.weapon === UNARMED)) {
                    live.set('shield/' + r.key, r);
                }
            }
        }
        for (const [key, rig] of rigs) {
            if (!live.has(key)) {
                if (rig.body.isValid()) {
                    world.removeRigidBody(rig.body);
                }
                rigs.delete(key);
            }
        }
        for (const [key, row] of live) {
            const h = row.actor;
            const shield = key !== row.key;
            const index = shield ? (h.weapon === UNARMED ? LEFT_FIST : SHIELD) : profile(row);
            const short = h.weapon === 2 && !!(h.attack ? h.activeGrip : h.shortGrip);
            let rig = rigs.get(key);
            if (!rig || rig.w !== index || rig.short !== short) {
                if (rig) {
                    world.removeRigidBody(rig.body);
                }
                rig = create(world, row, short, index);
                rigs.set(key, rig);
            }
            if (shield) {
                row.shield = rig;
            } else {
                row.weapon = rig;
            }
            const enemy = row.kind !== 'hero';
            const active = isFist(index)
                ? fistStrike(h, index)
                : enemy
                  ? h.state === 'active'
                  : shield
                    ? shieldAttack(h)
                    : !!(h.attack || [3, 4, 6].includes(h.air));
            const mask = 4 | (active ? (enemy ? 1 : 2) : 0);
            for (let i = 0; i < rig.body.numColliders(); i++) {
                rig.body.collider(i).setCollisionGroups(((enemy ? HOSTILE : WEAPON) << 16) | mask);
            }
        }
    }
    function drive(row, remainingMs, dt, rig = row.weapon) {
        const h = row.actor,
            { body, joints, w } = rig;
        const t = (h.attack?.timeMs ?? 0) - remainingMs;
        const target = targetOf(row, w, t, remainingMs, dt * 1000 * 0.55);
        const grip = vec(target.grip);
        let shaft = vec(target.shaft),
            edge = vec(target.face);
        if (w < 5 && h.attack) {
            const hits = M.max(1, h.strikeHits),
                span = (h.strikeEnd - h.strikeStart + 1) / hits;
            const beat = M.max(0, M.min(hits - 1, M.round((t - h.strikeStart) / span)));
            const focus = M.max(
                0,
                1 - M.abs(t + dt * 1000 * 0.65 - (h.strikeStart + beat * span)) / M.min(82, span * 0.75),
            );
            // Correct the goal's reach toward the aim ray while the learned pose
            // supplies wrist roll, acceleration, wind-up and follow-through.
            const forward = { x: M.cos(h.attack.angle), y: 0, z: M.sin(h.attack.angle) };
            const desiredGrip = add({ x: 0, y: 0.23, z: 0 }, forward, 0.45);
            const strength = 0.93 * focus;
            Object.assign(grip, add(mul(grip, 1 - strength), desiredGrip, strength));
            const wanted = add(mul(shaft, 1 - strength), forward, strength);
            shaft = mul(wanted, 1 / M.max(0.000001, length(wanted)));
            const side = cross(edge, shaft);
            if (length(side) > 0.00001) {
                edge = mul(cross(shaft, side), 1 / length(side));
            }
        }
        const pitch = (row.pitch ??= incline(row));
        if (isFist(w) && row.terrainSeed !== undefined) {
            h.guardDrop = pitch && h.attack ? M.min(0.38, M.max(0, -pitch.grade - 0.12) * 0.94) : 0;
            rig.shoulder.setAnchor1({ x: 0, y: 0.36 - h.guardDrop, z: 0 });
        }
        if (pitch) {
            Object.assign(grip, rotate(pitch, grip));
            // On a descent the front foot is lower than the hips. Lower the guard together
            // with both fists while keeping horizontal reach and the collision radius intact.
            if (isFist(w)) {
                grip.y -= h.guardDrop;
            }
            shaft = rotate(pitch, shaft);
            edge = rotate(pitch, edge);
        }
        for (let i = 0; i < joints.length; i++) {
            joints[i].setAnchor1(add(grip, shaft, i ? gripSpacing[w] : 0));
        }
        const rotation = body.rotation();
        const goal = basis(edge, shaft);
        const desiredCenter = add(add(row.body.translation(), grip), rotate(goal, body.localCom()));
        const speed = add(row.body.linvel(), add(desiredCenter, body.worldCom(), -1), 0.76 / dt);

        const swinging = h.attack || row.kind !== 'hero';
        const force = bound(
            mul(add(speed, body.linvel(), -1), body.mass()),
            (w === 5 ? 16000 * WARDEN_SCALE : swinging ? 16000 : 1800) * dt,
        );
        body.applyImpulse(force, true);
        // Internal arm forces cannot propel a character floating in the air.
        if (h.air || h.reaction) {
            row.body.applyImpulse(mul(force, -1), true);
        }
        const error = rotationError(rotation, goal);
        const desired = bound(mul(error, 0.82 / dt), 68);
        const correction = add(desired, body.angvel(), -1);
        // Angular impulse in the body's principal frame. Capping torque leaves
        // heavy, off-axis heads behind the hands when they hit a solid.
        const q = body.principalInertiaLocalFrame();
        const inverse = (r) => ({ x: -r.x, y: -r.y, z: -r.z, w: r.w });
        const delta = rotate(inverse(q), rotate(inverse(rotation), correction));
        const inertia = body.principalInertia();
        const impulse = rotate(
            rotation,
            rotate(q, { x: delta.x * inertia.x, y: delta.y * inertia.y, z: delta.z * inertia.z }),
        );
        body.applyTorqueImpulse(
            bound(impulse, (w === 5 ? 6500 * WARDEN_SCALE ** 2 : swinging ? 6500 : 580) * dt),
            true,
        );
    }
    function write(row) {
        const {
            actor: h,
            weapon: { body },
        } = row;
        if (row.shield) {
            const support = add(row.shield.body.translation(), row.body.translation(), -1);
            h.rigGuardX = support.x;
            h.rigGuardY = support.y;
            h.rigGuardZ = support.z;
        }
        const rotation = body.rotation();
        const grip = add(body.translation(), row.body.translation(), -1);
        const shaft = rotate(rotation, Y),
            face = rotate(rotation, X);
        h.rigGripX = grip.x;
        h.rigGripY = grip.y;
        h.rigGripZ = grip.z;
        h.rigFaceX = face.x;
        h.rigFaceY = face.y;
        h.rigFaceZ = face.z;
        h.rigShaftX = shaft.x;
        h.rigShaftY = shaft.y;
        h.rigShaftZ = shaft.z;
        h.rigWeight = h.dodgeMs || h.reaction || h.landingMs || h.air === 1 || h.air === 5 ? 0 : 1;
    }
    return {
        prepare,
        drive,
        write,
        detach(key) {
            const shield = rigs.get('shield/' + key);
            if (shield?.body.isValid()) {
                world.removeRigidBody(shield.body);
                rigs.delete('shield/' + key);
            }
            const rig = rigs.get(key);
            if (rig?.body.isValid()) {
                world.removeRigidBody(rig.body);
            }
            rigs.delete(key);
        },
        save: () =>
            Array.from(rigs, ([key, r]) => ({
                key,
                w: r.w,
                short: r.short,
                handle: r.body.handle,
                shoulder: r.shoulder.handle,
                joints: r.joints.map((j) => j.handle),
            })),
    };
}
