import RAPIER from '../../vendor/rapier.js';
import { clampToArena } from './core.js';
import { STEP_SECONDS } from './frame.js';

await RAPIER.init();

export const SUBSTEPS = 3;
const SCALE = 40; // 전투 좌표 40px = 1m. 화면의 y는 물리 공간의 z축이다.
const HEIGHT = 0.85;
// 파수꾼은 발판이 아니다. 도약 정점보다 높은 몸통으로 착지 중 머리에 걸리지 않게 한다.
const BOSS_HALF_HEIGHT = 2.5;

export function createPhysics() {
    const world = new RAPIER.World({ x: 0, y: -30, z: 0 });
    const player = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().lockRotations().setCanSleep(false));
    const boss = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
    world.createCollider(RAPIER.ColliderDesc.cuboid(40, 0.5, 40).setTranslation(0, -0.5, 0).setFriction(0));
    world.createCollider(RAPIER.ColliderDesc.capsule(HEIGHT - 0.3, 0.3).setFriction(0), player);
    const obstacle = world.createCollider(RAPIER.ColliderDesc.cylinder(BOSS_HALF_HEIGHT, 0.825).setFriction(0), boss);
    let start, origin;

    function begin({ hero, boss: enemy }) {
        start = { x: hero.x / SCALE, y: hero.z + HEIGHT, z: hero.y / SCALE };
        origin = { x: enemy.x / SCALE, y: enemy.z + BOSS_HALF_HEIGHT, z: enemy.y / SCALE };
    }

    function advance({ hero, boss: enemy }, dt = STEP_SECONDS) {
        if (dt <= 0) {
            return;
        }
        world.timestep = dt / SUBSTEPS;
        const airborne = Boolean(hero.air);
        const pass =
            hero.dodge > 0 || hero.air === 3 || (hero.attack?.heavy && hero.reach === 5 && hero.attack.time < 0.32);
        // 구르기와 관통 공격만 몸통을 통과한다. 무기 피격은 전투 규칙이 별도로 판정한다.
        obstacle.setSensor(pass || (enemy.pattern === 'rush' && enemy.state === 'active'));
        player.setTranslation(start, true);
        boss.setTranslation(origin, true);
        player.setGravityScale(airborne ? hero.gravity / 30 : 0, true);
        player.setLinvel(
            {
                x: (hero.x / SCALE - start.x) / dt,
                y: airborne ? hero.vz : (hero.z + HEIGHT - start.y) / dt,
                z: (hero.y / SCALE - start.z) / dt,
            },
            true,
        );
        for (let i = 1; i <= SUBSTEPS; i++) {
            const t = i / SUBSTEPS;
            boss.setNextKinematicTranslation({
                x: origin.x + (enemy.x / SCALE - origin.x) * t,
                y: origin.y + (enemy.z + BOSS_HALF_HEIGHT - origin.y) * t,
                z: origin.z + (enemy.y / SCALE - origin.z) * t,
            });
            world.step();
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

    return { begin, advance, free: () => world.free() };
}
