// Solver contact samples live for exactly one game tick. Only the detached
// physical measurements on actors and attacks go into a checkpoint.
import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
const frames = new WeakMap();
export function beginContact(actor, body, key) {
    const f = { body, key, targets: new Map(), mass: body.mass(), x: 0, y: 0, z: 0 };
    frames.set(actor, f);
    actor.rigImpulseX = actor.rigImpulseZ = 0;
    return f;
}
function record(row, x, y, z, point) {
    const f = frames.get(row.actor),
        at = row.body.translation();
    f.x += x;
    f.y += y;
    f.z += z;
    const sample = {
        impulseX: x || 0,
        impulseY: y || 0,
        impulseZ: z || 0,
        contactX: point.x - at.x,
        contactY: point.y - at.y,
        contactZ: point.z - at.z,
    };
    if (!f.peak || M.hypot(x, y, z) > M.hypot(f.peak.impulseX, f.peak.impulseY, f.peak.impulseZ)) {
        f.peak = sample;
    }
    return sample;
}
export function measureContact(row, other, manifold, flipped, weapon) {
    let impulse = 0;
    for (let n = 0; n < manifold.numContacts(); n++) {
        impulse += manifold.contactImpulse(n);
    }
    if (impulse < 0.00001 || !manifold.numSolverContacts()) {
        return;
    }
    const n = manifold.normal(),
        p = manifold.solverContactPoint(0),
        s = flipped ? -impulse : impulse;
    const x = n.x * s,
        y = n.y * s,
        z = n.z * s;
    if (!weapon && !other && M.abs(n.y) > 0.95) {
        return;
    }
    // Only body pairs can create a false floor. Ignore speculative contacts,
    // weapons and glancing side hits. Resolve the strongest support after step.
    if (!weapon && other && M.abs(n.y) > 0.65) {
        const upper = y > 0 ? other : row;
        if (M.abs(y) > (upper.support?.impulse ?? 0)) {
            upper.support = { lower: upper === row ? other : row, impulse: M.abs(y) };
        }
    }
    const reverse = record(row, -x, -y, -z, p);
    if (other) {
        const sample = record(other, x, y, z, p);
        if (!weapon && other.rushing) {
            frames.get(other.actor).targets.set(row.actor, { ...reverse, impulse });
        }
        if (weapon || row.rushing) {
            const f = frames.get(row.actor);
            const prev = f.targets.get(other.actor);
            if (!prev || prev.impulse < impulse) {
                f.targets.set(other.actor, { ...sample, impulse });
            }
        }
    }
}
export function finishContact(row, dt) {
    const a = row.actor,
        f = frames.get(a);
    a.rigImpulseX = f.x;
    a.rigImpulseZ = f.z;
    const h = f.peak?.contactY ?? 0;
    const arm = M.max(0.1, row.half + h);
    // Critically damped balance about the feet. An impact high on the body
    // causes more rotation than the same impulse near the floor.
    for (const k of ['X', 'Z']) {
        const axis = k === 'X' ? 'x' : 'z';
        const lean = 'rigLean' + k,
            rate = 'rigRate' + k;
        const torque = arm * f[axis] - (f.peak?.['contact' + k] ?? 0) * f.y;
        const v = (a[rate] ?? 0) + torque / (f.mass * row.half * row.half * 1.33);
        const t = a[lean] ?? 0,
            decay = M.exp(-10 * dt);
        a[rate] = (v - 10 * dt * (v + 10 * t)) * decay;
        a[lean] = M.max(-0.68, M.min(0.68, (t + dt * (10 * t + v)) * decay));
    }
}
export function contactOf(attacker, target) {
    return frames.get(attacker)?.targets.get(target);
}
export function impactOf(target) {
    return frames.get(target)?.peak ?? {};
}
export function bodyOf(actor) {
    return frames.get(actor)?.body;
}

// Weapon contacts and rams already exchanged momentum in world.step().
// Only pressure attacks (shockwaves, area effects) supply an external impulse.
export function pressure(attacker, target, speed, origin = attacker) {
    const a = frames.get(attacker),
        t = frames.get(target);
    const dx = target.x - origin.x,
        dz = target.y - origin.y;
    const d = M.max(0.0001, M.hypot(dx, dz));
    const impulse = speed / (1 / t.mass + 1 / a.mass);
    const ix = (dx / d) * impulse,
        iz = (dz / d) * impulse;
    const p = t.body.translation();
    const event = record({ actor: target, body: t.body }, ix, 0, iz, {
        x: p.x - ((dx / d) * target.radius) / 40,
        y: p.y,
        z: p.z - ((dz / d) * target.radius) / 40,
    });
    t.body.applyImpulse({ x: ix, y: 0, z: iz }, true);
    return { ...event, impulse };
}
export function stagger(target, hit, knock) {
    const f = frames.get(target),
        v = f.body.linvel();
    const speed = hit.impulse / f.mass;
    // Preserve post-contact velocity, including reflected and glancing hits.
    // Losing footing converts a fraction of the impact into upward motion.
    target.pushX = v.x;
    target.pushY = v.z;
    target.pushZ = knock ? M.min(12, M.max(0, v.y) + speed * 0.82) : 0;
}
