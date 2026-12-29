import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { weaponAttack } from './weapons.js';
export function equip(h, weapon = 0) {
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
    });
    return h;
}
// 보스전의 공격, 패링, 회피와 피해 판정을 계산합니다.

const DODGE_MS = 220;
const PARRY_FLASH_MS = 350;
const HERO_HURT_MS = 250;
const BOSS_HURT_MS = 160;
const LANDING_MS = 220;
const ARENA = Object.freeze({ width: 1120, height: 760, x: 560, y: 408, radius: 306 });
// The original three indices are retained for existing replays.
const PATTERNS = ['cleave', 'rush', 'wave', 'smash', 'cross'];
const BOSS_HEALTH = 7200;
const REACTION = Object.freeze({ none: 0, hit: 1, knock: 2, rise: 3 });
const REACTION_MS = Object.freeze([0, 300, 850, 1000]);
const HERO_POISE = 20;
const BOSS_POISE = 100;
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
const PARRY = Object.freeze({ windowMs: 160, recoveryMs: 420, cooldownMs: 720, cost: 20, staggerMs: 1350 });
const BOSS_ATTACKS = Object.freeze({
    cleave: Object.freeze({
        windupMs: 860,
        activeMs: 180,
        radius: 153,
        halfAngle: 1.22,
        damage: 20,
        recoveryMs: 920,
        parryable: true,
    }),
    rush: Object.freeze({ windupMs: 1050, radius: 43, speed: 820, damage: 40, recoveryMs: 1000, parryable: true }),
    wave: Object.freeze({
        windupMs: 1180,
        activeMs: 1650,
        speed: 400,
        radius: 10,
        damage: 20,
        recoveryMs: 1040,
        parryable: false,
    }),
    smash: Object.freeze({ windupMs: 900, activeMs: 160, radius: 100, damage: 40, recoveryMs: 950, parryable: false }),
    cross: Object.freeze({
        windupMs: 1000,
        activeMs: 180,
        length: 285,
        radius: 29,
        damage: 20,
        recoveryMs: 1000,
        parryable: false,
    }),
});
const BOSS_PHASES = [
    { sequence: ['wave', 'cleave', 'smash', 'rush', 'wave', 'cross'], windupScale: 1, idleMs: 900, recoveryScale: 1 },
    {
        sequence: ['cleave', 'wave', 'rush', 'smash', 'cross', 'rush'],
        windupScale: 0.9,
        idleMs: 580,
        recoveryScale: 0.85,
    },
    {
        sequence: ['smash', 'cross', 'cleave', 'rush', 'wave', 'cross'],
        windupScale: 0.81,
        idleMs: 400,
        recoveryScale: 0.73,
    },
];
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
            y: 588,
            radius: 12,
            hp: 100,
            maxHp: 100,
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
            maxPoise: BOSS_POISE,
            z: 0,
            x: 560,
            y: 300,
            radius: 33,
            hp: BOSS_HEALTH,
            maxHp: BOSS_HEALTH,
            angle: M.PI / 2,
            state: 'idle',
            timerMs: 1900,
            durationMs: 1900,
            pattern: 'cleave',
            turn: 0,
            enraged: false,
            phase: 1,
            combo: 0,
            attackHit: false,
            evaded: false,
            parried: false,
            originX: 560,
            originY: 300,
            targetX: 560,
            targetY: 588,
            rushDistance: 0,
            waveRadius: 0,
            hurtMs: 0,
        },
        events: [],
    };
}

function emit(battle, type, x, y, extra = {}) {
    battle.events.push({ id: battle.nextEvent++, type, x, y, ...extra });
}

// 초기 속도는 m/s. 실제 위치와 착지는 물리 월드에서 계산한다.
function recoil(target, attacker, angle, speed, lift) {
    target.reaction = lift ? REACTION.knock : REACTION.hit;
    target.reactionTimeMs = 0;
    target.pushX = M.cos(angle) * speed;
    target.pushY = M.sin(angle) * speed;
    target.pushZ = lift;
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
    if (body.reaction === REACTION.rise) {
        body.poise = body.maxPoise;
    }
    Object.assign(body, reactionState(), { reaction: next });
}

// 체력에서 실제로 빠진 만큼만 누적한다. 넘어진 동안의 추가타는 다음 붕괴에 이월하지 않는다.
function breakPoise(body, damage) {
    if (body.reaction >= REACTION.knock) {
        return false;
    }
    body.poise = M.max(0, body.poise - damage);
    return body.poise === 0 && body.hp > 0;
}

function hurtHero(battle, amount, source, boss = battle.boss) {
    const hero = battle.hero;
    if (battle.status !== 'fighting' || hero.invulnerableMs > 0 || hero.reaction) {
        return false;
    }
    const damage = M.min(hero.hp, amount);
    hero.hp -= damage;
    if (hero.shoulderMs && hero.armor && amount === 20 && BOSS_ATTACKS[source]?.parryable && hero.hp > 0) {
        hero.armor = 0;
        battle.hitsTaken++;
        hero.hurtMs = 120;
        emit(battle, 'hurt', hero.x, hero.y, { damage, source, reaction: 0, poiseBreak: false });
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
    clearCombo(hero);
    hero.attack = null;
    hero.air = hero.vz = hero.parryMs = hero.parryFlashMs = hero.recoveryMs = 0;
    hero.dodgeBufferMs = hero.parryBufferMs = hero.parryRecoveryMs = hero.landingMs = 0;
    battle.hitsTaken++;
    if (hero.hp > 0) {
        const angle = source === 'rush' ? boss.angle : M.atan2(hero.y - boss.y, hero.x - boss.x);
        recoil(hero, boss, angle, knock ? 9.8 : 2.8, knock ? 10.5 : 0);
        // 기상 후에도 첫 입력을 받을 시간을 남긴다.
        hero.invulnerableMs = knock ? REACTION_MS[REACTION.knock] + REACTION_MS[REACTION.rise] + 250 : 700;
    }
    emit(battle, 'hurt', hero.x, hero.y, { damage, source, reaction: hero.reaction, poiseBreak: knock });
    if (hero.hp === 0) {
        battle.status = 'dead';
        hero.z = 0;
        emit(battle, 'death', hero.x, hero.y);
    }
    return true;
}

function sectorHits(origin, target, radius, halfAngle, angle) {
    const d = distance(origin, target);
    if (d > radius + target.radius) {
        return false;
    }
    if (d <= target.radius) {
        return true;
    }
    const delta = angleDelta(M.atan2(target.y - origin.y, target.x - origin.x), angle);
    if (M.abs(delta) <= halfAngle) {
        return true;
    }
    const edge = angle + M.sign(delta) * halfAngle;
    return (
        segmentDistance(target, origin, {
            x: origin.x + M.cos(edge) * radius,
            y: origin.y + M.sin(edge) * radius,
        }) <= target.radius
    );
}

function segmentDistance(point, start, end) {
    const dx = end.x - start.x,
        dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1) : 0;
    return M.hypot(point.x - start.x - t * dx, point.y - start.y - t * dy);
}

function beginBossAttack(battle, chained = false) {
    const boss = battle.boss,
        hero = battle.hero;
    const phase = BOSS_PHASES[boss.phase - 1];
    if (!chained) {
        boss.pattern = phase.sequence[boss.turn % phase.sequence.length];
        if (boss.pattern === 'cleave' && distance(boss, hero) > 190) {
            boss.pattern = 'rush';
        }
        boss.turn++;
        boss.combo =
            boss.phase === 1
                ? 0
                : boss.pattern === 'smash'
                  ? boss.phase - 1
                  : boss.phase === 3 && (boss.pattern === 'cleave' || boss.pattern === 'rush')
                    ? 1
                    : 0;
    }
    // 가벼운 경직은 다음 예고의 시작을 지연시키지 않는다.
    if (boss.reaction === REACTION.hit) {
        Object.assign(boss, reactionState());
    }
    boss.state = 'windup';
    boss.durationMs = M.round(BOSS_ATTACKS[boss.pattern].windupMs * phase.windupScale);
    // Follow-up attacks get their own fixed warning and target.
    if (chained) {
        boss.durationMs = M.max(650, M.round(boss.durationMs * 0.9));
    }
    boss.timerMs = boss.durationMs;
    boss.angle = M.atan2(hero.y - boss.y, hero.x - boss.x);
    boss.originX = boss.x;
    boss.originY = boss.y;
    const endpoint = {
        x: boss.x + M.cos(boss.angle) * 440,
        y: boss.y + M.sin(boss.angle) * 440,
        radius: boss.radius,
    };
    clampToArena(endpoint);
    boss.targetX = boss.pattern === 'smash' ? hero.x : endpoint.x;
    boss.targetY = boss.pattern === 'smash' ? hero.y : endpoint.y;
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
function updateHero(battle, input, dtMs, constrain = clampToArena) {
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
        hero.stamina = M.min(100, hero.stamina + (29 * dtMs) / 1000);
    }
    for (const field of ['contactMs', 'counterMs', 'berserkMs', 'shoulderMs', 'bounceMs', 'impactMs', 'axeLinkMs']) {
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
    if (!hero.attack && hero.dodgeMs <= 0) {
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
        hero.x += M.cos(aimAngle) * dtMs * 0.18;
        hero.y += M.sin(aimAngle) * dtMs * 0.18;
        constrain(hero);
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
        emit(battle, 'jump', hero.x, hero.y);
    }
    if (hero.air) {
        hero.moveTimeMs += dtMs;
        if (hero.air === 1 || hero.air === 5) {
            hero.angle = aimAngle;
            const steer = (dtMs * 5) / 1000;
            hero.vx += (mx * 245 - hero.vx) * steer;
            hero.vy += (my * 245 - hero.vy) * steer;
            const extra = hero.follow === 7;
            if (pressed && (!extra || input.heavyPressed)) {
                if (extra && hero.stamina < 21) {
                    hero.tiredMs = 450;
                } else {
                    if (extra) {
                        hero.stamina -= 21;
                        hero.regenDelayMs = 380;
                        hero.follow = 0;
                        hero.reach = 7;
                    }
                    const kind = hero.air === 5 ? 2 : input.heavyPressed ? (battle.variant || 1) + 1 : 6;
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
                    emit(battle, 'swing', hero.x, hero.y, { heavy: kind !== 6 });
                }
            }
        }
        if (hero.air === 3 && hero.moveTimeMs > 270) {
            const decay = M.exp((-19.5 * dtMs) / 1000);
            hero.vx *= decay;
            hero.vy *= decay;
        }
        hero.x += (hero.vx * dtMs) / 1000;
        hero.y += (hero.vy * dtMs) / 1000;
        constrain(hero);
        hero.gravity = hero.air === 3 && hero.moveTimeMs < 240 ? 6 : 30;
        return;
    }
    hero.dodgeBufferMs = M.max(0, hero.dodgeBufferMs - dtMs);
    if (input.dodge) {
        hero.dodgeBufferMs = 150;
    }
    hero.parryBufferMs = M.max(0, hero.parryBufferMs - dtMs);
    if (input.parryPressed && hero.weapon === 0) {
        hero.parryBufferMs = 100;
    }
    const committed =
        hero.attack?.heavy && (hero.weapon === 1 || hero.reach === 3 || hero.attack.timeMs < hero.attack.weapon.endMs);
    const canDefend = !committed && hero.dodgeMs <= 0 && hero.parryRecoveryMs <= 0;
    if (hero.dodgeBufferMs > 0 && canDefend && hero.dodgeCooldownMs <= 0 && hero.stamina >= 30) {
        clearCombo(hero);
        hero.dodgeMs = DODGE_MS;
        hero.dodgeCooldownMs = 480;
        hero.invulnerableMs = M.max(hero.invulnerableMs, 270);
        hero.dodgeX = length ? mx : M.cos(aimAngle);
        hero.dodgeY = length ? my : M.sin(aimAngle);
        hero.angle = M.atan2(hero.dodgeY, hero.dodgeX);
        hero.stamina -= 30;
        hero.regenDelayMs = 350;
        hero.attack = null;
        hero.dodgeBufferMs = 0;
        hero.parryBufferMs = 0;
        hero.recoveryMs = M.max(hero.recoveryMs, 150);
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
        hero.x += (hero.dodgeX * 600 * durationMs) / 1000;
        hero.y += (hero.dodgeY * 600 * durationMs) / 1000;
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
                : 205;
        hero.x += (mx * speed * dtMs) / 1000;
        hero.y += (my * speed * dtMs) / 1000;
        if (length) {
            hero.walk += (dtMs * 11) / 1000;
        }
        // The runtime owns the single short-lived input slot.
        const a = hero.attack;
        // 연계가 열리는 시각에 가장 가까운 틱을 쓴다. 160ms를 200ms까지 미루지 않는다.
        const linkTimeMs = a ? a.timeMs + M.floor(dtMs / 2) : 0;
        const frenzy = hero.weapon === 3 && hero.berserkMs && hero.axeLinkMs && input.attackPressed;
        const link =
            a &&
            (a.heavy
                ? frenzy || (hero.follow && input.heavyPressed && linkTimeMs >= a.weapon.endMs - 30)
                : linkTimeMs >= M.max(a.weapon.startMs + 30, a.weapon.durationMs * (a.hit ? 0.48 : 0.59)));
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
    constrain(hero);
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
        hero.x += M.cos(attack.angle) * step;
        hero.y += M.sin(attack.angle) * step;
        constrain(hero);
        if (attack.heavy && hero.reach === 3) {
            hero.z = M.max(0, ((attack.timeMs - 125) * 6.9) / 1000);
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
    const w = weaponAttack({ ...h, special, shortGrip: grip, chargeMs: charge }, heavy, index);
    const cost = w.cost + (!heavy && h.berserkMs && h.axeLinkMs ? 6 : 0);
    if (h.stamina < cost) {
        h.tiredMs = 500;
        h.chargeMs = 0;
        return;
    }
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
        attack: { timeMs: 0, durationMs: w.durationMs, heavy, angle, hit: false, weapon: w, lastHit: -1 },
    });
    h.stamina -= cost;
    if (heavy || cost) {
        h.regenDelayMs = 440;
    }
    emit(battle, 'swing', h.x, h.y, { heavy });
}
function damageTarget(battle, amount, heavy, move, boss) {
    if (battle.hero.power) {
        amount = M.round((amount * (100 + battle.hero.power)) / 100);
    }
    const damage = M.min(amount, boss.hp);
    boss.hp -= damage;
    boss.hurtMs = battle.hero.air ? 210 : BOSS_HURT_MS;
    battle.damageDealt += damage;
    const h = battle.hero;
    if (h.weapon === 3 && !h.berserkMs) {
        h.rage = M.min(100, h.rage + (heavy ? 25 : 16));
    }
    // Only a resolved contact supplies an impulse. Normalize per impact.
    const impulse = [0.88, 1.13, 0.92, 1.08, 1.18][h.weapon] * (h.weapon === 2 && h.activeGrip ? 0.85 : 1);
    h.contactMs = 160;
    h.contactForce = clamp(impulse * (heavy ? 0.68 : 0.32) + damage / 600, 0, 1);
    const knock = breakPoise(boss, damage * (h.weapon === 4 ? 2 : 1));
    // 강인도가 남은 공격은 이어 간다. 붕괴한 순간에는 예고와 활성 판정, 후속타를 모두 취소한다.
    if (
        boss.hp &&
        (knock || (!boss.reaction && !boss.parried && (boss.state === 'idle' || boss.state === 'recovery')))
    ) {
        const hero = battle.hero;
        const angle = M.atan2(boss.y - hero.y, boss.x - hero.x);
        recoil(
            boss,
            hero,
            angle,
            (knock ? 7.8 : heavy ? 1.75 : 0.85) * impulse,
            knock ? 8.8 * (1 + (impulse - 1) * 0.35) : 0,
        );
        if (knock) {
            boss.parried = false;
            boss.combo = boss.waveRadius = 0;
            boss.attackHit = true;
            boss.state = 'recovery';
            boss.timerMs = boss.durationMs = REACTION_MS[REACTION.knock] + REACTION_MS[REACTION.rise];
            battle.events = battle.events.filter((event) => event.type !== 'warning' && event.type !== 'release');
        }
    }
    emit(battle, 'hit', boss.x, boss.y, {
        damage,
        heavy,
        move,
        weapon: h.weapon,
        contactForce: h.contactForce,
        reaction: boss.reaction,
        poiseBreak: knock,
    });
    if (!boss.hp) {
        Object.assign(boss, reactionState(), { z: 0 });
        if (boss === battle.boss) {
            battle.status = 'won';
            emit(battle, 'victory', boss.x, boss.y);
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
            (slam || slicing) && !hero.hitAir
                ? targets.filter(
                      (boss) =>
                          distance(hero, boss) <
                              (slam ? (hero.reach === 7 ? weaponAttack(hero, true, 7).radius : 136) : 110) &&
                          hero.z <= boss.z + 3.55 &&
                          hero.z + 1.65 >= boss.z,
                  )
                : [];
        if (struck.length) {
            hero.hitAir = true;
            const damage =
                slam && hero.reach === 7
                    ? weaponAttack(hero, true, 7).damage
                    : slam
                      ? 122
                      : hero.air === 3
                        ? 95
                        : hero.air === 6
                          ? 35
                          : 52;
            for (const target of struck) {
                hit(battle, damage, true, -1, target);
            }
        }
        if (land) {
            clearCombo(hero);
            hero.landingMs = slam ? 320 : 140;
            hero.recoveryMs = slam ? LANDING_MS : 60;
            hero.air = hero.vz = 0;
            emit(battle, 'land', hero.x, hero.y);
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
            attack.timeMs >= weapon.startMs && attack.timeMs <= weapon.endMs && attack.lastHit < phase
                ? targets.filter(
                      (boss) =>
                          boss.z < 1.5 + hero.z &&
                          sectorHits(hero, boss, weapon.radius, weapon.halfAngle, attack.angle),
                  )
                : [];
        if (struck.length) {
            attack.lastHit = phase;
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
                struck.some((boss) => distance(hero, boss) >= weapon.radius * 0.68)
            ) {
                hero.tip = 1;
            }
            attack.hit = true;
            for (const target of struck) {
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

function canParry(hero, boss) {
    return hero.parryMs > 0 && M.abs(angleDelta(M.atan2(boss.y - hero.y, boss.x - hero.x), hero.angle)) < 1.65;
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
    boss.attackHit = true;
    boss.parried = true;
    boss.combo = 0;
    boss.state = 'recovery';
    boss.durationMs = PARRY.staggerMs;
    boss.timerMs = PARRY.staggerMs;
    emit(battle, 'parrySuccess', hero.x, hero.y, { pattern: boss.pattern, bossX: boss.x, bossY: boss.y });
}

function updateBoss(battle, dtMs) {
    const boss = battle.boss,
        hero = battle.hero;
    boss.hurtMs = M.max(0, boss.hurtMs - dtMs);
    advanceReaction(boss, dtMs);
    const nextPhase = boss.hp <= boss.maxHp * 0.3 ? 3 : boss.hp <= boss.maxHp * 0.7 ? 2 : 1;
    if (boss.phase !== nextPhase) {
        boss.phase = nextPhase;
        emit(battle, 'phase', boss.x, boss.y, { phase: boss.phase });
    }
    boss.enraged = boss.phase > 1;
    const phase = BOSS_PHASES[boss.phase - 1];
    boss.timerMs = M.max(0, boss.timerMs - dtMs);
    if (boss.reaction >= REACTION.knock) {
        return;
    }
    if (boss.pattern === 'smash' && boss.state === 'windup') {
        const f = clamp((1 - boss.timerMs / boss.durationMs - 0.16) / 0.84, 0, 1);
        boss.z = 3.25 * 4 * f * (1 - f);
        boss.x = boss.originX + (boss.targetX - boss.originX) * f;
        boss.y = boss.originY + (boss.targetY - boss.originY) * f;
        clampToArena(boss);
    } else {
        boss.z = 0;
    }
    if (boss.state === 'idle') {
        const angle = M.atan2(hero.y - boss.y, hero.x - boss.x);
        boss.angle = angle;
        if (!boss.reaction && distance(boss, hero) > 88) {
            const speed = [55, 76, 97][boss.phase - 1];
            boss.x += (M.cos(angle) * speed * dtMs) / 1000;
            boss.y += (M.sin(angle) * speed * dtMs) / 1000;
            clampToArena(boss);
        }
        if (boss.timerMs === 0) {
            beginBossAttack(battle);
        }
    } else if (boss.state === 'windup' && boss.timerMs === 0) {
        boss.state = 'active';
        const attack = BOSS_ATTACKS[boss.pattern];
        boss.durationMs =
            boss.pattern === 'rush' ? M.max(80, M.round((1000 * boss.rushDistance) / attack.speed)) : attack.activeMs;
        boss.timerMs = boss.durationMs;
        emit(battle, 'release', boss.x, boss.y, { pattern: boss.pattern });
    } else if (boss.state === 'active') {
        const attack = BOSS_ATTACKS[boss.pattern];
        if (boss.pattern === 'rush') {
            const progress = 1 - boss.timerMs / boss.durationMs;
            boss.x = boss.originX + (boss.targetX - boss.originX) * progress;
            boss.y = boss.originY + (boss.targetY - boss.originY) * progress;
        } else if (boss.pattern === 'wave') {
            boss.waveRadius = ((boss.durationMs - boss.timerMs) * attack.speed) / 1000;
        }
    } else if (boss.state === 'recovery' && boss.timerMs === 0) {
        boss.state = 'idle';
        boss.parried = false;
        boss.durationMs = phase.idleMs;
        boss.timerMs = boss.durationMs;
    }
}

// Contact tests use the resolved positions of both bodies, including their height.
function resolveBoss(battle, previous) {
    const { boss, hero } = battle;
    const phase = BOSS_PHASES[boss.phase - 1];
    const attack = BOSS_ATTACKS[boss.pattern];
    let struck = false;
    if (boss.pattern === 'cleave') {
        struck = sectorHits(boss, hero, attack.radius, attack.halfAngle, boss.angle);
    } else if (boss.pattern === 'rush') {
        // Sweep in hero-relative space to include the movement of both bodies.
        const old = { x: hero.x + previous.dx, y: hero.y + previous.dy };
        struck = segmentDistance(hero, old, boss) <= attack.radius + hero.radius;
    } else if (boss.pattern === 'wave') {
        const width = hero.radius + attack.radius;
        const oldGap = M.hypot(previous.dx, previous.dy) - previous.waveRadius;
        const gap = distance(boss, hero) - boss.waveRadius;
        struck = M.max(oldGap, gap) >= -width && M.min(oldGap, gap) <= width;
    } else if (boss.pattern === 'smash') {
        struck = M.hypot(hero.x - boss.targetX, hero.y - boss.targetY) <= attack.radius + hero.radius;
    } else if (boss.pattern === 'cross') {
        for (let i = 0; i < 2; i++) {
            const angle = boss.angle + (i * M.PI) / 2;
            const dx = M.cos(angle) * attack.length,
                dy = M.sin(angle) * attack.length;
            if (
                segmentDistance(hero, { x: boss.x - dx, y: boss.y - dy }, { x: boss.x + dx, y: boss.y + dy }) <=
                attack.radius + hero.radius
            ) {
                struck = true;
            }
        }
    }
    const top = { wave: 0.57, cross: 0.85, cleave: 1.45, rush: 2.6, smash: 5 }[boss.pattern];
    if (struck && hero.z > top && !boss.evaded) {
        boss.evaded = true;
        emit(battle, 'airClear', hero.x, hero.y);
    }
    if (struck && hero.z <= top && !boss.attackHit) {
        if (attack.parryable && canParry(hero, boss)) {
            parryBoss(battle);
            return;
        }
        boss.attackHit = hurtHero(battle, attack.damage, boss.pattern);
        if (!boss.attackHit && !boss.evaded && !hero.reaction && hero.dodgeCooldownMs > 0 && hero.invulnerableMs > 0) {
            boss.evaded = true;
            emit(battle, 'evade', hero.x, hero.y, { pattern: boss.pattern });
        }
    }
    if (boss.timerMs === 0) {
        if (boss.combo > 0) {
            boss.combo--;
            beginBossAttack(battle, true);
        } else {
            boss.state = 'recovery';
            boss.durationMs = M.round(attack.recoveryMs * phase.recoveryScale);
            boss.timerMs = boss.durationMs;
        }
    }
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
                  dx: boss.x - hero.x,
                  dy: boss.y - hero.y,
                  waveRadius: boss.waveRadius,
              }
            : null;
    battle.timeMs += dtMs;
    physics.begin(battle);
    updateHero(battle, input, dtMs);
    updateBoss(battle, dtMs);
    physics.advance(battle, dtMs);
    resolveHero(battle);
    if (previous && boss.state === 'active' && battle.status === 'fighting') {
        resolveBoss(battle, previous);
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
    PATTERNS,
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
    segmentDistance,
    hurtHero,
    canParry,
    parryBoss,
    advanceReaction,
    createBattle,
    stepBattle,
};
