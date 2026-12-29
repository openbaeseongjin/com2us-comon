import { deterministicMath } from '../../vendor/gamekit/deterministic.js';
import RAPIER from '../../vendor/rapier.js';
import { REACTION, clampToArena } from './core.js';
import { STEP_MS, TICK_RATE } from './frame.js';

await RAPIER.init();

export const SUBSTEPS = 3;
export const PHYSICS_HZ = TICK_RATE * SUBSTEPS;
const SCALE = 40; // 전투 좌표 40px = 1m. 화면의 y는 물리 공간의 z축이다.
const HEIGHT = 0.85;
// 파수꾼은 발판이 아니다. 도약 정점보다 높은 몸통으로 착지 중 머리에 걸리지 않게 한다.
const BOSS_HALF_HEIGHT = 2.5;

// 첫 틱에만 충격량을 가한다. 다음 틱부터는 충돌을 거친 속도를 사용한다.
function applyRecoil(body, actor, dtMs) {
    const velocity = { x: actor.pushX, y: actor.pushZ, z: actor.pushY };
    body.setGravityScale(actor.reaction === REACTION.knock ? 1 : 0, true);
    if (actor.reactionTimeMs <= dtMs && actor.reaction !== REACTION.rise) {
        const mass = body.mass();
        body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        body.applyImpulse({ x: velocity.x * mass, y: velocity.y * mass, z: velocity.z * mass }, true);
    } else {
        body.setLinvel(velocity, true);
    }
}

function readRecoil(body, actor, height, dtSeconds) {
    const position = body.translation();
    const velocity = body.linvel();
    const flying = actor.reaction === REACTION.knock && position.y > height + 0.005;
    const damping = deterministicMath.exp(-(flying ? 1.5 : 12) * dtSeconds);
    actor.x = position.x * SCALE;
    actor.y = position.z * SCALE;
    actor.z = flying ? position.y - height : 0;
    actor.pushX = velocity.x * damping;
    actor.pushY = velocity.z * damping;
    actor.pushZ = flying ? velocity.y : 0;
    clampToArena(actor);
}

function freshWorld() {
    const world = new RAPIER.World({ x: 0, y: -30, z: 0 });
    const player = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().lockRotations().setCanSleep(false));
    const boss = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().lockRotations().setCanSleep(false),
    );
    world.createCollider(RAPIER.ColliderDesc.cuboid(40, 0.5, 40).setTranslation(0, -0.5, 0).setFriction(0));
    world.createCollider(RAPIER.ColliderDesc.capsule(HEIGHT - 0.3, 0.3).setFriction(0), player);
    const obstacle = world.createCollider(RAPIER.ColliderDesc.cylinder(BOSS_HALF_HEIGHT, 0.825).setFriction(0), boss);
    return { world, player, boss, obstacle };
}

// Rapier keeps contact manifolds and warm-start impulses beyond the visible transforms.
// A checkpoint is taken between complete ticks, before begin() redefines start/origin.
function restoreWorld({ bytes, player, boss, obstacle }) {
    const world = RAPIER.World.restoreSnapshot(bytes);
    const handles = {
        world,
        player: world.getRigidBody(player),
        boss: world.getRigidBody(boss),
        obstacle: world.getCollider(obstacle),
    };
    if (!handles.player || !handles.boss || !handles.obstacle) {
        world.free();
        throw new Error('Missing Rapier checkpoint handles');
    }
    return handles;
}

export function createPhysics(checkpoint) {
    const { world, player, boss, obstacle } = checkpoint ? restoreWorld(checkpoint) : freshWorld();
    let start, origin;

    function begin({ hero, boss: enemy }) {
        start = { x: hero.x / SCALE, y: hero.z + HEIGHT, z: hero.y / SCALE };
        origin = { x: enemy.x / SCALE, y: enemy.z + BOSS_HALF_HEIGHT, z: enemy.y / SCALE };
    }

    function advance({ hero, boss: enemy }, dtMs = STEP_MS) {
        if (dtMs <= 0) {
            return;
        }
        const dtSeconds = dtMs / 1000;
        world.timestep = dtSeconds / SUBSTEPS;
        const airborne = Boolean(hero.air);
        const pass =
            hero.dodgeMs > 0 ||
            hero.air === 3 ||
            (hero.attack?.heavy &&
                hero.weapon === 2 &&
                hero.special === 3 &&
                hero.reach === 5 &&
                hero.attack.timeMs < 320);
        // 구르기와 관통 공격만 몸통을 통과한다. 무기 피격은 전투 규칙이 별도로 판정한다.
        obstacle.setSensor(pass || (enemy.pattern === 'rush' && enemy.state === 'active'));
        const knocked = Boolean(enemy.reaction);
        if (boss.isDynamic() !== knocked) {
            boss.setBodyType(
                knocked ? RAPIER.RigidBodyType.Dynamic : RAPIER.RigidBodyType.KinematicPositionBased,
                true,
            );
        }
        player.setTranslation(start, true);
        boss.setTranslation(origin, true);
        if (knocked) {
            applyRecoil(boss, enemy, dtMs);
        }
        if (hero.reaction) {
            applyRecoil(player, hero, dtMs);
        } else {
            player.setGravityScale(airborne ? hero.gravity / 30 : 0, true);
            player.setLinvel(
                {
                    x: (hero.x / SCALE - start.x) / dtSeconds,
                    y: airborne ? hero.vz : (hero.z + HEIGHT - start.y) / dtSeconds,
                    z: (hero.y / SCALE - start.z) / dtSeconds,
                },
                true,
            );
        }
        for (let i = 1; i <= SUBSTEPS; i++) {
            if (!knocked) {
                const t = i / SUBSTEPS;
                boss.setNextKinematicTranslation({
                    x: origin.x + (enemy.x / SCALE - origin.x) * t,
                    y: origin.y + (enemy.z + BOSS_HALF_HEIGHT - origin.y) * t,
                    z: origin.z + (enemy.y / SCALE - origin.z) * t,
                });
            }
            world.step();
        }
        if (knocked) {
            readRecoil(boss, enemy, BOSS_HALF_HEIGHT, dtSeconds);
        }
        if (hero.reaction) {
            readRecoil(player, hero, HEIGHT, dtSeconds);
            return;
        }
        const position = player.translation();
        hero.x = position.x * SCALE;
        hero.y = position.z * SCALE;
        if (airborne) {
            hero.z = Math.max(0, position.y - HEIGHT);
            hero.vz = player.linvel().y;
            if (hero.z < 0.005 && hero.vz <= 0.01) {
                hero.z = 0;
                hero.vz = 0;
            }
        }
        clampToArena(hero);
    }

    return {
        begin,
        advance,
        save: () => ({
            bytes: world.takeSnapshot(),
            player: player.handle,
            boss: boss.handle,
            obstacle: obstacle.handle,
        }),
        free: () => world.free(),
    };
}
