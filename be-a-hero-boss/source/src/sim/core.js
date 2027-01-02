import { ARENA, WARDEN_RADIUS, BOSS_SPAWN_Y, HERO_SPAWN_Y, BOSS_HEALTH, BOSS_POISE, WARDEN_SPEED } from './arena.js';
export { WARDEN_SCALE, WARDEN_HALF_HEIGHT, WARDEN_RADIUS } from './arena.js';
import { BossPatterns, BOSS_ATTACKS, BURST_MS, ROLL_LINK_MS } from './boss-patterns.js';
import { contactOf, pressure, stagger } from './contacts.js';
import { diskHits, sectorHits, sweptHits, waveHits } from './attack-shapes.js';
import { deterministicMath as M, statelessRandom } from '../../vendor/gamekit/deterministic.js';
import { weaponAttack } from './weapons.js';
import { recordContribution } from './shadow-loot.js';
import { UNARMED } from './gear.js';
import { launchLeap, steerLeap } from './leap.js';
import {
    SHADOW_ATTACKS,
    finishShadow,
    shadowStrike,
    updateShadow,
    attackSpec,
    offeredVariant,
    followUp,
} from './shadow-combat.js';

export function canEquip(h) {
    return !(
        h.attack ||
        h.recoveryMs ||
        h.charging ||
        h.leapMs ||
        h.reaction ||
        h.hurtMs ||
        h.air ||
        h.landingMs ||
        h.dodgeMs ||
        h.parryMs ||
        h.parryRecoveryMs ||
        h.shoulderMs
    );
}

export function equip(h, weapon = UNARMED) {
    Object.assign(h, {
        weapon,
        shortGrip: 0,
        activeGrip: 0,
        berserkMs: 0,
        rage: 0,
        chargeMs: 0,
        charging: 0,
        bounceMs: 0,
        impactMs: 0,
        shoulderMs: 0,
        counterMs: 0,
        special: 0,
        strikeStart: 0,
        strikeEnd: 0,
        strikeHits: 1,
        tip: 0,
        chain: 0,
        follow: 0,
        chainTimeMs: 0,
        attack: null,
        contactMs: 0,
        contactForce: 0,
        reach: 0,
        dodgeBufferMs: 0,
        parryBufferMs: 0,
        armor: 0,
        axeLinkMs: 0,
        rollWindowMs: 0,
    });
    return h;
}
// 보스전의 공격, 패링, 회피와 피해 판정을 계산합니다.

const DODGE_MS = 220;
const PARRY_FLASH_MS = 350;
const HERO_HURT_MS = 250;
const BOSS_HURT_MS = 160;
const LANDING_MS = 220;
const REACTION = Object.freeze({ none: 0, hit: 1, knock: 2, rise: 3 });
const REACTION_MS = Object.freeze([0, 300, 850, 1000]);
const HERO_POISE = 20;
// 이름, 총 시간·판정 시작·끝(ms), 범위, 각도, 기력 소모량, 피해량, 전진 거리
const SMASH = [
    ['내려베기', 520, 170, 310, 108, 0.9, 16, 62, 36],
    ['전진 찌르기', 420, 85, 270, 121, 0.55, 16, 66, 92],
    ['회전 베기', 550, 120, 430, 136, M.PI, 22, 88, 42],
    ['올려베기', 395, 105, 300, 117, 1.18, 21, 81, 64],
    ['대검 풀스윙', 940, 405, 720, 166, 2.56, 36, 224, 81],
    ['관통 베기', 475, 45, 305, 90, 1.16, 19, 108, 182],
    ['역회전 베기', 610, 110, 465, 152, M.PI, 21, 116, 58],
].map(([name, durationMs, startMs, endMs, radius, halfAngle, cost, damage, step]) => ({
    name,
    durationMs,
    startMs,
    endMs,
    radius,
    halfAngle,
    cost,
    damage,
    step,
}));
const ATTACKS = Object.freeze({
    light: Object.freeze({
        durationMs: 310,
        startMs: 70,
        endMs: 230,
        radius: 83,
        halfAngle: 0.95,
        cost: 0,
        damage: 20,
        step: 25,
    }),
    heavy: SMASH[0],
});
// 판정은 누른 틱부터 센다. 50ms 틱에서 세 틱(150ms) 동안 받아친다.
const PARRY = Object.freeze({ windowMs: 110, recoveryMs: 420, cooldownMs: 720, cost: 20, staggerMs: 1350 });
const BOSS_PHASES = [1, 2, 3].map(() => ({ windupScale: 1, idleMs: 0, recoveryScale: 1 }));
const clamp = (v, lo, hi) => M.max(lo, M.min(hi, v));
const distance = (a, b) => M.hypot(a.x - b.x, a.y - b.y);
const angleDelta = (a, b) => M.atan2(M.sin(a - b), M.cos(a - b));

function clampToArena(body) {
    const dx = body.x - ARENA.x,
        dy = body.y - ARENA.y;
    const length = M.hypot(dx, dy);
    const limit = ARENA.radius - body.radius;
    if (length > limit) {
        body.x = ARENA.x + (dx / length) * limit;
        body.y = ARENA.y + (dy / length) * limit;
    }
}

function reactionState() {
    return { reaction: REACTION.none, reactionTimeMs: 0, pushX: 0, pushY: 0, pushZ: 0 };
}

function createBattle() {
    return {
        status: 'fighting',
        variant: 1,
        timeMs: 0,
        hitsTaken: 0,
        parries: 0,
        damageDealt: 0,
        nextEvent: 0,
        shadows: [],
        contributions: [],
        hazards: [],
        hero: {
            ...equip({}),
            ...reactionState(),
            poise: HERO_POISE,
            maxPoise: HERO_POISE,
            z: 0,
            vz: 0,
            air: 0,
            landingMs: 0,
            chain: 0,
            reach: 0,
            follow: 0,
            gravity: 30,
            moveTimeMs: 0,
            hitAir: false,
            tiredMs: 0,
            chainTimeMs: 0,
            vx: 0,
            vy: 0,
            x: 560,
            y: HERO_SPAWN_Y,
            radius: 12,
            hp: 100,
            maxHp: 100,
            guard: 0,
            power: 0,
            regen: 0,
            crit: 0,
            critSeed: 0,
            critRoll: 0,
            helm: 0,
            revive: 0,
            block: 0,
            blockRoll: 0,
            speed: 0,
            procMs: 0,
            procItem: '',
            stamina: 100,
            angle: -M.PI / 2,
            attack: null,
            recoveryMs: 0,
            regenDelayMs: 0,
            dodgeMs: 0,
            dodgeCooldownMs: 0,
            dodgeX: 0,
            dodgeY: -1,
            parryMs: 0,
            parryRecoveryMs: 0,
            parryCooldownMs: 0,
            parryBufferMs: 0,
            parryFlashMs: 0,
            invulnerableMs: 0,
            hurtMs: 0,
            walk: 0,
            dodgeBufferMs: 0,
        },
        boss: {
            ...reactionState(),
            poise: BOSS_POISE,
            steady: false,
            variantId: 0,
            second: 0,
            shieldMs: 0,
            shieldCooldownMs: 0,
            maxPoise: BOSS_POISE,
            z: 0,
            x: 560,
            y: BOSS_SPAWN_Y,
            radius: WARDEN_RADIUS,
            hp: BOSS_HEALTH,
            maxHp: BOSS_HEALTH,
            angle: M.PI / 2,
            state: 'idle',
            timerMs: 0,
            durationMs: 0,
            normalCooldownMs: 0,
            specialCooldownMs: 2250,
            specialMask: 0,
            lastNormal: null,
            patternAxis: 0,
            patternDirection: 1,
            patternGap: 0,
            patternHitMask: 0,
            burstMs: 0,
            pattern: 'cleave',
            turn: 0,
            plan: null,
            lastStrike: null,
            penultimateStrike: null,
            trackX: 0,
            trackY: 0,
            seenX: 560,
            seenY: HERO_SPAWN_Y,
            enraged: false,
            phase: 1,
            combo: 0,
            attackHit: false,
            evaded: false,
            parried: false,
            originX: 560,
            originY: BOSS_SPAWN_Y,
            targetX: 560,
            targetY: HERO_SPAWN_Y,
            rushDistance: 0,
            waveRadius: 0,
            hurtMs: 0,
        },
        events: [],
    };
}

function emit(battle, type, x, y, extra = {}, source) {
    const event = { id: battle.nextEvent++, type, x, y, ...extra };
    if (source?.shadow) {
        event.shadowId = source.id;
    }
    battle.events.push(event);
}

function recoil(target, attacker, hit, knock) {
    target.reaction = knock ? REACTION.knock : REACTION.hit;
    target.reactionTimeMs = 0;
    stagger(target, hit, knock);
    target.angle = M.atan2(attacker.y - target.y, attacker.x - target.x);
}

function advanceReaction(body, dtMs) {
    if (!body.reaction) {
        return;
    }
    body.reactionTimeMs += dtMs;
    if (body.reactionTimeMs < REACTION_MS[body.reaction]) {
        return;
    }
    if (body.reaction === REACTION.knock && body.z > 0) {
        return;
    }
    const next = body.reaction === REACTION.knock ? REACTION.rise : REACTION.none;
    if (body.reaction === REACTION.rise && !body.burstMs) {
        body.poise = body.maxPoise;
    }
    Object.assign(body, reactionState(), { reaction: next });
}

// 치명타 추가 피해를 제외한다. 넘어진 동안의 추가타는 다음 붕괴에 이월하지 않는다.
function breakPoise(body, damage) {
    if (body.reaction >= REACTION.knock) {
        return false;
    }
    body.poise = M.max(0, body.poise - damage);
    return body.poise === 0 && body.hp > 0;
}

// This counter lives on the challenger and rolls back with a battle snapshot.
// Its draw stream is independent of the attacker's critical hit sequence.
function protection(hero, lethal) {
    if (hero.block && statelessRandom(hero.critSeed, 0x73500000 + hero.blockRoll++) / 2 ** 32 < hero.block / 100) {
        return 'mail';
    }
    if (lethal && hero.helm > 0) {
        hero.helm--;
        return 'helm';
    }
    if (lethal && hero.revive > 0) {
        hero.revive--;
        return 'stone';
    }
    return null;
}

// 공격을 막아 내면 그 패턴의 남은 연속타와 탄도 사라진다. 맨손 가드는 추가 경직 없이 원래 후딜로 넘어간다.
function cancelPattern(battle, pattern, boss) {
    if (pattern === 'volley') {
        // 탄은 마왕이 다음 행동을 시작한 뒤에도 날아오므로 마왕의 상태는 건드리지 않는다.
        for (const hazard of battle.hazards) {
            if (hazard.type === 'orb' && !hazard.friendly) {
                hazard.lifeMs = 0;
            }
        }
        return;
    }
    boss.steady = false;
    boss.attackHit = true;
    boss.combo = 0;
    boss.state = 'recovery';
    boss.timerMs = boss.durationMs = attackSpec(boss, boss.shadow ? SHADOW_ATTACKS : BOSS_ATTACKS).recoveryMs;
}

function hurtHero(battle, amount, source, boss = battle.boss, origin = boss) {
    const hero = battle.hero;
    if (battle.status !== 'fighting' || hero.invulnerableMs > 0 || hero.reaction) {
        return false;
    }
    const spec = boss.shadow ? SHADOW_ATTACKS[source] : BOSS_ATTACKS[source];
    if (spec?.parryable && guardAttack(battle, origin)) {
        cancelPattern(battle, source, boss);
        emit(
            battle,
            'parrySuccess',
            hero.x,
            hero.y,
            { pattern: source, bossX: boss.x, bossY: boss.y, guarded: true },
            boss,
        );
        return true;
    }
    const damage = M.min(hero.hp, M.max(1, M.round((amount * (100 - hero.guard)) / 100)));
    const item = boss === battle.boss || boss.shadow ? protection(hero, damage === hero.hp) : null;
    if (item) {
        hero.procItem = item;
        hero.procMs = 1200;
        emit(battle, 'gearProc', hero.x, hero.y, { item, source }, boss);
        if (item !== 'stone') {
            // Consume this attack instance, including a lingering hitbox.
            return true;
        }
        // A revive still registers a damaging hit, with its normal hit reaction.
        // Protect against a simultaneous follow-up even if armour suppresses recoil.
        hero.invulnerableMs = 700;
    }
    hero.hp = item === 'stone' ? hero.maxHp : hero.hp - damage;
    if (boss.shadow) {
        boss.hits++;
        boss.damageDealt += damage;
        recordContribution(battle, boss, damage);
    }
    const hit =
        (origin === boss ? contactOf(boss, hero) : null) ??
        pressure(
            boss,
            hero,
            (spec.speed ?? ((boss.range ?? spec.radius ?? spec.length) * 1000) / spec.activeMs) / 40,
            origin,
        );
    if (hero.shoulderMs && hero.armor && (source === 'cleave' || source === 'jab') && spec?.parryable && hero.hp > 0) {
        hero.armor = 0;
        battle.hitsTaken++;
        hero.hurtMs = 120;
        emit(battle, 'hurt', hero.x, hero.y, { ...hit, damage, source, reaction: 0, poiseBreak: false }, boss);
        return true;
    }
    hero.charging =
        hero.chargeMs =
        hero.counterMs =
        hero.shoulderMs =
        hero.impactMs =
        hero.bounceMs =
        hero.axeLinkMs =
            0;
    const knock = breakPoise(hero, damage);
    hero.hurtMs = HERO_HURT_MS;
    if (hero.leapMs || hero.leapPower) {
        hero.leapMs = hero.leapPower = 0;
    }
    clearCombo(hero);
    hero.attack = null;
    hero.air = hero.vz = hero.parryMs = hero.parryFlashMs = hero.recoveryMs = 0;
    hero.dodgeBufferMs = hero.parryBufferMs = hero.parryRecoveryMs = hero.landingMs = hero.rollWindowMs = 0;
    battle.hitsTaken++;
    if (hero.hp > 0) {
        recoil(hero, origin, hit, knock);
        // 기상 후에도 첫 입력을 받을 시간을 남긴다.
        hero.invulnerableMs = knock ? REACTION_MS[REACTION.knock] + REACTION_MS[REACTION.rise] + 250 : 700;
    }
    emit(battle, 'hurt', hero.x, hero.y, { ...hit, damage, source, reaction: hero.reaction, poiseBreak: knock }, boss);
    if (hero.hp === 0) {
        battle.status = 'dead';
        hero.z = 0;
        emit(battle, 'death', hero.x, hero.y, {}, boss);
    }
    return true;
}

function beginBossAttack(battle, pattern) {
    const boss = battle.boss,
        hero = battle.hero;
    boss.pattern = pattern;
    boss.plan = null;
    boss.penultimateStrike = boss.lastStrike;
    boss.lastStrike = pattern;
    boss.turn++;
    boss.combo = 0;
    BossPatterns.cooldown(boss, hero, pattern);
    // 가벼운 경직은 다음 예고의 시작을 지연시키지 않는다.
    if (boss.reaction === REACTION.hit) {
        Object.assign(boss, reactionState());
    }
    boss.state = 'windup';
    boss.variantId = offeredVariant(boss.pattern, battle.offerings);
    boss.second = 0;
    if (boss.variantId === 1 || boss.variantId === 3) {
        boss.combo = 0;
    }
    const spec = attackSpec(boss, BOSS_ATTACKS);
    boss.durationMs = spec.windupMs;
    boss.timerMs = boss.durationMs;
    boss.angle = M.atan2(hero.y - boss.y, hero.x - boss.x);
    boss.originX = boss.x;
    boss.originY = boss.y;
    const endpoint = {
        x: boss.x + M.cos(boss.angle) * (spec.range ?? 440),
        y: boss.y + M.sin(boss.angle) * (spec.range ?? 440),
        radius: boss.radius,
    };
    clampToArena(endpoint);
    const target = { x: hero.x, y: hero.y, radius: boss.pattern === 'smash' ? boss.radius : hero.radius };
    if (boss.pattern === 'smash') {
        clampToArena(target);
    }
    boss.targetX = ['smash', 'marks'].includes(pattern) ? target.x : endpoint.x;
    boss.targetY = ['smash', 'marks'].includes(pattern) ? target.y : endpoint.y;
    boss.patternHitMask = 0;
    if (pattern === 'wall') {
        BossPatterns.wallPlan(boss, hero);
    }
    if (pattern === 'beam') {
        boss.patternDirection = statelessRandom(hero.critSeed, 0x73400000 + boss.turn) & 1 ? 1 : -1;
    }
    boss.rushDistance = distance(boss, endpoint);
    boss.waveRadius = 0;
    boss.attackHit = false;
    boss.evaded = false;
    boss.parried = false;
    emit(battle, 'warning', boss.x, boss.y, {
        pattern: boss.pattern,
        combo: boss.combo,
        parryable: BOSS_ATTACKS[boss.pattern].parryable,
    });
}

function clearCombo(hero) {
    hero.chain = hero.follow = hero.chainTimeMs = 0;
}

// Air states shared with HeroView: jump (1), slam (2), dash (3),
// launcher (4), follow-up window (5), slash (6). Height uses metres.
function updateHero(battle, input, dtMs, motor, guardianCombat = false) {
    const hero = battle.hero;
    hero.invulnerableMs = M.max(0, hero.invulnerableMs - dtMs);
    hero.hurtMs = M.max(0, hero.hurtMs - dtMs);
    hero.recoveryMs = M.max(0, hero.recoveryMs - dtMs);
    hero.dodgeCooldownMs = M.max(0, hero.dodgeCooldownMs - dtMs);
    hero.parryMs = M.max(0, hero.parryMs - dtMs);
    hero.parryRecoveryMs = M.max(0, hero.parryRecoveryMs - dtMs);
    hero.parryCooldownMs = M.max(0, hero.parryCooldownMs - dtMs);
    hero.parryFlashMs = M.max(0, hero.parryFlashMs - dtMs);
    hero.regenDelayMs = M.max(0, hero.regenDelayMs - dtMs);
    if (hero.regenDelayMs === 0) {
        hero.stamina = M.min(100, hero.stamina + (29 * dtMs * (100 + hero.regen)) / 100000);
    }
    for (const field of [
        'procMs',
        'contactMs',
        'counterMs',
        'berserkMs',
        'shoulderMs',
        'bounceMs',
        'impactMs',
        'axeLinkMs',
        'rollWindowMs',
    ]) {
        hero[field] = M.max(0, hero[field] - dtMs);
    }
    if (!hero.contactMs) {
        hero.contactForce = 0;
    }
    advanceReaction(hero, dtMs);
    if (hero.reaction) {
        return;
    }
    const rawX = Number(input.moveX) || 0,
        rawY = Number(input.moveY) || 0;
    const length = M.hypot(rawX, rawY);
    const mx = length ? rawX / length : 0,
        my = length ? rawY / length : 0;
    const aimAngle =
        Number.isFinite(input.aimX) && Number.isFinite(input.aimY)
            ? M.atan2(input.aimY - hero.y, input.aimX - hero.x)
            : hero.angle;
    if (!hero.attack && hero.dodgeMs <= 0 && !hero.leapPower) {
        hero.angle = aimAngle;
    }
    hero.landingMs = M.max(0, hero.landingMs - dtMs);
    hero.tiredMs = M.max(0, hero.tiredMs - dtMs);
    hero.chainTimeMs = M.max(0, hero.chainTimeMs - dtMs);
    if (!hero.chainTimeMs) {
        clearCombo(hero);
    }
    const pressed = !!(input.attackPressed || input.heavyPressed);
    if (input.jump || input.dodge) {
        hero.counterMs = hero.impactMs = hero.bounceMs = hero.axeLinkMs = 0;
    }
    if (input.parryPressed && !hero.air && !hero.dodgeMs && !input.dodge && !input.jump) {
        if (hero.weapon === 2) {
            hero.shortGrip = 1 - hero.shortGrip;
        }
        if (hero.weapon === 3 && hero.rage >= 100 && !hero.berserkMs) {
            hero.rage = 0;
            hero.berserkMs = 6000;
        }
        if (hero.weapon === 4 && hero.impactMs > 0) {
            hero.impactMs = 0;
            hero.bounceMs = 850;
            hero.attack = null;
            hero.recoveryMs = 0;
            clearCombo(hero);
        }
        if (hero.weapon === 1 && !hero.parryCooldownMs && (!hero.attack || !hero.attack.heavy) && hero.stamina >= 12) {
            hero.shoulderMs = 300;
            hero.armor = 1;
            hero.parryCooldownMs = 850;
            hero.stamina -= 12;
            hero.attack = null;
            hero.recoveryMs = 0;
            hero.regenDelayMs = 380;
        }
    }
    if (hero.shoulderMs > 0) {
        motor.x += M.cos(aimAngle) * 180;
        motor.y += M.sin(aimAngle) * 180;
    }
    if (hero.charging) {
        if (input.dodge && !hero.dodgeCooldownMs && hero.stamina >= 30) {
            hero.charging = hero.chargeMs = hero.shoulderMs = 0;
        } else if (input.heavyHeld) {
            hero.chargeMs = M.min(750, hero.chargeMs + dtMs);
            hero.chainTimeMs = 800;
            return;
        } else {
            hero.charging = 0;
            startSwing(battle, true, aimAngle);
        }
    }
    const retreat = hero.attack && mx * M.cos(hero.attack.angle) + my * M.sin(hero.attack.angle) < -0.25;
    if (retreat && !hero.attack.heavy) {
        hero.attack.brake = true;
    }
    if (
        input.jump &&
        !hero.air &&
        !hero.landingMs &&
        !hero.parryRecoveryMs &&
        hero.z <= 0 &&
        !hero.dodgeMs &&
        !hero.attack?.heavy &&
        hero.recoveryMs < 320 &&
        hero.stamina >= 12
    ) {
        clearCombo(hero);
        hero.attack = null;
        hero.parryMs = 0;
        hero.parryBufferMs = 0;
        hero.dodgeBufferMs = 0;
        hero.stamina -= 12;
        hero.regenDelayMs = 220;
        hero.vz = 13.2;
        hero.reach = 0;
        hero.special = 0;
        hero.air = 1;
        hero.vx = mx * 250;
        hero.vy = my * 250;
        hero.moveTimeMs = 0;
        if (input.leapPower) {
            launchLeap(hero, input.leapPower, mx, my);
            emit(battle, 'leap', hero.x, hero.y, { power: hero.leapPower });
        } else {
            emit(battle, 'jump', hero.x, hero.y);
        }
    }
    if (hero.air) {
        hero.moveTimeMs += dtMs;
        if (hero.leapPower) {
            steerLeap(hero, mx, my, dtMs);
        } else if (hero.air === 1 || hero.air === 5) {
            hero.angle = aimAngle;
            const steer = (dtMs * 5) / 1000;
            hero.vx += (mx * 245 - hero.vx) * steer;
            hero.vy += (my * 245 - hero.vy) * steer;
            const extra = hero.follow === 7;
            if (pressed && (!extra || input.heavyPressed)) {
                const cost = extra
                    ? weaponAttack(hero, true, 7).cost
                    : input.heavyPressed || hero.weapon === UNARMED
                      ? 12
                      : 0;
                if (hero.stamina < cost) {
                    hero.tiredMs = 450;
                } else {
                    if (cost) {
                        hero.stamina -= cost;
                        hero.regenDelayMs = 380;
                    }
                    if (extra) {
                        hero.follow = 0;
                        hero.reach = 7;
                    }
                    const kind =
                        hero.air === 5 || hero.weapon === UNARMED
                            ? 2
                            : input.heavyPressed
                              ? (battle.variant || 1) + 1
                              : 6;
                    hero.air = kind;
                    hero.moveTimeMs = 0;
                    hero.angle = aimAngle;
                    const vx = M.cos(aimAngle),
                        vy = M.sin(aimAngle);
                    if (kind === 2) {
                        hero.vz = -M.max(8, hero.z * 6);
                        hero.vx = vx * 160;
                        hero.vy = vy * 160;
                    } else if (kind === 3) {
                        hero.vz = 2.4;
                        hero.vx = vx * 800;
                        hero.vy = vy * 800;
                    } else {
                        hero.vz = kind === 4 ? 4.9 : 1.8;
                        hero.vx = vx * 245;
                        hero.vy = vy * 245;
                    }
                    hero.hitAir = false;
                    hero.hitAirShadows = 0;
                    emit(battle, 'swing', hero.x, hero.y, { heavy: kind !== 6 });
                }
            }
        }
        if (hero.air === 3 && hero.moveTimeMs > 270) {
            const decay = M.exp((-19.5 * dtMs) / 1000);
            hero.vx *= decay;
            hero.vy *= decay;
        }
        motor.x += hero.vx;
        motor.y += hero.vy;

        hero.gravity = hero.leapPower ? 0 : hero.air === 3 && hero.moveTimeMs < 240 ? 6 : 30;
        return;
    }
    hero.dodgeBufferMs = M.max(0, hero.dodgeBufferMs - dtMs);
    if (input.dodge) {
        hero.dodgeBufferMs = 150;
    }
    hero.parryBufferMs = M.max(0, hero.parryBufferMs - dtMs);
    if (input.parryPressed && (hero.weapon === 0 || hero.weapon === UNARMED)) {
        hero.parryBufferMs = 100;
    }
    const committed =
        hero.attack?.heavy && (hero.weapon === 1 || hero.reach === 3 || hero.attack.timeMs < hero.attack.weapon.endMs);
    const canDefend = !committed && hero.dodgeMs <= 0 && hero.parryRecoveryMs <= 0;
    const dodgeCost = guardianCombat ? 18 : 30;
    if (hero.dodgeBufferMs > 0 && canDefend && hero.dodgeCooldownMs <= 0 && hero.stamina >= dodgeCost) {
        clearCombo(hero);
        hero.dodgeMs = DODGE_MS;
        hero.dodgeCooldownMs = guardianCombat ? 800 : 480;
        hero.rollWindowMs = guardianCombat ? ROLL_LINK_MS : 0;
        hero.invulnerableMs = M.max(hero.invulnerableMs, 270);
        hero.dodgeX = length ? mx : M.cos(aimAngle);
        hero.dodgeY = length ? my : M.sin(aimAngle);
        hero.angle = M.atan2(hero.dodgeY, hero.dodgeX);
        hero.stamina -= dodgeCost;
        hero.regenDelayMs = guardianCombat ? 180 : 350;
        hero.attack = null;
        hero.dodgeBufferMs = 0;
        hero.parryBufferMs = 0;
        hero.recoveryMs = guardianCombat ? 0 : M.max(hero.recoveryMs, 150);
        emit(battle, 'dodge', hero.x, hero.y);
    } else if (
        hero.parryBufferMs > 0 &&
        canDefend &&
        hero.parryCooldownMs <= 0 &&
        hero.invulnerableMs <= 0 &&
        hero.stamina >= PARRY.cost
    ) {
        clearCombo(hero);
        hero.parryMs = PARRY.windowMs;
        hero.parryRecoveryMs = PARRY.recoveryMs;
        hero.parryCooldownMs = PARRY.cooldownMs;
        hero.parryBufferMs = 0;
        hero.stamina -= PARRY.cost;
        hero.regenDelayMs = 350;
        hero.angle = aimAngle;
        hero.attack = null;
        hero.dodgeBufferMs = 0;
        emit(battle, 'parry', hero.x, hero.y);
    }
    if (hero.dodgeMs > 0) {
        const durationMs = M.min(dtMs, hero.dodgeMs);
        motor.x += (hero.dodgeX * 600 * durationMs) / dtMs;
        motor.y += (hero.dodgeY * 600 * durationMs) / dtMs;
        hero.dodgeMs = M.max(0, hero.dodgeMs - dtMs);
    } else {
        const speed = hero.attack?.brake
            ? 205
            : hero.parryRecoveryMs > 0
              ? 95
              : hero.attack
                ? hero.attack.heavy
                    ? 90
                    : 135
                : 205 * (1 + hero.speed / 100);
        motor.x += mx * speed;
        motor.y += my * speed;
        if (length) {
            hero.walk += (dtMs * 11) / 1000;
        }
        // The runtime owns the single short-lived input slot.
        const a = hero.attack;
        const frenzy = hero.weapon === 3 && hero.berserkMs && hero.axeLinkMs && input.attackPressed;
        const link =
            a &&
            (a.heavy
                ? frenzy || (hero.follow && input.heavyPressed && a.timeMs >= a.weapon.endMs)
                : a.timeMs >= (a.hit ? a.weapon.linkMs : a.weapon.missMs));
        if (
            pressed &&
            !input.jump &&
            !input.dodge &&
            !input.parryPressed &&
            !hero.parryRecoveryMs &&
            ((!a && !hero.recoveryMs) || link)
        ) {
            const heavy = !!input.heavyPressed;
            if (hero.weapon === 1 && heavy && !hero.follow && input.heavyHeld) {
                hero.charging = 1;
                hero.chargeMs = 0;
                hero.chainTimeMs = 800;
                hero.attack = null;
                hero.recoveryMs = 0;
            } else {
                startSwing(battle, heavy, aimAngle);
            }
        }
    }

    if (hero.attack) {
        const attack = hero.attack;
        const weapon = attack.weapon;
        const curve = (tMs) => {
            const p = clamp((tMs - weapon.startMs * 0.36) / (weapon.endMs - weapon.startMs * 0.36), 0, 1);
            return p * p * (3 - 2 * p);
        };
        const prev = curve(attack.timeMs);
        attack.timeMs += dtMs;
        const step = (attack.brake ? 0 : weapon.step) * (curve(attack.timeMs) - prev);
        motor.x += (M.cos(attack.angle) * step * 1000) / dtMs;
        motor.y += (M.sin(attack.angle) * step * 1000) / dtMs;

        if (attack.heavy && hero.reach === 3) {
            motor.z = ((M.max(0, ((attack.timeMs - 125) * 6.9) / 1000) - hero.z) * 1000) / dtMs;
        }
    }
}

function startSwing(battle, heavy, angle) {
    const h = battle.hero;
    const index = heavy ? h.follow || h.chain : (h.chain % 4) + 1;
    const special = !heavy
        ? 0
        : h.weapon === 0 && h.counterMs
          ? 1
          : h.weapon === 4 && h.bounceMs
            ? 2
            : h.weapon === 2 && h.follow && h.tip
              ? 3
              : h.weapon === 4 && h.follow && battle.boss.reaction >= REACTION.knock
                ? 4
                : 0;
    const grip = heavy && h.follow ? h.activeGrip : h.shortGrip;
    const charge = heavy && !h.follow && h.weapon === 1 ? h.chargeMs : 0;
    const attackSpec = weaponAttack({ ...h, special, shortGrip: grip, chargeMs: charge }, heavy, index);
    const roll = h.rollWindowMs > 0;
    const w = roll ? { ...attackSpec, step: attackSpec.step + 60 } : attackSpec;
    const cost = w.cost + (!heavy && h.berserkMs && h.axeLinkMs ? 6 : 0);
    if (h.stamina < cost) {
        h.tiredMs = 500;
        h.chargeMs = 0;
        return;
    }
    h.rollWindowMs = 0;
    Object.assign(h, {
        angle,
        activeGrip: grip,
        special,
        chargeMs: charge,
        chain: heavy ? 0 : index,
        reach: heavy ? index : 0,
        follow: heavy && [1, 2].includes(index) && h.weapon !== 3 ? index + 4 : 0,
        chainTimeMs: w.durationMs + 720,
        contactMs: 0,
        contactForce: 0,
        strikeStart: w.startMs,
        strikeEnd: w.endMs,
        strikeHits: w.hits || 1,
        tip: 0,
        impactMs: 0,
        bounceMs: 0,
        counterMs: 0,
        axeLinkMs: 0,
        recoveryMs: w.durationMs,
        attack: { timeMs: 0, durationMs: w.durationMs, heavy, angle, hit: false, weapon: w, lastHit: -1, roll },
    });
    h.stamina -= cost;
    if (heavy || cost) {
        h.regenDelayMs = 440;
    }
    emit(battle, 'swing', h.x, h.y, { heavy });
}
function breakGuardian(battle) {
    const boss = battle.boss;
    boss.burstMs = BURST_MS;
    boss.maxPoise = M.min(500, boss.maxPoise + 60);
    boss.steady = false;
    boss.shieldMs = 0;
    boss.parried = false;
    boss.combo = boss.waveRadius = 0;
    boss.attackHit = true;
    boss.state = 'recovery';
    boss.timerMs = boss.durationMs = BURST_MS;
    battle.events = battle.events.filter((event) => event.type !== 'warning' && event.type !== 'release');
}

function damagePatternBoss(battle, amount, poise, source, origin = battle.hero) {
    const { boss, hero } = battle;
    const damage = M.min(boss.hp, amount);
    boss.hp -= damage;
    battle.damageDealt += damage;
    boss.hurtMs = BOSS_HURT_MS;
    const knock = !boss.burstMs && breakPoise(boss, poise);
    if (knock) {
        recoil(boss, origin, pressure(hero, boss, 1, origin), true);
        breakGuardian(battle);
    } else if (boss.hp && !boss.burstMs) {
        boss.state = 'recovery';
        boss.timerMs = boss.durationMs = source === 'volley' ? 800 : 1050;
        boss.combo = 0;
        boss.attackHit = true;
    }
    emit(
        battle,
        'hit',
        boss.x,
        boss.y,
        {
            damage,
            heavy: true,
            move: -1,
            weapon: hero.weapon,
            critical: false,
            reaction: boss.reaction,
            poiseBreak: knock,
            source,
        },
        boss,
    );
    if (!boss.hp) {
        Object.assign(boss, reactionState(), { z: 0 });
        battle.status = 'won';
        emit(battle, 'victory', boss.x, boss.y);
    }
}

function damageTarget(battle, amount, heavy, move, boss) {
    const h = battle.hero;
    // Advance once per confirmed contact. Both fields are part of the rolled-back hero.
    const critical = statelessRandom(h.critSeed, h.critRoll++) / 2 ** 32 < h.crit / 100;
    const blocked = boss.shieldMs > 0 && M.abs(angleDelta(M.atan2(h.y - boss.y, h.x - boss.x), boss.angle)) <= M.PI / 3;
    const baseDamage = M.round((amount * (100 + h.power)) / (blocked ? 500 : 100));
    const guardian = boss === battle.boss && !boss.shadow;
    const burst = guardian && boss.burstMs > 0;
    const damage = M.min(baseDamage * (critical ? 2 : 1) * (burst ? 2 : 1), boss.hp);
    boss.hp -= damage;
    boss.hurtMs = battle.hero.air ? 210 : BOSS_HURT_MS;
    if (!boss.shadow) {
        battle.damageDealt += damage;
    }
    if (h.weapon === 3 && !h.berserkMs) {
        h.rage = M.min(100, h.rage + (heavy ? 25 : 16));
    }
    const impact = contactOf(h, boss) ?? pressure(h, boss, M.max(1, M.abs(h.vz), M.hypot(h.vx, h.vy) / 40));
    h.contactMs = 160;
    h.contactForce = impact.impulse / (impact.impulse + 60);
    const knock = !burst && !boss.steady && breakPoise(boss, baseDamage * (h.weapon === 4 ? 2 : 1));
    // 강인도가 남은 공격은 이어 간다. 붕괴한 순간에는 예고와 활성 판정, 후속타를 모두 취소한다.
    if (
        boss.hp &&
        (knock ||
            (!guardian &&
                !boss.steady &&
                !boss.reaction &&
                !boss.parried &&
                (boss.state === 'idle' || boss.state === 'recovery')))
    ) {
        recoil(boss, h, impact, knock);
        if (knock) {
            if (boss.shieldMs) {
                boss.shieldMs = 0;
            }
            if (guardian) {
                breakGuardian(battle);
            } else {
                boss.parried = false;
                boss.combo = boss.waveRadius = 0;
                boss.attackHit = true;
                boss.state = 'recovery';
                boss.timerMs = boss.durationMs = REACTION_MS[REACTION.knock] + REACTION_MS[REACTION.rise];
            }
        }
    }
    emit(
        battle,
        'hit',
        boss.x,
        boss.y,
        {
            damage,
            critical,
            ...(burst ? { burst: true } : {}),
            ...(h.attack?.roll ? { roll: true } : {}),
            ...(blocked ? { blocked: true } : {}),
            heavy,
            move,
            weapon: h.weapon,
            ...impact,
            contactForce: h.contactForce,
            reaction: boss.reaction,
            poiseBreak: knock,
            ...(boss.shadow ? { hp: boss.hp, poise: boss.poise } : {}),
        },
        boss,
    );
    if (!boss.hp) {
        Object.assign(boss, reactionState(), { z: 0 });
        if (boss === battle.boss) {
            battle.status = 'won';
            emit(battle, 'victory', boss.x, boss.y);
        } else if (boss.shadow) {
            emit(battle, 'shadow-death', boss.x, boss.y, {}, boss);
        }
    }
    return damage;
}

function resolveHero(battle, targets = [battle.boss], hit = damageTarget) {
    const { hero } = battle;
    if (hero.air) {
        const land = hero.z === 0;
        if (hero.air === 4 && hero.moveTimeMs > 120) {
            hero.air = 5;
            hero.moveTimeMs = 0;
        }
        const slam = land && hero.air === 2;
        const slicing = (hero.air === 3 || hero.air === 4 || hero.air === 6) && hero.moveTimeMs < 290;
        if (slam) {
            emit(battle, 'impact', hero.x, hero.y);
        }
        const struck =
            slam || slicing
                ? targets.filter((boss) => {
                      if (boss.shadow ? hero.hitAirShadows & (1 << boss.seat) : hero.hitAir) {
                          return false;
                      }
                      return slam
                          ? diskHits(hero.x, hero.y, weaponAttack(hero, true, 7).radius, boss) &&
                                hero.z + 1.65 >= boss.z
                          : !!contactOf(hero, boss);
                  })
                : [];
        if (struck.length) {
            const damage = slam
                ? M.round(weaponAttack(hero, true, 7).damage * (hero.reach === 7 ? 1 : 0.7))
                : hero.air === 3
                  ? 85
                  : hero.air === 6
                    ? 35
                    : 52;
            for (const target of struck) {
                if (target.shadow) {
                    hero.hitAirShadows |= 1 << target.seat;
                } else {
                    hero.hitAir = true;
                }
                hit(battle, damage, true, -1, target);
            }
        }
        if (land) {
            clearCombo(hero);
            hero.landingMs = slam ? 320 : 140;
            hero.recoveryMs = slam ? LANDING_MS : 60;
            hero.air = hero.vz = 0;
            if (hero.leapPower) {
                emit(battle, 'leapLand', hero.x, hero.y, { power: hero.leapPower });
                hero.leapPower = 0;
            } else {
                emit(battle, 'land', hero.x, hero.y);
            }
        }
        return;
    }
    if (hero.attack) {
        const attack = hero.attack;
        const weapon = attack.weapon;
        const phase = M.min(
            hero.strikeHits - 1,
            M.floor(((attack.timeMs - weapon.startMs) * hero.strikeHits) / (weapon.endMs - weapon.startMs + 1)),
        );
        const struck =
            attack.timeMs >= weapon.startMs && attack.timeMs <= weapon.endMs
                ? targets.filter((boss) => {
                      const last = boss.shadow ? (attack.shadowPhases?.[boss.seat] ?? -1) : attack.lastHit;
                      return last < phase && !!contactOf(hero, boss);
                  })
                : [];
        if (struck.length) {
            if (!attack.hit && hero.weapon === 4 && (!attack.heavy || [1, 2].includes(hero.reach))) {
                hero.impactMs = 300;
            }
            if (hero.weapon === 3 && attack.heavy && [1, 2].includes(hero.reach)) {
                hero.follow = hero.reach + 4;
                if (hero.berserkMs) {
                    hero.axeLinkMs = 500;
                }
            }
            if (
                !attack.hit &&
                hero.weapon === 2 &&
                attack.heavy &&
                !hero.activeGrip &&
                hero.follow &&
                // Judge spacing at the giant's near side. A thrust into
                // its feet should not earn a spear-tip follow-up.
                struck.some((target) =>
                    target === battle.boss
                        ? distance(hero, target) - target.radius >= weapon.radius * 0.5
                        : distance(hero, target) >= weapon.radius * 0.68,
                )
            ) {
                hero.tip = 1;
            }
            attack.hit = true;
            for (const target of struck) {
                if (target.shadow) {
                    attack.shadowPhases ??= [-1, -1, -1, -1];
                    attack.shadowPhases[target.seat] = phase;
                } else {
                    attack.lastHit = phase;
                }
                hit(battle, weapon.damage, attack.heavy, attack.heavy ? hero.reach : -1, target);
            }
        }
        if (attack.timeMs >= attack.durationMs) {
            hero.attack = null;
            hero.chargeMs = 0;
            if (attack.heavy && hero.reach === 3) {
                hero.air = 5;
                hero.vz = 6;
                hero.vx = 0;
                hero.vy = 0;
                hero.moveTimeMs = 0;
                hero.follow = 7;
                hero.chainTimeMs = 1000;

                emit(battle, 'jump', hero.x, hero.y);
            }
        }
    }
}

function facingGuard(hero, boss) {
    return hero.parryMs > 0 && M.abs(angleDelta(M.atan2(boss.y - hero.y, boss.x - hero.x), hero.angle)) < 1.65;
}
function canParry(hero, boss) {
    return hero.weapon === 0 && facingGuard(hero, boss);
}

// 맨손으로도 제때 막으면 피해를 받지 않는다. 방패 패링과 달리 추가 경직과 반격 기회는 없다.
function guardAttack(battle, origin) {
    const { hero } = battle;
    if (hero.weapon !== UNARMED || !facingGuard(hero, origin)) {
        return false;
    }
    hero.parryMs = 0;
    hero.parryFlashMs = PARRY_FLASH_MS;
    battle.parries++;
    return true;
}

function parryBoss(battle, boss = battle.boss) {
    const { hero } = battle;
    hero.parryMs = 0;
    hero.parryRecoveryMs = 0;
    hero.recoveryMs = 0;
    hero.parryFlashMs = PARRY_FLASH_MS;
    hero.counterMs = 1150;
    hero.regenDelayMs = M.min(hero.regenDelayMs, 120);
    battle.parries++;
    boss.steady = false;
    if (boss.shieldMs) {
        boss.shieldMs = 0;
    }
    boss.attackHit = true;
    boss.parried = true;
    boss.combo = 0;
    boss.state = 'recovery';
    boss.durationMs = PARRY.staggerMs;
    boss.timerMs = PARRY.staggerMs;
    emit(battle, 'parrySuccess', hero.x, hero.y, { pattern: boss.pattern, bossX: boss.x, bossY: boss.y }, boss);
}

function updateBoss(battle, dtMs, motor) {
    const boss = battle.boss,
        hero = battle.hero;
    boss.normalCooldownMs = M.max(0, boss.normalCooldownMs - dtMs);
    boss.specialCooldownMs = M.max(0, boss.specialCooldownMs - dtMs);
    const oldBurst = boss.burstMs;
    boss.burstMs = M.max(0, oldBurst - dtMs);
    if (oldBurst && !boss.burstMs && boss.reaction < REACTION.knock) {
        boss.poise = boss.maxPoise;
    }
    boss.hurtMs = M.max(0, boss.hurtMs - dtMs);
    boss.shieldMs = M.max(0, boss.shieldMs - dtMs);
    boss.shieldCooldownMs = M.max(0, boss.shieldCooldownMs - dtMs);
    advanceReaction(boss, dtMs);
    const nextPhase = boss.hp <= boss.maxHp * 0.3 ? 3 : boss.hp <= boss.maxHp * 0.7 ? 2 : 1;
    if (boss.phase !== nextPhase) {
        boss.phase = nextPhase;
        emit(battle, 'phase', boss.x, boss.y, { phase: boss.phase });
    }
    boss.enraged = boss.phase > 1;
    const remainingMs = boss.timerMs;
    boss.timerMs = M.max(0, boss.timerMs - dtMs);
    if (boss.reaction >= REACTION.knock) {
        return;
    }
    if (boss.pattern === 'smash' && boss.state === 'windup') {
        const f = clamp((1 - boss.timerMs / boss.durationMs - 0.55) / 0.45, 0, 1);
        const prior = clamp((1 - (boss.timerMs + dtMs) / boss.durationMs - 0.55) / 0.45, 0, 1);
        motor.z = ((3.25 * 4 * f * (1 - f) - boss.z) * 1000) / dtMs;
        motor.x = ((boss.targetX - boss.originX) * (f - prior) * 1000) / dtMs;
        motor.y = ((boss.targetY - boss.originY) * (f - prior) * 1000) / dtMs;
    }
    if (boss.state === 'idle') {
        const angle = M.atan2(hero.y - boss.y, hero.x - boss.x);
        if (!boss.shieldMs) {
            boss.angle = angle;
        }
        if (battle.offerings?.special === 'sword' && !boss.shieldCooldownMs && !boss.reaction) {
            boss.shieldMs = 2000;
            boss.shieldCooldownMs = 10000;
        }
        if (!boss.reaction && remainingMs <= boss.durationMs) {
            const d = distance(boss, hero);
            const speed = WARDEN_SPEED * (boss.shieldMs ? 0.5 : 1);
            if (d > boss.radius + hero.radius + 20) {
                motor.x = M.cos(angle) * speed;
                motor.y = M.sin(angle) * speed;
            }
        }
        if (boss.timerMs === 0) {
            const pattern = BossPatterns.choose(boss, hero, BOSS_ATTACKS);
            if (pattern) {
                motor.x = motor.y = 0;
                beginBossAttack(battle, pattern);
            }
        }
    } else if (boss.state === 'windup' && boss.timerMs === 0) {
        boss.state = 'active';
        const attack = attackSpec(boss, BOSS_ATTACKS);
        boss.durationMs =
            boss.pattern === 'rush' ? M.max(80, M.round((1000 * boss.rushDistance) / attack.speed)) : attack.activeMs;
        boss.timerMs = boss.durationMs;
        BossPatterns.spawn(battle, attack);
        emit(battle, 'release', boss.x, boss.y, { pattern: boss.pattern });
    } else if (boss.state === 'active') {
        const attack = attackSpec(boss, BOSS_ATTACKS);
        if (boss.pattern === 'rush') {
            const fraction = M.min(dtMs, remainingMs) / boss.durationMs;
            motor.x = ((boss.targetX - boss.originX) * fraction * 1000) / dtMs;
            motor.y = ((boss.targetY - boss.originY) * fraction * 1000) / dtMs;
        } else if (boss.pattern === 'wave' && boss.variantId) {
            boss.waveRadius = ((boss.durationMs - boss.timerMs) * attack.speed) / 1000;
        }
    } else if (boss.state === 'recovery' && boss.timerMs === 0) {
        boss.state = 'idle';
        boss.plan = null;
        boss.parried = false;
        boss.durationMs = boss.timerMs = 0;
    }
}

// Contact tests use the resolved positions of both bodies, including their height.
function resolveBoss(battle, previous, impacts) {
    const { boss, hero } = battle;
    const attack = attackSpec(boss, BOSS_ATTACKS);
    let struck = false;
    if (boss.pattern === 'cleave') {
        struck = !!contactOf(boss, hero);
    } else if (boss.pattern === 'rush') {
        struck =
            boss.variantId === 4
                ? sweptHits({ x: previous.x, y: previous.y }, boss, attack.radius, hero)
                : impacts.get(boss) === hero;
    } else if (boss.pattern === 'wave' && boss.variantId) {
        struck = waveHits(
            boss.variantId === 3 ? { x: boss.originX, y: boss.originY } : boss,
            previous,
            boss.waveRadius,
            attack.radius,
            hero,
        );
    } else if (boss.pattern === 'smash') {
        struck = diskHits(boss.targetX, boss.targetY, attack.radius, hero);
    } else if (boss.pattern === 'cross') {
        for (let i = 0; i < 2; i++) {
            const angle = boss.angle + (i * M.PI) / 2;
            const dx = M.cos(angle) * attack.length,
                dy = M.sin(angle) * attack.length;
            if (
                sweptHits({ x: boss.x - dx, y: boss.y - dy }, { x: boss.x + dx, y: boss.y + dy }, attack.radius, hero)
            ) {
                struck = true;
            }
        }
    } else {
        struck = BossPatterns.strikes(boss, hero, attack, previous);
    }
    const group = BossPatterns.group(boss);
    if (group >= 0 && ['double', 'marks'].includes(boss.pattern)) {
        boss.attackHit = Boolean(boss.patternHitMask & (1 << group));
    }
    resolveIncoming(battle, boss, attack, struck);
    if (group >= 0 && boss.attackHit && ['double', 'marks'].includes(boss.pattern)) {
        boss.patternHitMask |= 1 << group;
    }
    if (boss.pattern === 'rush' && boss.state === 'active') {
        const boundary = ARENA.radius - boss.radius;
        const nearWall = M.hypot(boss.x - ARENA.x, boss.y - ARENA.y) >= boundary - 6;
        const wallContact = impacts.has(boss) && impacts.get(boss) === null;
        if (nearWall && (wallContact || boss.timerMs === 0)) {
            damagePatternBoss(battle, 50, 40, 'rush', {
                x: boss.x + M.cos(boss.angle) * 40,
                y: boss.y + M.sin(boss.angle) * 40,
            });
            return;
        }
    }
    if (boss.state === 'active' && boss.timerMs === 0) {
        boss.steady = false;
        if (followUp(boss, hero)) {
            emit(battle, 'warning', boss.originX, boss.originY, {
                pattern: boss.pattern,
                combo: 0,
                parryable: attackSpec(boss, BOSS_ATTACKS).parryable,
            });
            return;
        }
        boss.combo = 0;
        boss.state = 'recovery';
        boss.durationMs = attack.recoveryMs;
        boss.timerMs = boss.durationMs;
    }
}

function resolveIncoming(battle, boss, attack, struck) {
    const { hero } = battle;
    const top =
        {
            wave: 0.57,
            cross: 0.85,
            cleave: 1.45,
            rush: 2.6,
            smash: 5,
            jab: 1.45,
            slam: 2.6,
            donut: 2.6,
            double: 2.6,
            beam: 2.6,
            marks: 5,
        }[boss.pattern] ?? 5;
    if (struck && hero.z > top && !boss.evaded && !boss.attackHit) {
        boss.evaded = true;
        emit(battle, 'airClear', hero.x, hero.y, {}, boss);
    }
    if (struck && hero.z <= top && !boss.attackHit) {
        if (attack.parryable && canParry(hero, boss)) {
            parryBoss(battle, boss);
            return;
        }
        boss.attackHit = hurtHero(battle, attack.damage, boss.pattern, boss);
        if (!boss.attackHit && !boss.evaded && !hero.reaction && hero.dodgeCooldownMs > 0 && hero.invulnerableMs > 0) {
            boss.evaded = true;
            emit(battle, 'evade', hero.x, hero.y, { pattern: boss.pattern }, boss);
        }
    }
}

function resolveBossHazards(battle, dtMs) {
    const { hero, boss } = battle;
    for (const hazard of battle.hazards) {
        if (battle.status !== 'fighting') {
            break;
        }
        if (hazard.lifeMs <= 0) {
            continue;
        }
        if (hazard.type === 'orb' && BossPatterns.canStrikeOrb(hazard, hero)) {
            BossPatterns.reflect(hazard, hero);
            emit(battle, 'evade', hazard.x, hazard.y, { pattern: 'volley', reflected: true });
        }
        const contact = BossPatterns.stepHazard(hazard, hero, boss, dtMs);
        if (contact === 'boss') {
            hazard.lifeMs = 0;
            damagePatternBoss(battle, 120, 55, 'volley', { x: hazard.prevX, y: hazard.prevY });
        } else if (contact === 'hero') {
            const pattern = hazard.type === 'orb' ? 'volley' : hazard.type === 'ring' ? 'wave' : 'wall';
            const spec = BOSS_ATTACKS[pattern];
            if (hazard.type === 'orb' && hero.weapon === 0 && facingGuard(hero, hazard)) {
                hero.parryMs = hero.parryRecoveryMs = 0;
                hero.parryFlashMs = PARRY_FLASH_MS;
                battle.parries++;
                BossPatterns.reflect(hazard, hero, true);
                cancelPattern(battle, pattern, boss);
                emit(battle, 'parrySuccess', hero.x, hero.y, { pattern, bossX: boss.x, bossY: boss.y });
                continue;
            }
            if (hazard.type === 'ring' && hero.z > 0.57) {
                hazard.hit = true;
                emit(battle, 'airClear', hero.x, hero.y, { pattern });
                continue;
            }
            const origin =
                hazard.type === 'wall'
                    ? hazard.axis
                        ? { x: hero.x, y: hero.y - hazard.direction * 40 }
                        : { x: hero.x - hazard.direction * 40, y: hero.y }
                    : hazard.type === 'orb'
                      ? { x: hazard.x - (hazard.vx * dtMs) / 1000, y: hazard.y - (hazard.vy * dtMs) / 1000 }
                      : hazard;
            const hit = hurtHero(battle, spec.damage, pattern, boss, origin);
            if (hit || (hero.dodgeMs && hero.invulnerableMs)) {
                if (hazard.type === 'orb') {
                    hazard.lifeMs = 0;
                } else {
                    hazard.hit = true;
                }
                if (!hit) {
                    emit(battle, 'evade', hero.x, hero.y, { pattern });
                }
            }
        }
    }
    battle.hazards = battle.hazards.filter((hazard) => hazard.lifeMs > 0);
}

function stepBattle(battle, input, dtMs, physics) {
    battle.events = [];
    if (battle.status !== 'fighting') {
        return battle;
    }
    const { hero, boss } = battle;
    const previous =
        boss.state === 'active'
            ? {
                  x: boss.x,
                  y: boss.y,
                  dx: (boss.variantId === 3 ? boss.originX : boss.x) - hero.x,
                  dy: (boss.variantId === 3 ? boss.originY : boss.y) - hero.y,
                  waveRadius: boss.waveRadius,
                  elapsed: boss.durationMs - boss.timerMs,
              }
            : null;
    battle.timeMs += dtMs;
    const motors = physics.begin(battle);
    updateHero(battle, input, dtMs, motors.get(hero), true);
    updateBoss(battle, dtMs, motors.get(boss));
    const targets = [boss];
    for (const s of battle.shadows) {
        if (s.spawning || s.hp <= 0) {
            continue;
        }
        advanceReaction(s, dtMs);
        updateShadow(s, hero, dtMs, motors.get(s), battle.offerings);
        if (!s.dodgeMs) {
            targets.push(s);
        }
    }
    const impacts = physics.advance(battle, dtMs);
    resolveHero(battle, targets);
    if (previous && boss.state === 'active' && battle.status === 'fighting') {
        resolveBoss(battle, previous, impacts);
    }
    resolveBossHazards(battle, dtMs);
    for (const s of battle.shadows) {
        if (battle.status !== 'fighting') {
            break;
        }
        if (s.spawning || !s.hp || s.state !== 'active' || s.reaction) {
            continue;
        }
        resolveIncoming(battle, s, attackSpec(s, SHADOW_ATTACKS), shadowStrike(s, hero, impacts));
        if (s.state === 'active') {
            finishShadow(s, dtMs, impacts, hero);
        }
    }
    return battle;
}

export {
    ARENA,
    REACTION,
    REACTION_MS,
    DODGE_MS,
    PARRY_FLASH_MS,
    HERO_HURT_MS,
    BOSS_HURT_MS,
    LANDING_MS,
    BOSS_PHASES,
    SMASH,
    ATTACKS,
    PARRY,
    BOSS_ATTACKS,
    BOSS_HEALTH,
    clampToArena,
    updateHero,
    resolveHero,
    damageTarget,
    sectorHits,
    hurtHero,
    canParry,
    guardAttack,
    parryBoss,
    advanceReaction,
    createBattle,
    stepBattle,
};
