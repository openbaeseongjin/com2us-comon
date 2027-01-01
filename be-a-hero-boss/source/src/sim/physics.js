import { WARDEN_HALF_HEIGHT, WARDEN_MASS } from './arena.js';
import { createWeapons, WEAPON, HOSTILE } from './weapon-rig.js';
import { beginContact, measureContact, finishContact } from './contacts.js';
import R from './attack-shapes.js';
import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { ARENA, REACTION } from './core.js';
import { STEP_MS, TICK_RATE } from './frame.js';
import {
    fieldLayout,
    FIELD_WIDTH,
    FIELD_HEIGHT,
    GRID_STEP,
    groundHeight,
    nearbyObstacles,
    LIMITS,
} from './world-map.js';

export const SUBSTEPS = 3;
export const PHYSICS_HZ = TICK_RATE * SUBSTEPS;
const SCALE = 40;
const GRAVITY = 30;
// Desired time to clear the combined footprint and the upper bound on
// steering assistance. Units are seconds and metres per second.
const EXIT_SECONDS = 0.115,
    MAX_EXIT_SECONDS = 0.18;
const MIN_EXIT_SPEED = 4.5,
    MAX_EXIT_SPEED = 10;
const HERO = 1,
    ENEMY = 2,
    TERRAIN = 4,
    AIRBORNE = 32;
const groups = (kind) =>
    (kind << 16) |
    (kind === HERO ? ENEMY | TERRAIN | HOSTILE : HERO | ENEMY | TERRAIN | WEAPON | (kind === TERRAIN ? HOSTILE : 0));
function actorGroups(kind) {
    // Shadows meet heroes and terrain but pass through the boss and each other.
    if (kind === 'shadow') {
        return groups(ENEMY) & ~ENEMY;
    }
    return groups(kind === 'hero' ? HERO : ENEMY);
}
const shapes = {
    hero: { half: 0.85, mass: 75 },
    wolf: { half: 0.625, mass: 60 },
    challenger: { half: 0.95, mass: 92 },
    shadow: { half: WARDEN_HALF_HEIGHT, mass: WARDEN_MASS },
    ember: { half: 1, mass: 260 },
    boss: { half: WARDEN_HALF_HEIGHT, mass: WARDEN_MASS },
};

const pose = (a, half) => ({ x: a.x / SCALE, y: half + a.z, z: a.y / SCALE });
const skin = 0.005;
// A fighter can block a landing, but cannot become a platform. At a real
// upward contact choose the nearest free edge of the supporting footprint.
// The collision solver still owns the entire path, including walls and CCD.
function stepOff(world, row, lower) {
    const { body, actor } = row;
    const at = body.translation(),
        base = lower.body.translation();
    if (at.y <= base.y || at.y - row.half - row.ground < skin) {
        return;
    }
    const v = body.linvel();
    const other = lower.actor;
    let dx = at.x - base.x,
        dz = at.z - base.z;
    // Closest point on the horizontal spine of a wolf capsule.
    if (other.halfLength) {
        const x = M.cos(other.angle),
            z = M.sin(other.angle);
        const half = other.halfLength / SCALE;
        const along = M.max(-half, M.min(half, dx * x + dz * z));
        dx -= x * along;
        dz -= z * along;
    }
    const d = M.hypot(dx, dz);
    const radius = actor.radius / SCALE;
    const separation = radius + other.radius / SCALE + 2 * skin;
    // At the centre the lateral normal is undefined. Keep crossing in the
    // direction of travel, or step back along facing for a vertical drop.
    const travel = row.approach;
    const speed = M.hypot(travel.x, travel.z);
    const angle = d > radius * 0.5 ? M.atan2(dz, dx) : speed > 0.5 ? M.atan2(travel.z, travel.x) : actor.angle + M.PI;
    const footprint = new R.Ball(radius);
    for (const turn of [0, M.PI / 2, -M.PI / 2, M.PI]) {
        const x = M.cos(angle + turn),
            z = M.sin(angle + turn);
        const along = x * dx + z * dz;
        const distance = M.max(0, M.sqrt(M.max(0, separation * separation - d * d + along * along)) - along);
        if (
            turn !== M.PI &&
            world.castShape(
                at,
                body.rotation(),
                { x, y: 0, z },
                footprint,
                0,
                distance,
                false,
                R.QueryFilterFlags.ONLY_FIXED,
            )
        ) {
            continue;
        }
        // Redirect toward clear ground with a short ballistic arc. Retain
        // tangential momentum, and never brake a clear outward leap.
        const exitSpeed = M.min(MAX_EXIT_SPEED, M.max(MIN_EXIT_SPEED, distance / EXIT_SECONDS));
        const push = M.max(0, exitSpeed - v.x * x - v.z * z);
        const time = M.min(MAX_EXIT_SECONDS, distance / M.max(exitSpeed, v.x * x + v.z * z) + 2 * world.timestep);
        const lift = M.max(0, (body.gravityScale() * GRAVITY * time) / 2 - v.y);
        const mass = body.mass();
        body.applyImpulse({ x: mass * push * x, y: mass * lift, z: mass * push * z }, true);
        // The next controller update must not cancel separation or keep
        // applying the kick across the entire arena. Save it with the actor.
        actor.stepOff = { x, z, speed: exitSpeed, remaining: time };
        if (actor.air) {
            const against = M.min(0, actor.vx * x + actor.vy * z);
            actor.vx -= against * x;
            actor.vy -= against * z;
        }
        return;
    }
}

function continueStep(row, dt) {
    const step = row.actor.stepOff;
    if (!step) {
        return;
    }
    const v = row.body.linvel();
    const change = M.max(0, step.speed - v.x * step.x - v.z * step.z);
    if (change > 0) {
        row.body.applyImpulse(
            { x: step.x * change * row.body.mass(), y: 0, z: step.z * change * row.body.mass() },
            true,
        );
    }
    step.remaining -= dt;
    if (step.remaining <= 0) {
        row.actor.stepOff = null;
    }
}

function boundaries(world, field, seed) {
    const box = (x, y, w, h, angle = 0) =>
        world.createCollider(
            R.ColliderDesc.cuboid(w / (2 * SCALE), field ? 600 : 12, h / (2 * SCALE))
                .setTranslation(x / SCALE, field ? 300 : 2, y / SCALE)
                .setRotation({ x: 0, y: M.sin(-angle / 2), z: 0, w: M.cos(-angle / 2) })
                .setFriction(0)
                .setCollisionGroups(groups(TERRAIN)),
        );
    if (field) {
        box(LIMITS.minX - 20, ARENA.y, 40, FIELD_HEIGHT + 80);
        box(LIMITS.maxX + 20, ARENA.y, 40, FIELD_HEIGHT + 80);
        box(ARENA.x, LIMITS.minY - 20, FIELD_WIDTH + 80, 40);
        box(ARENA.x, LIMITS.maxY + 20, FIELD_WIDTH + 80, 40);
        for (const b of fieldLayout(seed).staticBoxes) {
            box(b.x, b.y, b.w, b.h, b.angle);
        }
        return;
    }
    world.createCollider(
        R.ColliderDesc.cuboid(100, 0.5, 100)
            .setTranslation(0, -0.5, 0)
            .setFriction(0)
            .setCollisionGroups((TERRAIN << 16) | AIRBORNE | WEAPON | HOSTILE),
    );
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

// A checkpoint only needs the small neighbourhoods currently interacting with players.
// Quantised centres keep a weapon's full reach covered as the hunter crosses a patch edge.
function streamTerrain(world, seed, saved) {
    const handles = new Map(saved);
    const cols = 8;
    function floor(x, y) {
        const heights = new Float32Array((cols + 1) ** 2);
        for (let i = 0; i <= cols; i++) {
            for (let j = 0; j <= cols; j++) {
                heights[i * (cols + 1) + j] = groundHeight(
                    x + (i - cols / 2) * GRID_STEP,
                    y + (j - cols / 2) * GRID_STEP,
                    seed,
                );
            }
        }
        const extent = (cols * GRID_STEP) / SCALE;
        return R.ColliderDesc.heightfield(cols, cols, heights, { x: extent, y: 1, z: extent })
            .setTranslation(x / SCALE, 0, y / SCALE)
            .setFriction(0)
            .setCollisionGroups((TERRAIN << 16) | WEAPON | HOSTILE);
    }
    function sync(entries) {
        const keep = new Set();
        for (const { kind, actor } of entries) {
            if (kind !== 'hero') {
                continue;
            }
            const cell = cols * GRID_STEP;
            // An adjacent player must not create a second contact on the same terrain.
            // Give the active tiles a guard band of 6m around each moving body.
            for (
                let i = M.floor((actor.x - ARENA.x - 240) / cell);
                i <= M.floor((actor.x - ARENA.x + 240) / cell);
                i++
            ) {
                for (
                    let j = M.floor((actor.y - ARENA.y - 240) / cell);
                    j <= M.floor((actor.y - ARENA.y + 240) / cell);
                    j++
                ) {
                    const x = (i + 0.5) * cell + ARENA.x,
                        y = (j + 0.5) * cell + ARENA.y;
                    const key = 'surface/' + x + '/' + y;
                    keep.add(key);
                    if (!handles.has(key)) {
                        handles.set(key, world.createCollider(floor(x, y)).handle);
                    }
                }
            }
            for (const o of nearbyObstacles(actor.x, actor.y, 480, seed)) {
                keep.add(o.id);
                if (!handles.has(o.id)) {
                    const h = groundHeight(o.x, o.y, seed);
                    const pole = R.ColliderDesc.cylinder(16 + o.radius / SCALE, o.radius / SCALE)
                        .setTranslation(o.x / SCALE, h, o.y / SCALE)
                        .setFriction(0)
                        .setCollisionGroups(groups(TERRAIN));
                    handles.set(o.id, world.createCollider(pole).handle);
                }
            }
        }
        for (const [key, handle] of handles) {
            if (!keep.has(key)) {
                world.removeCollider(world.getCollider(handle), false);
                handles.delete(key);
            }
        }
    }
    return { sync, save: () => Array.from(handles) };
}
// Controllers supply planar speeds in pixels/s and lift in m/s.
// Rapier integrates each dynamic body and resolves all contacts together.
export function createCombatSpace(field, checkpoint, seed) {
    const world = checkpoint ? R.World.restoreSnapshot(checkpoint.bytes) : new R.World({ x: 0, y: -GRAVITY, z: 0 });
    if (!checkpoint) {
        boundaries(world, field, seed);
    }
    const terrain = field ? streamTerrain(world, seed, checkpoint?.terrain) : null;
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
                .setCollisionGroups(actorGroups(kind)),
            body,
        );
        bodies.set(key, body);
        return body;
    }
    const weapons = createWeapons(world, checkpoint?.weapons);
    let rows = [];
    const drives = new Map();
    function begin(entries) {
        terrain?.sync(entries);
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
                ground = field ? groundHeight(actor.x, actor.y, seed) : 0,
                start = pose(actor, half + ground);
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
            return {
                key,
                body,
                collider,
                actor,
                kind,
                half,
                ground,
                motor,
                terrainSeed: field ? (seed ?? 1) : undefined,
            };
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
        row.airborne = airborne;
        body.setEnabledTranslations(true, airborne, true, true);
        body.setGravityScale(
            ballistic ? (pushed ? 1 : (a.gravity ?? GRAVITY) / GRAVITY) : a.z > 0 && !motor.z ? 1 : 0,
            true,
        );
        const v = pushed
            ? { x: a.pushX, y: a.pushZ, z: a.pushY }
            : {
                  x: motor.x / SCALE,
                  y: ballistic ? a.vz : motor.z,
                  z: motor.y / SCALE,
              };
        // A hit cancels the action. Preserve the solver's
        // vertical velocity until another launch or actual ground contact.
        if (!ballistic && a.z > 0 && !motor.z) {
            v.y = body.linvel().y;
        }
        // Coast after contact only until the action releases movement.
        // A recovering shadow can steer again before the next attack.
        const coasting = kind !== 'hero' && !pushed && a.state === 'recovery' && !a.reaction && !motor.x && !motor.y;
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
        row.approach = v;
        row.pushed = pushed;
        row.rushing = kind !== 'hero' && !pushed && a.pattern === 'rush' && a.state === 'active';
        // Grounded characters already have their vertical axis locked. A fixed
        // floor contact would have zero effective inverse mass on that axis.
        // Retire that constraint on landing, keeping walls and weapons active.
        let mask = actorGroups(kind);
        if (row.rushing && a.variantId === 4) {
            mask &= ~HERO;
        }
        if (airborne) {
            mask |= AIRBORNE << 16;
        }
        if (row.collider.collisionGroups() !== mask) {
            row.collider.setCollisionGroups(mask);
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
                if (!target && (field ? other.shape.type === R.ShapeType.HeightField : other.translation().y < 0)) {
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
                continueStep(row, world.timestep);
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
            for (const row of rows) {
                if (field) {
                    // Snap the feet, never the airborne trajectory, to the local floor.
                    // Do not feed slope height back into the relative jump/knockback state.
                    const point = row.body.translation();
                    if (row.kind === 'hero') {
                        const worldX = point.x * SCALE - ARENA.x,
                            worldZ = point.z * SCALE - ARENA.y;
                        const terrain = fieldLayout(seed).terrain;
                        // The original coastline is impassable. Streams remain fordable.
                        if (terrain.sample(worldX / SCALE, worldZ / SCALE) < -0.15) {
                            point.x = row.actor.x / SCALE;
                            point.z = row.actor.y / SCALE;
                            row.body.setTranslation(point, true);
                        }
                    }
                    row.ground = groundHeight(point.x * SCALE, point.z * SCALE, seed);
                    const feet = row.ground + row.half;
                    // The first contact may be in the middle of a tick. Stop there:
                    // carrying launch velocity into the next substep can skip down a slope.
                    if (row.actor.leapPower && (row.landed || (point.y <= feet + 0.012 && row.body.linvel().y <= 0))) {
                        row.landed = true;
                        row.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
                        row.body.setTranslation({ ...point, y: feet }, true);
                        continue;
                    }
                    if (!row.airborne || point.y < feet) {
                        if (M.abs(point.y - feet) > 0.00001) {
                            row.body.setTranslation({ ...point, y: feet }, true);
                        }
                        if (row.airborne) {
                            const v = row.body.linvel();
                            if (v.y < 0) {
                                row.body.setLinvel({ ...v, y: 0 }, true);
                            }
                        }
                    }
                }
                if (row.support) {
                    stepOff(world, row, row.support.lower);
                    row.support = null;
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
            a.z = M.max(0, position.y - half - row.ground);
            if (a.z <= 0.012 && velocity.y <= 0.005) {
                a.z = 0;
                if (a.stepOff) {
                    a.stepOff = null;
                }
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
            ...(terrain ? { terrain: terrain.save() } : {}),
            bytes: world.takeSnapshot(),
            weapons: weapons.save(),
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
