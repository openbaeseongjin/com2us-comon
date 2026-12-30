import { createWeapons, WEAPON, HOSTILE } from './weapon-rig.js';
import { beginContact, measureContact, finishContact } from './contacts.js';
import R from './attack-shapes.js';
import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { ARENA, REACTION } from './core.js';
import { STEP_MS, TICK_RATE } from './frame.js';
import { WALLS, REGIONS } from './world-map.js';

export const SUBSTEPS = 3;
export const PHYSICS_HZ = TICK_RATE * SUBSTEPS;
const SCALE = 40;
const HERO = 1,
    ENEMY = 2,
    TERRAIN = 4;
const groups = (kind) =>
    (kind << 16) |
    (kind === HERO ? ENEMY | TERRAIN | HOSTILE : HERO | ENEMY | TERRAIN | WEAPON | (kind === TERRAIN ? HOSTILE : 0));
const shapes = {
    hero: { half: 0.85, mass: 75 },
    wolf: { half: 0.625, mass: 60 },
    challenger: { half: 0.95, mass: 92 },
    shadow: { half: 0.95, mass: 92 },
    ember: { half: 1, mass: 260 },
    boss: { half: 1.75, mass: 480 },
};

const pose = (a, half) => ({ x: a.x / SCALE, y: half + a.z, z: a.y / SCALE });
const skin = 0.005;
function boundaries(world, field) {
    const box = (x, y, w, h, angle = 0) =>
        world.createCollider(
            R.ColliderDesc.cuboid(w / (2 * SCALE), 12, h / (2 * SCALE))
                .setTranslation(x / SCALE, 2, y / SCALE)
                .setRotation({ x: 0, y: M.sin(-angle / 2), z: 0, w: M.cos(-angle / 2) })
                .setFriction(0)
                .setCollisionGroups(groups(TERRAIN)),
        );
    world.createCollider(
        R.ColliderDesc.cuboid(100, 0.5, 100)
            .setTranslation(0, -0.5, 0)
            .setFriction(0)
            .setCollisionGroups(groups(TERRAIN)),
    );
    if (field) {
        const width = Math.max(...REGIONS.map((r) => r.x + r.w)),
            height = Math.max(...REGIONS.map((r) => r.y + r.h));
        box(-20, height / 2, 40, height + 80);
        box(width + 20, height / 2, 40, height + 80);
        box(width / 2, -20, width + 80, 40);
        box(width / 2, height + 20, width + 80, 40);
        let seal = null;
        for (const wall of WALLS) {
            const collider = box(wall.x + wall.w / 2, wall.y + wall.h / 2, wall.w, wall.h);
            if (wall.kind === 'seal') {
                seal = collider.handle;
            }
        }
        return seal;
    }
    // Tangential wall segments meet at the edge of the circular arena.
    const count = 48,
        halfAngle = M.PI / count,
        r = ARENA.radius * M.cos(halfAngle) + 20;
    for (let i = 0; i < count; i++) {
        const a = 2 * i * halfAngle;
        box(ARENA.x + r * M.cos(a), ARENA.y + r * M.sin(a), 40, 2 * (ARENA.radius + 40) * M.sin(halfAngle) + 2, a);
    }
    return null;
}

// Controllers supply planar speeds in pixels/s and lift in m/s.
// Rapier integrates each dynamic body and resolves all contacts together.
export function createCombatSpace(field, checkpoint) {
    const world = checkpoint ? R.World.restoreSnapshot(checkpoint.bytes) : new R.World({ x: 0, y: -30, z: 0 });
    const seal = checkpoint ? checkpoint.seal : boundaries(world, field);
    const bodies = new Map();
    world.maxCcdSubsteps = 4;
    world.numSolverIterations = 10;
    for (const [key, handle] of checkpoint?.handles ?? []) {
        const body = world.getRigidBody(handle);
        if (!body || !body.collider(0)) {
            world.free();
            throw new Error('Invalid combat checkpoint');
        }
        bodies.set(key, body);
    }
    function create(key, kind, at, actor) {
        const body = world.createRigidBody(
            R.RigidBodyDesc.dynamic()
                .setTranslation(at.x, at.y, at.z)
                .lockRotations()
                .setCanSleep(false)
                .setCcdEnabled(true)
                .setSoftCcdPrediction(1.5),
        );
        // A wolf's muzzle and hindquarters extend farther than its flanks.
        const shape = actor.halfLength
            ? R.ColliderDesc.capsule(actor.halfLength / SCALE, actor.radius / SCALE)
            : R.ColliderDesc.cylinder(shapes[kind].half, actor.radius / SCALE);
        world.createCollider(
            shape
                .setMass(shapes[kind].mass)
                .setFriction(0)
                .setRestitution(0)
                .setContactSkin(skin)
                // Shadows meet the hero and terrain but pass through the boss and one another.
                .setCollisionGroups(
                    kind === 'shadow' ? groups(ENEMY) & ~ENEMY : groups(kind === 'hero' ? HERO : ENEMY),
                ),
            body,
        );
        bodies.set(key, body);
        return body;
    }
    const weapons = createWeapons(world, checkpoint?.weapons);
    let rows = [];
    const drives = new Map();
    function begin(entries, open = false) {
        if (seal !== null) {
            world.getCollider(seal).setEnabled(!open);
        }
        const live = new Set(entries.map((e) => e.key));
        for (const [key, body] of bodies) {
            if (!live.has(key)) {
                world.removeRigidBody(body);
                bodies.delete(key);
            }
        }
        drives.clear();
        rows = entries.map(({ key, kind, actor }) => {
            const half = shapes[kind].half,
                start = pose(actor, half);
            const body = bodies.get(key) ?? create(key, kind, start, actor);
            // The authoritative start can change on spawn, restore, or a test fixture.
            const at = body.translation();
            if (M.abs(at.x - start.x) + M.abs(at.y - start.y) + M.abs(at.z - start.z) > 0.00001) {
                if (kind === 'hero' && M.hypot(at.x - start.x, at.z - start.z) > 0.001) {
                    weapons.detach(key);
                }
                body.setTranslation(start, true);
            }
            const collider = body.collider(0);
            const motor = { x: 0, y: 0, z: 0 };
            drives.set(actor, motor);
            beginContact(actor, body, key);
            return { key, body, collider, actor, kind, half, motor };
        });
        return drives;
    }
    function drive(row, dtMs) {
        const { body, actor: a, kind, motor } = row;
        if (a.halfLength) {
            const k = M.sqrt(0.5);
            row.collider.setRotationWrtParent({ x: M.sin(a.angle) * k, y: 0, z: -M.cos(a.angle) * k, w: k });
        }
        const pushed = a.reaction === REACTION.hit || a.reaction === REACTION.knock;
        const ballistic = pushed ? a.reaction === REACTION.knock : !!a.air;
        const airborne = ballistic || motor.z !== 0 || a.z > 0;
        body.setEnabledTranslations(true, airborne, true, true);
        body.setGravityScale(ballistic ? (pushed ? 1 : (a.gravity ?? 30) / 30) : a.z > 0 && !motor.z ? 1 : 0, true);
        const v = pushed
            ? { x: a.pushX, y: a.pushZ, z: a.pushY }
            : {
                  x: motor.x / SCALE,
                  y: ballistic ? a.vz : motor.z,
                  z: motor.y / SCALE,
              };
        // During recovery the attacker keeps its post-collision momentum.
        // Ground friction brakes it rather than snapping back to a scripted path.
        const coasting = kind !== 'hero' && !pushed && a.state === 'recovery' && !a.reaction;
        body.setLinearDamping(coasting ? 14 : 0);
        if (pushed && a.reactionTimeMs <= dtMs) {
            const mass = body.mass(),
                initial = body.linvel();
            body.applyImpulse(
                { x: (v.x - initial.x) * mass, y: (v.y - initial.y) * mass, z: (v.z - initial.z) * mass },
                true,
            );
        } else if (!coasting) {
            body.setLinvel(v, true);
        }
        row.pushed = pushed;
        row.rushing = kind !== 'hero' && !pushed && a.pattern === 'rush' && a.state === 'active';
        if (kind === 'boss' || kind === 'shadow') {
            const mask = kind === 'shadow' ? groups(ENEMY) & ~ENEMY : groups(ENEMY);
            row.collider.setCollisionGroups(row.rushing && a.variantId === 4 ? mask & ~HERO : mask);
        }
        row.impact = null;
    }
    function advance(dtMs = STEP_MS) {
        const dt = dtMs / 1000;
        world.timestep = dt / SUBSTEPS;
        const impacts = new Map();
        for (const row of rows) {
            drive(row, dtMs);
        }
        weapons.prepare(rows);
        const owners = new Map(rows.map((row) => [row.collider.handle, row]));
        function contacts(row, collider, weapon) {
            world.contactPairsWith(collider, (other) => {
                const target = owners.get(other.handle);
                // Rapier may expose a restored fixed collider's parent as handle
                // zero. The collision group is serialized identically on every peer.
                if (!target && other.collisionGroups() >>> 16 !== TERRAIN) {
                    return;
                }
                if (!target && other.translation().y < 0) {
                    return;
                }
                world.contactPair(collider, other, (m, flipped) => {
                    if (!weapon && row.rushing && !row.impact && m.numSolverContacts() > 0) {
                        row.impact = target ?? other;
                    }
                    if (weapon || !target || collider.handle < other.handle) {
                        measureContact(row, target, m, flipped, weapon);
                    }
                });
            });
        }
        for (let i = 0; i < SUBSTEPS; i++) {
            for (const row of rows) {
                if (row.weapon) {
                    const remaining = ((SUBSTEPS - 1 - i) * dtMs) / SUBSTEPS;
                    weapons.drive(row, remaining, world.timestep);
                    if (row.shield) {
                        weapons.drive(row, remaining, world.timestep, row.shield);
                    }
                }
            }
            world.step();
            for (const row of rows) {
                contacts(row, row.collider, false);
                if (row.shield) {
                    contacts(row, row.shield.body.collider(0), true);
                }
                if (row.weapon) {
                    for (let j = 0; j < row.weapon.body.numColliders(); j++) {
                        contacts(row, row.weapon.body.collider(j), true);
                    }
                }
            }
        }
        for (const row of rows) {
            finishContact(row, dt);
            if (row.weapon) {
                weapons.write(row);
            }
            const { actor: a, body, half, pushed } = row;
            const position = body.translation(),
                velocity = body.linvel();
            a.x = position.x * SCALE;
            a.y = position.z * SCALE;
            a.z = M.max(0, position.y - half);
            if (a.z <= 0.012 && velocity.y <= 0.005) {
                a.z = 0;
            }
            if (pushed) {
                const flying = a.reaction === REACTION.knock && a.z > 0;
                const damping = M.exp(-(flying ? 1.5 : 12) * dt);
                a.pushX = velocity.x * damping;
                a.pushY = velocity.z * damping;
                a.pushZ = flying ? velocity.y : 0;
            } else if (a.air) {
                a.vz = a.z > 0 ? velocity.y : 0;
            }
            if (row.impact) {
                impacts.set(a, row.impact.actor ?? null);
            }
        }
        rows = [];
        return impacts;
    }
    return {
        begin,
        advance,
        save: () => ({
            bytes: world.takeSnapshot(),
            weapons: weapons.save(),
            seal,
            handles: Array.from(bodies, ([key, b]) => [key, b.handle]),
        }),
        free: () => world.free(),
    };
}

export function createPhysics(checkpoint) {
    const space = createCombatSpace(false, checkpoint);
    return {
        begin({ hero, boss, shadows }) {
            const entries = [
                { key: 'hero', kind: 'hero', actor: hero },
                { key: 'boss', kind: 'boss', actor: boss },
            ];
            for (const s of shadows) {
                if (s.hp > 0 && !s.spawning) {
                    entries.push({ key: 'shadow/' + s.seat, kind: 'shadow', actor: s });
                }
            }
            return space.begin(entries);
        },
        advance({ boss }, dtMs = STEP_MS) {
            const hit = space.advance(dtMs);
            if (hit.has(boss)) {
                boss.timerMs = 0;
            }
            return hit;
        },
        save: space.save,
        free: space.free,
    };
}
