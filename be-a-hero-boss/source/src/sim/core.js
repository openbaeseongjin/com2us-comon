// tools/sync-core.mjs가 만든 파일입니다. 전투 규칙은 원본 프로젝트의 core.js에서만 고칩니다.
const module = undefined;
// --- 원본 core.js 시작 ---
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Bearo = api;
})(globalThis, function () {
  'use strict';

  const ARENA = Object.freeze({ width: 1120, height: 760, x: 560, y: 408, radius: 306 });
  // The original three indices are retained for existing replays.
  const PATTERNS = ['cleave', 'rush', 'wave', 'smash', 'cross'];
  const CHALLENGE_REVISION = 3;
  const BOSS_HEALTH = 7200;
  const ATTACKS = Object.freeze({
    light: Object.freeze({ duration: 0.31, start: 0.07, end: 0.23, recovery: 0.4, radius: 83, halfAngle: 0.95, cost: 13, damage: 20 }),
    heavy: Object.freeze({ duration: 0.64, start: 0.28, end: 0.47, recovery: 0.8, radius: 102, halfAngle: 1.1, cost: 27, damage: 43 }),
  });
  const PARRY = Object.freeze({ window: 0.16, recovery: 0.42, cooldown: 0.72, cost: 20, stagger: 1.35 });
  const BOSS_ATTACKS = Object.freeze({
    cleave: Object.freeze({ windup: 0.86, active: 0.18, radius: 153, halfAngle: 1.22, damage: 110, recovery: 0.92, parryable: true }),
    rush: Object.freeze({ windup: 1.05, radius: 43, speed: 820, damage: 125, recovery: 1.0, parryable: true }),
    wave: Object.freeze({ windup: 1.18, active: 1.65, speed: 400, radius: 10, damage: 115, recovery: 1.04, parryable: false }),
    smash: Object.freeze({ windup: 0.9, active: 0.16, radius: 100, damage: 120, recovery: 0.95, parryable: false }),
    cross: Object.freeze({ windup: 1.0, active: 0.18, length: 285, radius: 29, damage: 120, recovery: 1.0, parryable: false }),
  });
  const BOSS_PHASES = [
    { sequence: ['rush', 'cleave', 'smash', 'wave', 'cross'], windup: 1, idle: 0.9, recovery: 1 },
    { sequence: ['cleave', 'wave', 'rush', 'smash', 'cross', 'rush'], windup: 0.9, idle: 0.58, recovery: 0.85 },
    { sequence: ['smash', 'cross', 'cleave', 'rush', 'wave', 'cross'], windup: 0.81, idle: 0.4, recovery: 0.73 },
  ];
  const TAU = Math.PI * 2;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const angleDelta = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

  function clampToArena(body) {
    const dx = body.x - ARENA.x, dy = body.y - ARENA.y;
    const length = Math.hypot(dx, dy);
    const limit = ARENA.radius - body.radius;
    if (length > limit) {
      body.x = ARENA.x + dx / length * limit;
      body.y = ARENA.y + dy / length * limit;
    }
  }

  function createBattle() {
    return {
      status: 'fighting', revision: CHALLENGE_REVISION, time: 0, hitsTaken: 0, parries: 0, damageDealt: 0, nextEvent: 0,
      hero: {
        x: 560, y: 588, radius: 12, hp: 100, maxHp: 100, stamina: 100,
        angle: -Math.PI / 2, attack: null, recovery: 0, regenDelay: 0,
        dodge: 0, dodgeCooldown: 0, dodgeX: 0, dodgeY: -1,
        parry: 0, parryRecovery: 0, parryCooldown: 0, parryBuffer: 0, parryFlash: 0,
        invulnerable: 0, hurt: 0, walk: 0, attackBuffer: null, dodgeBuffer: 0,
      },
      boss: {
        x: 560, y: 300, radius: 33, hp: BOSS_HEALTH, maxHp: BOSS_HEALTH,
        angle: Math.PI / 2, state: 'idle', timer: 1.9, duration: 1.9,
        pattern: 'cleave', turn: 0, enraged: false, phase: 1, combo: 0, attackHit: false, evaded: false, parried: false,
        originX: 560, originY: 300, targetX: 560, targetY: 588,
        rushDistance: 0, waveRadius: 0, hurt: 0,
      },
      events: [],
    };
  }

  function emit(battle, type, x, y, extra = {}) {
    battle.events.push({ id: battle.nextEvent++, type, x, y, ...extra });
  }

  function hurtHero(battle, damage, source) {
    const hero = battle.hero;
    if (battle.status !== 'fighting' || hero.invulnerable > 0) return false;
    hero.hp = Math.max(0, hero.hp - damage);
    hero.invulnerable = 0.85;
    hero.hurt = 0.25;
    battle.hitsTaken++;
    emit(battle, 'hurt', hero.x, hero.y, { damage, source });
    if (hero.hp === 0) {
      battle.status = 'dead';
      hero.attack = null;
      hero.parry = 0;
      emit(battle, 'death', hero.x, hero.y);
    }
    return true;
  }

  function sectorHits(origin, target, radius, halfAngle, angle) {
    const d = distance(origin, target);
    if (d > radius + target.radius) return false;
    if (d <= target.radius) return true;
    const delta = angleDelta(Math.atan2(target.y - origin.y, target.x - origin.x), angle);
    if (Math.abs(delta) <= halfAngle) return true;
    const edge = angle + Math.sign(delta) * halfAngle;
    return segmentDistance(target, origin, {
      x: origin.x + Math.cos(edge) * radius,
      y: origin.y + Math.sin(edge) * radius,
    }) <= target.radius;
  }

  function segmentDistance(point, start, end) {
    const dx = end.x - start.x, dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1) : 0;
    return Math.hypot(point.x - start.x - t * dx, point.y - start.y - t * dy);
  }

  function separateHero(battle) {
    const { hero, boss } = battle;
    if (hero.dodge > 0 || distance(hero, boss) >= hero.radius + boss.radius) return;
    const minimum = hero.radius + boss.radius;
    const angle = distance(hero, boss) > 0.001 ? Math.atan2(hero.y - boss.y, hero.x - boss.x) : hero.angle + Math.PI;
    // When the boss is near a wall, find the nearest free point around its body.
    for (let i = 0; i <= 12; i++) {
      const offset = Math.ceil(i / 2) * Math.PI / 6 * (i % 2 ? 1 : -1);
      const x = boss.x + Math.cos(angle + offset) * minimum;
      const y = boss.y + Math.sin(angle + offset) * minimum;
      if (Math.hypot(x - ARENA.x, y - ARENA.y) <= ARENA.radius - hero.radius) {
        hero.x = x;
        hero.y = y;
        return;
      }
    }
  }

  function beginBossAttack(battle, chained = false) {
    const boss = battle.boss, hero = battle.hero;
    const phase = BOSS_PHASES[boss.phase - 1];
    if (!chained) {
      boss.pattern = phase.sequence[boss.turn % phase.sequence.length];
      if (boss.pattern === 'cleave' && distance(boss, hero) > 190) boss.pattern = 'rush';
      boss.turn++;
      boss.combo = boss.phase === 1 ? 0 : boss.pattern === 'smash' ? boss.phase - 1 :
        boss.phase === 3 && (boss.pattern === 'cleave' || boss.pattern === 'rush') ? 1 : 0;
    }
    boss.state = 'windup';
    boss.duration = BOSS_ATTACKS[boss.pattern].windup * phase.windup;
    // Follow-up attacks get their own fixed warning and target.
    if (chained) boss.duration = Math.max(0.65, boss.duration * 0.9);
    boss.timer = boss.duration;
    boss.angle = Math.atan2(hero.y - boss.y, hero.x - boss.x);
    boss.originX = boss.x;
    boss.originY = boss.y;
    const endpoint = { x: boss.x + Math.cos(boss.angle) * 440, y: boss.y + Math.sin(boss.angle) * 440, radius: boss.radius };
    clampToArena(endpoint);
    boss.targetX = boss.pattern === 'smash' ? hero.x : endpoint.x;
    boss.targetY = boss.pattern === 'smash' ? hero.y : endpoint.y;
    boss.rushDistance = distance(boss, endpoint);
    boss.waveRadius = 0;
    boss.attackHit = false;
    boss.evaded = false;
    boss.parried = false;
    emit(battle, 'warning', boss.x, boss.y, { pattern: boss.pattern, combo: boss.combo, parryable: BOSS_ATTACKS[boss.pattern].parryable });
  }

  function updateHero(battle, input, dt) {
    const hero = battle.hero;
    hero.invulnerable = Math.max(0, hero.invulnerable - dt);
    hero.hurt = Math.max(0, hero.hurt - dt);
    hero.recovery = Math.max(0, hero.recovery - dt);
    hero.dodgeCooldown = Math.max(0, hero.dodgeCooldown - dt);
    hero.parry = Math.max(0, hero.parry - dt);
    hero.parryRecovery = Math.max(0, hero.parryRecovery - dt);
    hero.parryCooldown = Math.max(0, hero.parryCooldown - dt);
    hero.parryFlash = Math.max(0, hero.parryFlash - dt);
    hero.regenDelay = Math.max(0, hero.regenDelay - dt);
    if (hero.regenDelay === 0) hero.stamina = Math.min(100, hero.stamina + 29 * dt);
    const rawX = Number(input.moveX) || 0, rawY = Number(input.moveY) || 0;
    const length = Math.hypot(rawX, rawY);
    const mx = length ? rawX / length : 0, my = length ? rawY / length : 0;
    const aimAngle = Number.isFinite(input.aimX) && Number.isFinite(input.aimY) ?
      Math.atan2(input.aimY - hero.y, input.aimX - hero.x) : hero.angle;
    if (!hero.attack && hero.dodge <= 0) hero.angle = aimAngle;
    hero.dodgeBuffer = Math.max(0, hero.dodgeBuffer - dt);
    if (input.dodge) hero.dodgeBuffer = 0.15;
    hero.parryBuffer = Math.max(0, hero.parryBuffer - dt);
    if (input.parryPressed) hero.parryBuffer = 0.1;
    if (hero.attackBuffer) {
      hero.attackBuffer.time -= dt;
      if (hero.attackBuffer.time <= 0) hero.attackBuffer = null;
    }
    if (input.attackPressed || input.heavyPressed) {
      hero.attackBuffer = { heavy: Boolean(input.heavyPressed), time: 0.16 };
    }
    const committed = hero.attack?.heavy && hero.attack.time < ATTACKS.heavy.start;
    const canDefend = !committed && hero.dodge <= 0 && hero.parryRecovery <= 0;
    if (hero.dodgeBuffer > 0 && canDefend && hero.dodgeCooldown <= 0 && hero.stamina >= 30) {
      hero.dodge = 0.22;
      hero.dodgeCooldown = 0.48;
      hero.invulnerable = Math.max(hero.invulnerable, 0.27);
      hero.dodgeX = length ? mx : Math.cos(aimAngle);
      hero.dodgeY = length ? my : Math.sin(aimAngle);
      hero.angle = Math.atan2(hero.dodgeY, hero.dodgeX);
      hero.stamina -= 30;
      hero.regenDelay = 0.35;
      hero.attack = null;
      hero.attackBuffer = null;
      hero.dodgeBuffer = 0;
      hero.parryBuffer = 0;
      hero.recovery = Math.max(hero.recovery, 0.15);
      emit(battle, 'dodge', hero.x, hero.y);
    } else if (hero.parryBuffer > 0 && canDefend && hero.parryCooldown <= 0 && hero.invulnerable <= 0 && hero.stamina >= PARRY.cost) {
      hero.parry = PARRY.window;
      hero.parryRecovery = PARRY.recovery;
      hero.parryCooldown = PARRY.cooldown;
      hero.parryBuffer = 0;
      hero.stamina -= PARRY.cost;
      hero.regenDelay = 0.35;
      hero.angle = aimAngle;
      hero.attack = null;
      hero.attackBuffer = null;
      hero.dodgeBuffer = 0;
      emit(battle, 'parry', hero.x, hero.y);
    }
    if (hero.dodge > 0) {
      const duration = Math.min(dt, hero.dodge);
      hero.x += hero.dodgeX * 600 * duration;
      hero.y += hero.dodgeY * 600 * duration;
      hero.dodge = Math.max(0, hero.dodge - dt);
    } else {
      const speed = hero.parryRecovery > 0 ? 95 : hero.attack ? (hero.attack.heavy ? 90 : 135) : 205;
      hero.x += mx * speed * dt;
      hero.y += my * speed * dt;
      if (length) hero.walk += dt * 11;
      const heavy = hero.attackBuffer ? hero.attackBuffer.heavy : Boolean(input.heavy);
      const weapon = heavy ? ATTACKS.heavy : ATTACKS.light;
      const attackRequested = hero.attackBuffer || input.attack || input.heavy;
      if (attackRequested && !hero.attack && hero.parryRecovery === 0 && hero.recovery === 0 && hero.stamina >= weapon.cost) {
        hero.angle = aimAngle;
        hero.attack = { time: 0, duration: weapon.duration, heavy, angle: hero.angle, hit: false };
        hero.attackBuffer = null;
        hero.stamina -= weapon.cost;
        hero.regenDelay = 0.38;
        hero.recovery = weapon.recovery;
        emit(battle, 'swing', hero.x, hero.y, { heavy });
      }
    }
    clampToArena(hero);
    separateHero(battle);
    if (hero.attack) {
      const attack = hero.attack;
      const weapon = attack.heavy ? ATTACKS.heavy : ATTACKS.light;
      attack.time += dt;
      if (!attack.hit && attack.time >= weapon.start && attack.time <= weapon.end &&
          sectorHits(hero, battle.boss, weapon.radius, weapon.halfAngle, attack.angle)) {
        attack.hit = true;
        const dealt = Math.min(weapon.damage, battle.boss.hp);
        battle.boss.hp -= dealt;
        battle.boss.hurt = 0.16;
        battle.damageDealt += dealt;
        emit(battle, 'hit', battle.boss.x, battle.boss.y, { damage: dealt, heavy: attack.heavy });
        if (battle.boss.hp === 0) {
          battle.status = 'won';
          emit(battle, 'victory', battle.boss.x, battle.boss.y);
        }
      }
      if (attack.time >= attack.duration) hero.attack = null;
    }
  }

  function parryBoss(battle) {
    const { hero, boss } = battle;
    hero.parry = 0;
    hero.parryRecovery = 0;
    hero.recovery = 0;
    hero.parryFlash = 0.35;
    hero.regenDelay = Math.min(hero.regenDelay, 0.12);
    battle.parries++;
    boss.attackHit = true;
    boss.parried = true;
    boss.combo = 0;
    boss.state = 'recovery';
    boss.duration = PARRY.stagger;
    boss.timer = PARRY.stagger;
    emit(battle, 'parrySuccess', hero.x, hero.y, { pattern: boss.pattern, bossX: boss.x, bossY: boss.y });
  }

  function updateBoss(battle, dt) {
    const boss = battle.boss, hero = battle.hero;
    boss.hurt = Math.max(0, boss.hurt - dt);
    const nextPhase = boss.hp <= boss.maxHp * 0.3 ? 3 : boss.hp <= boss.maxHp * 0.7 ? 2 : 1;
    if (boss.phase !== nextPhase) {
      boss.phase = nextPhase;
      emit(battle, 'phase', boss.x, boss.y, { phase: boss.phase });
    }
    boss.enraged = boss.phase > 1;
    const phase = BOSS_PHASES[boss.phase - 1];
    boss.timer = Math.max(0, boss.timer - dt);
    if (boss.state === 'idle') {
      const angle = Math.atan2(hero.y - boss.y, hero.x - boss.x);
      boss.angle = angle;
      if (distance(boss, hero) > 88) {
        const speed = [55, 76, 97][boss.phase - 1];
        boss.x += Math.cos(angle) * speed * dt;
        boss.y += Math.sin(angle) * speed * dt;
        clampToArena(boss);
      }
      if (boss.timer === 0) beginBossAttack(battle);
    } else if (boss.state === 'windup' && boss.timer === 0) {
      boss.state = 'active';
      const attack = BOSS_ATTACKS[boss.pattern];
      boss.duration = boss.pattern === 'rush' ? Math.max(0.08, boss.rushDistance / attack.speed) : attack.active;
      boss.timer = boss.duration;
      emit(battle, 'release', boss.x, boss.y, { pattern: boss.pattern });
    } else if (boss.state === 'active') {
      const attack = BOSS_ATTACKS[boss.pattern];
      let struck = false;
      if (boss.pattern === 'cleave') {
        struck = sectorHits(boss, hero, attack.radius, attack.halfAngle, boss.angle);
      } else if (boss.pattern === 'rush') {
        const progress = 1 - boss.timer / boss.duration;
        const old = { x: boss.x, y: boss.y };
        boss.x = boss.originX + (boss.targetX - boss.originX) * progress;
        boss.y = boss.originY + (boss.targetY - boss.originY) * progress;
        // Sweep along the movement segment so a dash cannot tunnel through the hero.
        struck = segmentDistance(hero, old, boss) <= attack.radius + hero.radius;
      } else if (boss.pattern === 'wave') {
        const oldRadius = boss.waveRadius;
        boss.waveRadius = (boss.duration - boss.timer) * attack.speed;
        const d = distance(boss, hero);
        struck = d + hero.radius >= oldRadius - attack.radius && d - hero.radius <= boss.waveRadius + attack.radius;
      } else if (boss.pattern === 'smash') {
        struck = Math.hypot(hero.x - boss.targetX, hero.y - boss.targetY) <= attack.radius + hero.radius;
      } else if (boss.pattern === 'cross') {
        for (let i = 0; i < 2; i++) {
          const angle = boss.angle + i * Math.PI / 2;
          const dx = Math.cos(angle) * attack.length, dy = Math.sin(angle) * attack.length;
          if (segmentDistance(hero, { x: boss.x - dx, y: boss.y - dy }, { x: boss.x + dx, y: boss.y + dy }) <= attack.radius + hero.radius) struck = true;
        }
      }
      if (struck && !boss.attackHit) {
        if (attack.parryable && hero.parry > 0) {
          parryBoss(battle);
          return;
        }
        boss.attackHit = hurtHero(battle, attack.damage, boss.pattern);
        if (!boss.attackHit && !boss.evaded && hero.dodgeCooldown > 0 && hero.invulnerable > 0) {
          boss.evaded = true;
          emit(battle, 'evade', hero.x, hero.y, { pattern: boss.pattern });
        }
      }
      if (boss.timer === 0) {
        if (boss.combo > 0) {
          boss.combo--;
          beginBossAttack(battle, true);
        } else {
          boss.state = 'recovery';
          boss.duration = attack.recovery * phase.recovery;
          boss.timer = boss.duration;
        }
      }
    } else if (boss.state === 'recovery' && boss.timer === 0) {
      boss.state = 'idle';
      boss.parried = false;
      boss.duration = phase.idle;
      boss.timer = boss.duration;
    }
  }

  function stepBattle(battle, input = {}, dt = 1 / 120) {
    battle.events = [];
    if (battle.status !== 'fighting') return battle;
    dt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    battle.time += dt;
    updateHero(battle, input, dt);
    if (battle.status === 'fighting') {
      updateBoss(battle, dt);
      separateHero(battle);
    }
    return battle;
  }

  // Compact visual snapshots keep the full run without saving executable code.
  function snapshot(battle) {
    const p = battle.hero, b = battle.boss, a = p.attack;
    const q = v => Math.round(v * 100) / 100;
    return [q(battle.time), q(p.x), q(p.y), q(p.angle), p.hp, q(p.stamina), q(p.dodge), q(p.hurt),
      a ? q(a.time) : -1, a ? Number(a.heavy) : 0, a ? q(a.angle) : 0,
      q(b.x), q(b.y), b.hp, q(b.angle), ['idle','windup','active','recovery'].indexOf(b.state),
      PATTERNS.indexOf(b.pattern), q(b.timer), q(b.duration), q(b.originX), q(b.originY),
      q(b.targetX), q(b.targetY), q(b.waveRadius), Number(b.enraged), q(b.hurt), battle.hitsTaken,
      b.phase, b.combo, b.maxHp, q(p.invulnerable), q(p.dodgeX), q(p.dodgeY),
      q(p.parry), q(p.parryRecovery), q(p.parryCooldown), q(p.parryFlash), Number(b.parried), battle.parries, battle.revision];
  }

  function fromSnapshot(frame) {
    const battle = createBattle(), p = battle.hero, b = battle.boss;
    battle.time=frame[0]; p.x=frame[1]; p.y=frame[2]; p.angle=frame[3]; p.hp=frame[4]; p.stamina=frame[5];
    p.dodge=frame[6]; p.hurt=frame[7];
    p.attack=frame[8]>=0 ? {time:frame[8],heavy:Boolean(frame[9]),angle:frame[10],duration:frame[9]?0.64:0.31} : null;
    b.x=frame[11]; b.y=frame[12]; b.hp=frame[13]; b.angle=frame[14];
    b.state=['idle','windup','active','recovery'][frame[15]];
    b.pattern=PATTERNS[frame[16]]; b.timer=frame[17]; b.duration=frame[18];
    b.originX=frame[19]; b.originY=frame[20]; b.targetX=frame[21]; b.targetY=frame[22];
    b.waveRadius=frame[23]; b.enraged=Boolean(frame[24]); b.hurt=frame[25]; battle.hitsTaken=frame[26];
    b.phase=frame[27] ?? (b.enraged ? 2 : 1); b.combo=frame[28] ?? 0; b.maxHp=frame[29] ?? 840;
    p.invulnerable=frame[30] ?? p.dodge; p.dodgeX=frame[31] ?? Math.cos(p.angle); p.dodgeY=frame[32] ?? Math.sin(p.angle);
    p.parry=frame[33] ?? 0; p.parryRecovery=frame[34] ?? 0; p.parryCooldown=frame[35] ?? 0; p.parryFlash=frame[36] ?? 0;
    b.parried=Boolean(frame[37]); battle.parries=frame[38] ?? 0;
    battle.revision=frame[39] ?? (Number.isFinite(frame[29]) ? 2 : 1);
    battle.status=b.hp<=0?'won':p.hp<=0?'dead':'fighting';
    return battle;
  }

  // A balance revision is a new prototype challenge. A clear remains final
  // within that challenge, and its complete replay can be kept in the archive.
  function createProfile() {
    return { version: 1, challengeVersion: CHALLENGE_REVISION, testRound: 1, nickname: '', graves: [], champion: null, archivedChampions: [] };
  }

  function championRevision(champion, fallback) {
    if (Number.isInteger(champion.challengeVersion)) return champion.challengeVersion;
    if (Number.isInteger(fallback)) return fallback;
    const frame = champion.frames?.[0];
    // The current snapshot explicitly stores its combat revision; older frames
    // can be identified by the maximum HP field added in revision 2.
    return Number.isInteger(frame?.[39]) ? frame[39] : Number.isFinite(frame?.[29]) ? 2 : 1;
  }

  function prepareProfile(stored) {
    const round = Number.isInteger(stored.testRound) && stored.testRound > 0 ? stored.testRound : 1;
    const revision = stored.challengeVersion ?? (stored.champion ? championRevision(stored.champion) : CHALLENGE_REVISION);
    const profile = {
      ...createProfile(), ...stored, challengeVersion: revision, testRound: round,
      archivedChampions: Array.isArray(stored.archivedChampions) ? stored.archivedChampions : [],
    };
    if (profile.champion) {
      profile.champion = { ...profile.champion, challengeVersion: championRevision(profile.champion, revision), testRound: profile.champion.testRound ?? round };
      if (profile.champion.challengeVersion < CHALLENGE_REVISION) return archiveChampion(profile, CHALLENGE_REVISION);
    }
    if (profile.challengeVersion < CHALLENGE_REVISION) {
      profile.challengeVersion = CHALLENGE_REVISION;
      profile.testRound = 1;
    }
    return profile;
  }

  function archiveChampion(profile, nextRevision = profile.challengeVersion) {
    if (!profile.champion) return profile;
    const champion = {
      ...profile.champion,
      challengeVersion: championRevision(profile.champion, profile.challengeVersion),
      testRound: profile.champion.testRound ?? profile.testRound,
    };
    return {
      ...profile,
      challengeVersion: nextRevision,
      testRound: nextRevision !== profile.challengeVersion ? 1 : profile.testRound + 1,
      archivedChampions: [...profile.archivedChampions, champion],
      champion: null,
    };
  }

  return { ARENA, PATTERNS, ATTACKS, PARRY, BOSS_ATTACKS, BOSS_HEALTH, CHALLENGE_REVISION, TAU, createBattle, stepBattle, hurtHero, sectorHits, clampToArena, snapshot, fromSnapshot, angleDelta, createProfile, prepareProfile, archiveChampion };
});
// --- 원본 core.js 끝 ---
export const { ARENA, PATTERNS, ATTACKS, PARRY, BOSS_ATTACKS, BOSS_HEALTH, createBattle, stepBattle } = globalThis.Bearo;
