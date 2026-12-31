import { createBattle, equip, stepBattle } from '../src/sim/core.js';
import { createPhysics } from '../src/sim/physics.js';
import { STEP_MS } from '../src/sim/frame.js';
import { bossInput } from '../src/sim/boss-ai.js';
import { createGear, gearStats, ITEMS } from '../src/sim/gear.js';

// Test-only inputs; not a production AI policy or training demonstration.
function run(weapon, seed, mode, loadout) {
    const battle = createBattle(),
        physics = createPhysics();
    equip(battle.hero, weapon);
    const gear = createGear();
    if (weapon !== 5) {
        gear.levels[ITEMS[weapon].id] = loadout === 'max' ? 5 : loadout === 'upgrade' ? 1 : 0;
    }
    if (loadout === 'max') {
        for (const id of ['helm', 'mail', 'boots', 'seal', 'wolfStone']) {
            const item = ITEMS.find((x) => x.id === id);
            gear.levels[id] = item.values.length - 1;
            gear.worn[item.slot] = id;
        }
    }
    const stats = gearStats({ gear, weapon, blessing: 0 });
    Object.assign(battle.hero, stats, { hp: stats.maxHp, critSeed: seed });
    const count = {
        warnings: 0,
        releases: 0,
        hits: 0,
        hurt: 0,
        breaks: 0,
        interrupted: 0,
        guard: 0,
        evade: 0,
        air: 0,
        burstDamage: 0,
        rollHits: 0,
    };
    const patterns = {};
    try {
        for (let tick = 0; tick < 6000 && battle.status === 'fighting'; tick++) {
            const { hero: h, boss: b } = battle;
            let input;
            if (mode === 'reactive' || mode === 'chain') {
                input = bossInput(battle, mode === 'reactive', Math.hypot);
            } else {
                const dx = b.x - h.x,
                    dy = b.y - h.y,
                    d = Math.hypot(dx, dy) || 1,
                    range = b.radius + [36, 45, 87, 37, 31, 14][weapon];
                const attack = h.attack,
                    available =
                        !attack ||
                        attack.timeMs >=
                            (attack.heavy
                                ? attack.weapon.endMs
                                : attack.hit
                                  ? attack.weapon.linkMs
                                  : attack.weapon.missMs);
                input = {
                    aimBoss: true,
                    moveX: d > range ? dx / d : 0,
                    moveY: d > range ? dy / d : 0,
                    attackPressed: available && mode === 'light' && d < range + 32,
                    heavyPressed: available && mode === 'heavy' && d < range + 32,
                };
            }
            const was = b.state;
            stepBattle(battle, { ...input, aimX: b.x, aimY: b.y }, STEP_MS, physics);
            for (const e of battle.events) {
                if (e.type === 'warning') {
                    count.warnings++;
                    patterns[e.pattern] = (patterns[e.pattern] ?? 0) + 1;
                }
                if (e.type === 'release') {
                    count.releases++;
                }
                if (e.type === 'hit') {
                    count.hits++;
                    if (e.burst) {
                        count.burstDamage += e.damage;
                    }
                    if (e.roll) {
                        count.rollHits++;
                    }
                    if (e.poiseBreak) {
                        count.breaks++;
                        if (was === 'windup' || was === 'active') {
                            count.interrupted++;
                        }
                    }
                }
                if (e.type === 'hurt') {
                    count.hurt++;
                }
                if (e.type === 'parrySuccess' || e.guarded) {
                    count.guard++;
                }
                if (e.type === 'evade') {
                    count.evade++;
                }
                if (e.type === 'airClear') {
                    count.air++;
                }
            }
        }
        return {
            weapon,
            seed,
            mode,
            loadout,
            status: battle.status,
            seconds: battle.timeMs / 1000,
            hp: battle.hero.hp,
            bossHp: battle.boss.hp,
            damage: battle.damageDealt,
            count,
            patterns,
        };
    } finally {
        physics.free();
    }
}
const loadout = process.argv[2] ?? 'base';
const seeds = process.argv.slice(3).map(Number);
for (const seed of seeds.length ? seeds : [23]) {
    for (const weapon of [5, 0, 1, 2, 3, 4]) {
        for (const mode of ['light', 'reactive']) {
            console.log(JSON.stringify(run(weapon, seed, mode, loadout)));
        }
    }
}
