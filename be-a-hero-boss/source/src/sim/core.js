// 보스전의 공격, 패링, 회피와 피해 판정을 계산합니다.
const module = undefined;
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
  const REACTION = Object.freeze({ none: 0, hit: 1, knock: 2, rise: 3 });
  const REACTION_SECONDS = Object.freeze([0, 0.3, 0.85, 1]);
  const HERO_POISE = 20;
  const BOSS_POISE = 100;
  // name, time, contact, end, range, arc, effort, damage, displacement
  const SMASH = [
    ['내려베기', 0.52, 0.17, 0.31, 108, 0.9, 16, 62, 36],
    ['전진 찌르기', 0.42, 0.085, 0.27, 121, 0.55, 16, 66, 92],
    ['회전 베기', 0.55, 0.12, 0.43, 136, Math.PI, 22, 88, 42],
    ['올려베기', 0.395, 0.105, 0.3, 117, 1.18, 21, 81, 64],
    ['대검 풀스윙', 0.94, 0.405, 0.72, 166, 2.56, 36, 224, 81],
    ['관통 베기', 0.475, 0.045, 0.305, 90, 1.16, 19, 108, 182],
    ['역회전 베기', 0.61, 0.11, 0.465, 152, Math.PI, 21, 116, 58],
  ].map(([name, duration, start, end, radius, halfAngle, cost, damage, step]) => ({
    name,
    duration,
    start,
    end,
    radius,
    halfAngle,
    cost,
    damage,
    step,
  }));
  const ATTACKS = Object.freeze({
    light: Object.freeze({ duration: 0.31, start: 0.07, end: 0.23, radius: 83, halfAngle: 0.95, cost: 0, damage: 20, step: 25 }),
    heavy: SMASH[0],
  });
  const PARRY = Object.freeze({ window: 0.16, recovery: 0.42, cooldown: 0.72, cost: 20, stagger: 1.35 });
  const BOSS_ATTACKS = Object.freeze({
    cleave: Object.freeze({
      windup: 0.86,
      active: 0.18,
      radius: 153,
      halfAngle: 1.22,
      damage: 20,
      recovery: 0.92,
      parryable: true,
    }),
    rush: Object.freeze({ windup: 1.05, radius: 43, speed: 820, damage: 40, recovery: 1.0, parryable: true }),
    wave: Object.freeze({ windup: 1.18, active: 1.65, speed: 400, radius: 10, damage: 20, recovery: 1.04, parryable: false }),
    smash: Object.freeze({ windup: 0.9, active: 0.16, radius: 100, damage: 40, recovery: 0.95, parryable: false }),
    cross: Object.freeze({ windup: 1.0, active: 0.18, length: 285, radius: 29, damage: 20, recovery: 1.0, parryable: false }),
  });
  const BOSS_PHASES = [
    { sequence: ['wave', 'cleave', 'smash', 'rush', 'wave', 'cross'], windup: 1, idle: 0.9, recovery: 1 },
    { sequence: ['cleave', 'wave', 'rush', 'smash', 'cross', 'rush'], windup: 0.9, idle: 0.58, recovery: 0.85 },
    { sequence: ['smash', 'cross', 'cleave', 'rush', 'wave', 'cross'], windup: 0.81, idle: 0.4, recovery: 0.73 },
  ];
  const TAU = Math.PI * 2;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const angleDelta = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

  function clampToArena(body) {
    const dx = body.x - ARENA.x,
      dy = body.y - ARENA.y;
    const length = Math.hypot(dx, dy);
    const limit = ARENA.radius - body.radius;
    if (length > limit) {
      body.x = ARENA.x + (dx / length) * limit;
      body.y = ARENA.y + (dy / length) * limit;
    }
  }

  function reactionState() {
    return { reaction: REACTION.none, reactionTime: 0, pushX: 0, pushY: 0, pushZ: 0 };
  }

  function createBattle() {
    return {
      status: 'fighting',
      variant: 1,
      revision: CHALLENGE_REVISION,
      time: 0,
      hitsTaken: 0,
      parries: 0,
      damageDealt: 0,
      nextEvent: 0,
      hero: {
        ...reactionState(),
        poise: HERO_POISE,
        maxPoise: HERO_POISE,
        z: 0,
        vz: 0,
        air: 0,
        landing: 0,
        chain: 0,
        reach: 0,
        follow: 0,
        gravity: 30,
        moveTime: 0,
        hitAir: false,
        tired: 0,
        chainTime: 0,
        vx: 0,
        vy: 0,
        x: 560,
        y: 588,
        radius: 12,
        hp: 100,
        maxHp: 100,
        stamina: 100,
        angle: -Math.PI / 2,
        attack: null,
        recovery: 0,
        regenDelay: 0,
        dodge: 0,
        dodgeCooldown: 0,
        dodgeX: 0,
        dodgeY: -1,
        parry: 0,
        parryRecovery: 0,
        parryCooldown: 0,
        parryBuffer: 0,
        parryFlash: 0,
        invulnerable: 0,
        hurt: 0,
        walk: 0,
        attackBuffer: null,
        dodgeBuffer: 0,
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
        angle: Math.PI / 2,
        state: 'idle',
        timer: 1.9,
        duration: 1.9,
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
        hurt: 0,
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
    target.reactionTime = 0;
    target.pushX = Math.cos(angle) * speed;
    target.pushY = Math.sin(angle) * speed;
    target.pushZ = lift;
    target.angle = Math.atan2(attacker.y - target.y, attacker.x - target.x);
  }

  function advanceReaction(body, dt) {
    if (!body.reaction) return;
    body.reactionTime += dt;
    if (body.reactionTime + 1e-8 < REACTION_SECONDS[body.reaction]) return;
    if (body.reaction === REACTION.knock && body.z > 0) return;
    const next = body.reaction === REACTION.knock ? REACTION.rise : REACTION.none;
    if (body.reaction === REACTION.rise) body.poise = body.maxPoise;
    Object.assign(body, reactionState(), { reaction: next });
  }

  // 체력에서 실제로 빠진 만큼만 누적한다. 넘어진 동안의 추가타는 다음 붕괴에 이월하지 않는다.
  function breakPoise(body, damage) {
    if (body.reaction >= REACTION.knock) return false;
    body.poise = Math.max(0, body.poise - damage);
    return body.poise === 0 && body.hp > 0;
  }

  function hurtHero(battle, amount, source) {
    const hero = battle.hero;
    if (battle.status !== 'fighting' || hero.invulnerable > 0 || hero.reaction) return false;
    const damage = Math.min(hero.hp, amount);
    hero.hp -= damage;
    const knock = breakPoise(hero, damage);
    hero.hurt = 0.25;
    clearCombo(hero);
    hero.attack = null;
    hero.air = hero.vz = hero.parry = hero.parryFlash = hero.recovery = 0;
    hero.dodgeBuffer = hero.parryBuffer = hero.parryRecovery = hero.landing = 0;
    battle.hitsTaken++;
    if (hero.hp > 0) {
      const boss = battle.boss;
      const angle = source === 'rush' ? boss.angle : Math.atan2(hero.y - boss.y, hero.x - boss.x);
      recoil(hero, boss, angle, knock ? 9.8 : 2.8, knock ? 10.5 : 0);
      // 기상 후에도 첫 입력을 받을 시간을 남긴다.
      hero.invulnerable = knock ? REACTION_SECONDS[REACTION.knock] + REACTION_SECONDS[REACTION.rise] + 0.25 : 0.7;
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
    if (d > radius + target.radius) return false;
    if (d <= target.radius) return true;
    const delta = angleDelta(Math.atan2(target.y - origin.y, target.x - origin.x), angle);
    if (Math.abs(delta) <= halfAngle) return true;
    const edge = angle + Math.sign(delta) * halfAngle;
    return (
      segmentDistance(target, origin, {
        x: origin.x + Math.cos(edge) * radius,
        y: origin.y + Math.sin(edge) * radius,
      }) <= target.radius
    );
  }

  function segmentDistance(point, start, end) {
    const dx = end.x - start.x,
      dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1) : 0;
    return Math.hypot(point.x - start.x - t * dx, point.y - start.y - t * dy);
  }

  function beginBossAttack(battle, chained = false) {
    const boss = battle.boss,
      hero = battle.hero;
    const phase = BOSS_PHASES[boss.phase - 1];
    if (!chained) {
      boss.pattern = phase.sequence[boss.turn % phase.sequence.length];
      if (boss.pattern === 'cleave' && distance(boss, hero) > 190) boss.pattern = 'rush';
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
    if (boss.reaction === REACTION.hit) Object.assign(boss, reactionState());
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
    emit(battle, 'warning', boss.x, boss.y, {
      pattern: boss.pattern,
      combo: boss.combo,
      parryable: BOSS_ATTACKS[boss.pattern].parryable,
    });
  }

  function clearCombo(hero) {
    hero.chain = hero.follow = hero.chainTime = 0;
  }

  // Air states shared with HeroView: jump (1), slam (2), dash (3),
  // launcher (4), follow-up window (5), slash (6). Height uses metres.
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
    advanceReaction(hero, dt);
    if (hero.reaction) return;
    const rawX = Number(input.moveX) || 0,
      rawY = Number(input.moveY) || 0;
    const length = Math.hypot(rawX, rawY);
    const mx = length ? rawX / length : 0,
      my = length ? rawY / length : 0;
    const aimAngle =
      Number.isFinite(input.aimX) && Number.isFinite(input.aimY)
        ? Math.atan2(input.aimY - hero.y, input.aimX - hero.x)
        : hero.angle;
    if (!hero.attack && hero.dodge <= 0) hero.angle = aimAngle;
    hero.landing = Math.max(0, hero.landing - dt);
    hero.tired = Math.max(0, hero.tired - dt);
    hero.chainTime = Math.max(0, hero.chainTime - dt);
    if (!hero.chainTime) clearCombo(hero);
    const pressed = !!(input.attackPressed || input.heavyPressed);
    const retreat = hero.attack && mx * Math.cos(hero.attack.angle) + my * Math.sin(hero.attack.angle) < -0.25;
    if (retreat && !hero.attack.heavy) hero.attack.brake = true;
    if (
      input.jump &&
      !hero.air &&
      hero.z <= 0 &&
      !hero.dodge &&
      !hero.attack?.heavy &&
      hero.recovery < 0.32 &&
      hero.stamina >= 12
    ) {
      clearCombo(hero);
      hero.attack = null;
      hero.parry = 0;
      hero.parryBuffer = 0;
      hero.dodgeBuffer = 0;
      hero.stamina -= 12;
      hero.regenDelay = 0.22;
      hero.vz = 13.2;
      hero.air = 1;
      hero.vx = mx * 250;
      hero.vy = my * 250;
      hero.moveTime = 0;
      emit(battle, 'jump', hero.x, hero.y);
    }
    if (hero.air) {
      hero.moveTime += dt;
      if (hero.air === 1 || hero.air === 5) {
        hero.angle = aimAngle;
        hero.vx += (mx * 245 - hero.vx) * dt * 5;
        hero.vy += (my * 245 - hero.vy) * dt * 5;
        const extra = hero.follow === 7;
        if (pressed && (!extra || input.heavyPressed)) {
          if (extra && hero.stamina < 21) hero.tired = 0.45;
          else {
            if (extra) {
              hero.stamina -= 21;
              hero.regenDelay = 0.38;
              hero.follow = 0;
              hero.reach = 7;
            }
            const kind = hero.air === 5 ? 2 : input.heavyPressed ? (battle.variant || 1) + 1 : 6;
            hero.air = kind;
            hero.moveTime = 0;
            hero.angle = aimAngle;
            const vx = Math.cos(aimAngle),
              vy = Math.sin(aimAngle);
            if (kind === 2) {
              hero.vz = -Math.max(8, hero.z * 6);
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
      if (hero.air === 3 && hero.moveTime > 0.27) {
        const decay = Math.exp(-19.5 * dt);
        hero.vx *= decay;
        hero.vy *= decay;
      }
      hero.x += hero.vx * dt;
      hero.y += hero.vy * dt;
      clampToArena(hero);
      hero.gravity = hero.air === 3 && hero.moveTime < 0.24 ? 6 : 30;
      return;
    }
    hero.dodgeBuffer = Math.max(0, hero.dodgeBuffer - dt);
    if (input.dodge) hero.dodgeBuffer = 0.15;
    hero.parryBuffer = Math.max(0, hero.parryBuffer - dt);
    if (input.parryPressed) hero.parryBuffer = 0.1;
    const committed = hero.attack?.heavy && (hero.reach === 3 || hero.attack.time < SMASH[hero.reach].end);
    const canDefend = !committed && hero.dodge <= 0 && hero.parryRecovery <= 0;
    if (hero.dodgeBuffer > 0 && canDefend && hero.dodgeCooldown <= 0 && hero.stamina >= 30) {
      clearCombo(hero);
      hero.dodge = 0.22;
      hero.dodgeCooldown = 0.48;
      hero.invulnerable = Math.max(hero.invulnerable, 0.27);
      hero.dodgeX = length ? mx : Math.cos(aimAngle);
      hero.dodgeY = length ? my : Math.sin(aimAngle);
      hero.angle = Math.atan2(hero.dodgeY, hero.dodgeX);
      hero.stamina -= 30;
      hero.regenDelay = 0.35;
      hero.attack = null;
      hero.dodgeBuffer = 0;
      hero.parryBuffer = 0;
      hero.recovery = Math.max(hero.recovery, 0.15);
      emit(battle, 'dodge', hero.x, hero.y);
    } else if (
      hero.parryBuffer > 0 &&
      canDefend &&
      hero.parryCooldown <= 0 &&
      hero.invulnerable <= 0 &&
      hero.stamina >= PARRY.cost
    ) {
      clearCombo(hero);
      hero.parry = PARRY.window;
      hero.parryRecovery = PARRY.recovery;
      hero.parryCooldown = PARRY.cooldown;
      hero.parryBuffer = 0;
      hero.stamina -= PARRY.cost;
      hero.regenDelay = 0.35;
      hero.angle = aimAngle;
      hero.attack = null;
      hero.dodgeBuffer = 0;
      emit(battle, 'parry', hero.x, hero.y);
    }
    if (hero.dodge > 0) {
      const duration = Math.min(dt, hero.dodge);
      hero.x += hero.dodgeX * 600 * duration;
      hero.y += hero.dodgeY * 600 * duration;
      hero.dodge = Math.max(0, hero.dodge - dt);
    } else {
      const speed = hero.attack?.brake ? 205 : hero.parryRecovery > 0 ? 95 : hero.attack ? (hero.attack.heavy ? 90 : 135) : 205;
      hero.x += mx * speed * dt;
      hero.y += my * speed * dt;
      if (length) hero.walk += dt * 11;
      // The runtime owns the single short-lived input slot.
      const a = hero.attack;
      // 연계가 열리는 시각에 가장 가까운 틱을 쓴다. 160ms를 200ms까지 미루지 않는다.
      const linkTime = a ? a.time + dt / 2 : 0;
      const link =
        a &&
        (a.heavy
          ? hero.follow && input.heavyPressed && linkTime >= SMASH[hero.reach].end - 0.045
          : linkTime >= (a.hit ? 0.115 : 0.16));
      if (
        pressed &&
        !input.jump &&
        !input.dodge &&
        !input.parryPressed &&
        hero.parryRecovery === 0 &&
        ((!a && hero.recovery === 0) || link)
      ) {
        const heavy = !!input.heavyPressed;
        const index = heavy ? hero.follow || hero.chain : 0;
        const weapon = heavy ? SMASH[index] : ATTACKS.light;
        if (hero.stamina < weapon.cost) {
          hero.tired = 0.5;
        } else {
          hero.angle = aimAngle;
          hero.chain = heavy ? 0 : (hero.chain % 4) + 1;
          hero.follow = heavy && [1, 2].includes(index) ? index + 4 : 0;
          hero.chainTime = weapon.duration + 0.72;
          hero.reach = index;
          hero.attack = { time: 0, duration: weapon.duration, heavy, angle: aimAngle, hit: false };
          hero.stamina -= weapon.cost;
          if (heavy) hero.regenDelay = 0.44;
          hero.recovery = weapon.duration;
          emit(battle, 'swing', hero.x, hero.y, { heavy });
        }
      }
    }
    clampToArena(hero);
    if (hero.attack) {
      const attack = hero.attack;
      const weapon = attack.heavy ? SMASH[hero.reach] : ATTACKS.light;
      const curve = (t) => {
        const p = clamp((t - weapon.start * 0.36) / (weapon.end - weapon.start * 0.36), 0, 1);
        return p * p * (3 - 2 * p);
      };
      const prev = curve(attack.time);
      attack.time += dt;
      const step = (attack.brake ? 0 : weapon.step) * (curve(attack.time) - prev);
      hero.x += Math.cos(attack.angle) * step;
      hero.y += Math.sin(attack.angle) * step;
      clampToArena(hero);
      if (attack.heavy && hero.reach === 3) hero.z = Math.max(0, (attack.time - 0.125) * 6.9);
    }
  }

  function damageBoss(battle, amount, heavy, move) {
    const boss = battle.boss;
    const damage = Math.min(amount, boss.hp);
    boss.hp -= damage;
    boss.hurt = battle.hero.air ? 0.21 : 0.16;
    battle.damageDealt += damage;
    const knock = breakPoise(boss, damage);
    // 강인도가 남은 공격은 이어 간다. 붕괴한 순간에는 예고와 활성 판정, 후속타를 모두 취소한다.
    if (boss.hp && (knock || (!boss.reaction && !boss.parried && (boss.state === 'idle' || boss.state === 'recovery')))) {
      const hero = battle.hero;
      const angle = Math.atan2(boss.y - hero.y, boss.x - hero.x);
      recoil(boss, hero, angle, knock ? 7.8 : heavy ? 1.75 : 0.85, knock ? 8.8 : 0);
      if (knock) {
        boss.parried = false;
        boss.combo = boss.waveRadius = 0;
        boss.attackHit = true;
        boss.state = 'recovery';
        boss.timer = boss.duration = REACTION_SECONDS[REACTION.knock] + REACTION_SECONDS[REACTION.rise];
        battle.events = battle.events.filter((event) => event.type !== 'warning' && event.type !== 'release');
      }
    }
    emit(battle, 'hit', boss.x, boss.y, { damage, heavy, move, reaction: boss.reaction, poiseBreak: knock });
    if (!boss.hp) {
      Object.assign(boss, reactionState(), { z: 0 });
      battle.status = 'won';
      emit(battle, 'victory', boss.x, boss.y);
    }
  }

  function resolveHero(battle) {
    const { hero, boss } = battle;
    if (hero.air) {
      const land = hero.z === 0;
      if (hero.air === 4 && hero.moveTime > 0.12) {
        hero.air = 5;
        hero.moveTime = 0;
      }
      const slam = land && hero.air === 2;
      const slicing = (hero.air === 3 || hero.air === 4 || hero.air === 6) && hero.moveTime < 0.29;
      if (slam) emit(battle, 'impact', hero.x, hero.y);
      if (
        (slam || slicing) &&
        !hero.hitAir &&
        distance(hero, boss) < (slam ? 136 : 110) &&
        hero.z <= boss.z + 3.55 &&
        hero.z + 1.65 >= boss.z
      ) {
        hero.hitAir = true;
        const damage = slam ? 122 : hero.air === 3 ? 95 : hero.air === 6 ? 35 : 52;
        damageBoss(battle, damage, true, -1);
      }
      if (land) {
        clearCombo(hero);
        hero.landing = slam ? 0.32 : 0.14;
        hero.recovery = slam ? 0.22 : 0.06;
        hero.air = hero.vz = 0;
        emit(battle, 'land', hero.x, hero.y);
      }
      return;
    }
    if (hero.attack) {
      const attack = hero.attack;
      const weapon = attack.heavy ? SMASH[hero.reach] : ATTACKS.light;
      if (
        !attack.hit &&
        attack.time >= weapon.start &&
        attack.time <= weapon.end &&
        boss.z < 1.5 + hero.z &&
        sectorHits(hero, boss, weapon.radius, weapon.halfAngle, attack.angle)
      ) {
        attack.hit = true;
        damageBoss(battle, weapon.damage, attack.heavy, attack.heavy ? hero.reach : -1);
      }
      if (attack.time >= attack.duration) {
        hero.attack = null;
        if (attack.heavy && hero.reach === 3) {
          hero.air = 5;
          hero.vz = 6;
          hero.vx = 0;
          hero.vy = 0;
          hero.moveTime = 0;
          hero.follow = 7;
          hero.chainTime = 1;

          emit(battle, 'jump', hero.x, hero.y);
        }
      }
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
    const boss = battle.boss,
      hero = battle.hero;
    boss.hurt = Math.max(0, boss.hurt - dt);
    advanceReaction(boss, dt);
    const nextPhase = boss.hp <= boss.maxHp * 0.3 ? 3 : boss.hp <= boss.maxHp * 0.7 ? 2 : 1;
    if (boss.phase !== nextPhase) {
      boss.phase = nextPhase;
      emit(battle, 'phase', boss.x, boss.y, { phase: boss.phase });
    }
    boss.enraged = boss.phase > 1;
    const phase = BOSS_PHASES[boss.phase - 1];
    boss.timer = Math.max(0, boss.timer - dt);
    if (boss.reaction >= REACTION.knock) return;
    if (boss.pattern === 'smash' && boss.state === 'windup') {
      const f = clamp((1 - boss.timer / boss.duration - 0.16) / 0.84, 0, 1);
      boss.z = 3.25 * 4 * f * (1 - f);
      boss.x = boss.originX + (boss.targetX - boss.originX) * f;
      boss.y = boss.originY + (boss.targetY - boss.originY) * f;
      clampToArena(boss);
    } else boss.z = 0;
    if (boss.state === 'idle') {
      const angle = Math.atan2(hero.y - boss.y, hero.x - boss.x);
      boss.angle = angle;
      if (!boss.reaction && distance(boss, hero) > 88) {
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
      if (boss.pattern === 'rush') {
        const progress = 1 - boss.timer / boss.duration;
        boss.x = boss.originX + (boss.targetX - boss.originX) * progress;
        boss.y = boss.originY + (boss.targetY - boss.originY) * progress;
      } else if (boss.pattern === 'wave') {
        boss.waveRadius = (boss.duration - boss.timer) * attack.speed;
      }
    } else if (boss.state === 'recovery' && boss.timer === 0) {
      boss.state = 'idle';
      boss.parried = false;
      boss.duration = phase.idle;
      boss.timer = boss.duration;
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
      const oldGap = Math.hypot(previous.dx, previous.dy) - previous.waveRadius;
      const gap = distance(boss, hero) - boss.waveRadius;
      struck = Math.max(oldGap, gap) >= -width && Math.min(oldGap, gap) <= width;
    } else if (boss.pattern === 'smash') {
      struck = Math.hypot(hero.x - boss.targetX, hero.y - boss.targetY) <= attack.radius + hero.radius;
    } else if (boss.pattern === 'cross') {
      for (let i = 0; i < 2; i++) {
        const angle = boss.angle + (i * Math.PI) / 2;
        const dx = Math.cos(angle) * attack.length,
          dy = Math.sin(angle) * attack.length;
        if (
          segmentDistance(hero, { x: boss.x - dx, y: boss.y - dy }, { x: boss.x + dx, y: boss.y + dy }) <=
          attack.radius + hero.radius
        )
          struck = true;
      }
    }
    const top = { wave: 0.57, cross: 0.85, cleave: 1.45, rush: 2.6, smash: 5 }[boss.pattern];
    if (struck && hero.z > top && !boss.evaded) {
      boss.evaded = true;
      emit(battle, 'airClear', hero.x, hero.y);
    }
    if (struck && hero.z <= top && !boss.attackHit) {
      if (attack.parryable && hero.parry > 0) {
        parryBoss(battle);
        return;
      }
      boss.attackHit = hurtHero(battle, attack.damage, boss.pattern);
      if (!boss.attackHit && !boss.evaded && !hero.reaction && hero.dodgeCooldown > 0 && hero.invulnerable > 0) {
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
  }

  function stepBattle(battle, input, dt, physics) {
    battle.events = [];
    if (battle.status !== 'fighting') return battle;
    const { hero, boss } = battle;
    const previous =
      boss.state === 'active'
        ? {
            dx: boss.x - hero.x,
            dy: boss.y - hero.y,
            waveRadius: boss.waveRadius,
          }
        : null;
    battle.time += dt;
    physics.begin(battle);
    updateHero(battle, input, dt);
    updateBoss(battle, dt);
    physics.advance(battle, dt);
    resolveHero(battle);
    if (previous && boss.state === 'active' && battle.status === 'fighting') resolveBoss(battle, previous);
    return battle;
  }

  // Compact visual snapshots keep the full run without saving executable code.
  function snapshot(battle) {
    const p = battle.hero,
      b = battle.boss,
      a = p.attack;
    const q = (v) => Math.round(v * 100) / 100;
    return [
      q(battle.time),
      q(p.x),
      q(p.y),
      q(p.angle),
      p.hp,
      q(p.stamina),
      q(p.dodge),
      q(p.hurt),
      a ? q(a.time) : -1,
      a ? Number(a.heavy) : 0,
      a ? q(a.angle) : 0,
      q(b.x),
      q(b.y),
      b.hp,
      q(b.angle),
      ['idle', 'windup', 'active', 'recovery'].indexOf(b.state),
      PATTERNS.indexOf(b.pattern),
      q(b.timer),
      q(b.duration),
      q(b.originX),
      q(b.originY),
      q(b.targetX),
      q(b.targetY),
      q(b.waveRadius),
      Number(b.enraged),
      q(b.hurt),
      battle.hitsTaken,
      b.phase,
      b.combo,
      b.maxHp,
      q(p.invulnerable),
      q(p.dodgeX),
      q(p.dodgeY),
      q(p.parry),
      q(p.parryRecovery),
      q(p.parryCooldown),
      q(p.parryFlash),
      Number(b.parried),
      battle.parries,
      battle.revision,
      p.z,
      p.vz,
      p.air,
      p.landing,
      p.chain,
      p.reach,
      p.follow,
      p.tired,
      p.chainTime,
      b.z,
      a?.duration ?? 0,
      p.reaction, p.reactionTime, p.pushX, p.pushY, p.pushZ,
      b.reaction, b.reactionTime, b.pushX, b.pushY, b.pushZ,
      p.poise, p.maxPoise, b.poise, b.maxPoise,
    ];
  }

  function fromSnapshot(frame) {
    const battle = createBattle(),
      p = battle.hero,
      b = battle.boss;
    battle.time = frame[0];
    p.x = frame[1];
    p.y = frame[2];
    p.angle = frame[3];
    p.hp = frame[4];
    p.stamina = frame[5];
    p.dodge = frame[6];
    p.hurt = frame[7];
    p.attack =
      frame[8] >= 0 ? { time: frame[8], heavy: Boolean(frame[9]), angle: frame[10], duration: frame[9] ? 0.64 : 0.31 } : null;
    b.x = frame[11];
    b.y = frame[12];
    b.hp = frame[13];
    b.angle = frame[14];
    b.state = ['idle', 'windup', 'active', 'recovery'][frame[15]];
    b.pattern = PATTERNS[frame[16]];
    b.timer = frame[17];
    b.duration = frame[18];
    b.originX = frame[19];
    b.originY = frame[20];
    b.targetX = frame[21];
    b.targetY = frame[22];
    b.waveRadius = frame[23];
    b.enraged = Boolean(frame[24]);
    b.hurt = frame[25];
    battle.hitsTaken = frame[26];
    b.phase = frame[27] ?? (b.enraged ? 2 : 1);
    b.combo = frame[28] ?? 0;
    b.maxHp = frame[29] ?? 840;
    p.invulnerable = frame[30] ?? p.dodge;
    p.dodgeX = frame[31] ?? Math.cos(p.angle);
    p.dodgeY = frame[32] ?? Math.sin(p.angle);
    p.parry = frame[33] ?? 0;
    p.parryRecovery = frame[34] ?? 0;
    p.parryCooldown = frame[35] ?? 0;
    p.parryFlash = frame[36] ?? 0;
    b.parried = Boolean(frame[37]);
    battle.parries = frame[38] ?? 0;
    battle.revision = frame[39] ?? (Number.isFinite(frame[29]) ? 2 : 1);
    if (frame.length >= 51) {
      [p.z, p.vz, p.air, p.landing, p.chain, p.reach, p.follow, p.tired, p.chainTime, b.z] = frame.slice(40, 50);
      if (p.attack) p.attack.duration = frame[50];
    }
    if (frame.length >= 61) {
      [p.reaction, p.reactionTime, p.pushX, p.pushY, p.pushZ,
        b.reaction, b.reactionTime, b.pushX, b.pushY, b.pushZ] = frame.slice(51, 61);
    }
    if (frame.length >= 65) [p.poise, p.maxPoise, b.poise, b.maxPoise] = frame.slice(61, 65);
    battle.status = b.hp <= 0 ? 'won' : p.hp <= 0 ? 'dead' : 'fighting';
    return battle;
  }

  // A balance revision is a new prototype challenge. A clear remains final
  // within that challenge, and its complete replay can be kept in the archive.
  function createProfile() {
    return {
      version: 1,
      challengeVersion: CHALLENGE_REVISION,
      testRound: 1,
      nickname: '',
      graves: [],
      champion: null,
      archivedChampions: [],
    };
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
      ...createProfile(),
      ...stored,
      challengeVersion: revision,
      testRound: round,
      archivedChampions: Array.isArray(stored.archivedChampions) ? stored.archivedChampions : [],
    };
    if (profile.champion) {
      profile.champion = {
        ...profile.champion,
        challengeVersion: championRevision(profile.champion, revision),
        testRound: profile.champion.testRound ?? round,
      };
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

  return {
    ARENA,
    REACTION,
    REACTION_SECONDS,
    PATTERNS,
    BOSS_PHASES,
    SMASH,
    ATTACKS,
    PARRY,
    BOSS_ATTACKS,
    BOSS_HEALTH,
    CHALLENGE_REVISION,
    TAU,
    createBattle,
    stepBattle,
    hurtHero,
    sectorHits,
    clampToArena,
    snapshot,
    fromSnapshot,
    angleDelta,
    createProfile,
    prepareProfile,
    archiveChampion,
  };
});
export const {
  ARENA,
  REACTION,
  REACTION_SECONDS,
  PATTERNS,
  BOSS_PHASES,
  SMASH,
  ATTACKS,
  PARRY,
  BOSS_ATTACKS,
  BOSS_HEALTH,
  clampToArena,
  createBattle,
  stepBattle,
} = globalThis.Bearo;
