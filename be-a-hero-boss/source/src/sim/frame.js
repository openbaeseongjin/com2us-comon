// 시뮬레이션과 화면이 주고받는 고정 길이 표본의 형식입니다. 두 쪽이 이 파일 하나만 봅니다.
import { tickTime } from '../../vendor/gamekit/deterministic.js';
import { HAZARD_TYPES, HAZARD_LIMIT, HAZARD_VIEW_FIELDS } from './boss-patterns.js';

export const TICK_RATE = 20;
export const TICK_TIME = tickTime({ tickRate: TICK_RATE });
export const STEP_MS = TICK_TIME.stepMs;
export const STEP_SECONDS = STEP_MS / 1000;
export const DISPLAY_DELAY_MS = STEP_MS + 10;
export const HIT_STOP_SPEED = 0.1;

export const GAME_STATES = ['title', 'playing', 'paused', 'dead', 'won'];
const BATTLE_STATUSES = ['fighting', 'dead', 'won'];
// The original three indices are retained for existing replays.
export const PATTERNS = [
    'cleave',
    'rush',
    'wave',
    'smash',
    'cross',
    'jab',
    'slam',
    'volley',
    'wall',
    'donut',
    'double',
    'beam',
    'marks',
];
const BOSS_STATES = ['idle', 'windup', 'active', 'recovery'];

/** 부드러운 표시를 위해 최근 몇 틱의 위치를 함께 보냅니다. */
export const TRAIL_TICKS = TICK_TIME.ceilTicks(200) + 1;
const POSE_FIELDS = [
    'rigLeanX',
    'rigLeanZ',
    'rigWeight',
    'rigGuardX',
    'rigGuardY',
    'rigGuardZ',
    'rigGripX',
    'rigGripY',
    'rigGripZ',
    'rigShaftX',
    'rigShaftY',
    'rigShaftZ',
    'rigFaceX',
    'rigFaceY',
    'rigFaceZ',
];
const TRAIL_FIELDS = 16 + POSE_FIELDS.length * 2;
export const TRAIL_SIZE = TRAIL_TICKS * TRAIL_FIELDS;
const IMPULSE_FIELDS = ['rigImpulseX', 'rigImpulseZ'];
const PROTECTION_ITEMS = ['', 'helm', 'mail', 'stone'];
const HERO_FIELDS = [
    ...POSE_FIELDS,
    ...IMPULSE_FIELDS,
    'weapon',
    'contactMs',
    'contactForce',
    'activeGrip',
    'shortGrip',
    'berserkMs',
    'rage',
    'chargeMs',
    'charging',
    'bounceMs',
    'impactMs',
    'shoulderMs',
    'counterMs',
    'special',
    'strikeStart',
    'strikeEnd',
    'strikeHits',
    'tip',
    'axeLinkMs',
    'poise',
    'maxPoise',
    'reaction',
    'reactionTimeMs',
    'z',
    'vz',
    'air',
    'landingMs',
    'chain',
    'reach',
    'follow',
    'tiredMs',
    'chainTimeMs',
    'x',
    'y',
    'hp',
    'maxHp',
    'helm',
    'revive',
    'procMs',
    'procItem',
    'stamina',
    'angle',
    'dodgeMs',
    'rollWindowMs',
    'dodgeX',
    'dodgeY',
    'parryMs',
    'parryRecoveryMs',
    'parryCooldownMs',
    'parryFlashMs',
    'invulnerableMs',
    'hurtMs',
    'walk',
];
const BOSS_FIELDS = [
    ...POSE_FIELDS,
    ...IMPULSE_FIELDS,
    'variantId',
    'patternAxis',
    'patternDirection',
    'patternGap',
    'burstMs',
    'second',
    'shieldMs',
    'shieldCooldownMs',
    'steady',
    'poise',
    'maxPoise',
    'reaction',
    'reactionTimeMs',
    'z',
    'x',
    'y',
    'hp',
    'maxHp',
    'angle',
    'timerMs',
    'durationMs',
    'phase',
    'combo',
    'originX',
    'originY',
    'targetX',
    'targetY',
    'waveRadius',
    'hurtMs',
];
const HEADER = 6;
const HAZARDS_SIZE = 1 + HAZARD_LIMIT * (1 + HAZARD_VIEW_FIELDS.length);
const FRAME_LENGTH = HEADER + 5 + HERO_FIELDS.length + 4 + BOSS_FIELDS.length + 3 + HAZARDS_SIZE + TRAIL_SIZE;
export const FRAME_BYTES = FRAME_LENGTH * Float64Array.BYTES_PER_ELEMENT;

export function writeFrame(bytes, { sequence, sampleTimeMs, state, stateTimeMs, hitStopMs, battle, trail }) {
    const OUT = new Float64Array(bytes.buffer, bytes.byteOffset, FRAME_LENGTH);
    const { hero: HERO, boss: BOSS } = battle;
    let i = 0;
    const put = (value) => {
        OUT[i++] = value;
    };
    put(sequence);
    put(sampleTimeMs);
    put(GAME_STATES.indexOf(state));
    put(stateTimeMs);
    put(hitStopMs);
    put(BATTLE_STATUSES.indexOf(battle.status));
    put(battle.timeMs);
    put(battle.hitsTaken);
    put(battle.parries);
    put(battle.damageDealt);
    put(HERO.attack ? 1 : 0);
    for (const NAME of HERO_FIELDS) {
        put(NAME === 'procItem' ? PROTECTION_ITEMS.indexOf(HERO.procItem ?? '') : (HERO[NAME] ?? 0));
    }
    put(HERO.attack?.timeMs ?? 0);
    put(HERO.attack?.durationMs ?? 0);
    put(HERO.attack?.angle ?? 0);
    put(HERO.attack?.heavy ? 1 : 0);
    for (const NAME of BOSS_FIELDS) {
        put(BOSS[NAME] ?? 0);
    }
    put(BOSS_STATES.indexOf(BOSS.state));
    put(PATTERNS.indexOf(BOSS.pattern));
    put(BOSS.parried ? 1 : 0);
    const hazards = battle.hazards ?? [];
    put(hazards.length);
    for (let slot = 0; slot < HAZARD_LIMIT; slot++) {
        const hazard = hazards[slot];
        put(hazard ? HAZARD_TYPES.indexOf(hazard.type) : -1);
        for (const field of HAZARD_VIEW_FIELDS) {
            put(hazard?.[field] ?? 0);
        }
    }
    for (const VALUE of trail) {
        put(VALUE);
    }
}

/** 화면이 읽는 전투 상태. 필드 이름과 단위(px, ms)는 전투 규칙(core.js)과 같습니다. */
export function createView() {
    return {
        sequence: -1,
        sampleTimeMs: 0,
        state: 'title',
        stateTimeMs: 0,
        hitStopMs: 0,
        status: 'fighting',
        timeMs: 0,
        hitsTaken: 0,
        parries: 0,
        damageDealt: 0,
        hero: { attack: null },
        boss: {},
        hazards: [],
        trail: new Float64Array(TRAIL_SIZE),
    };
}

export function readFrame(bytes, view) {
    const IN = new Float64Array(bytes.buffer, bytes.byteOffset, FRAME_LENGTH);
    const { hero: HERO, boss: BOSS } = view;
    let i = 0;
    const take = () => IN[i++];
    view.sequence = take();
    view.sampleTimeMs = take();
    view.state = GAME_STATES[take()];
    view.stateTimeMs = take();
    view.hitStopMs = take();
    view.status = BATTLE_STATUSES[take()];
    view.timeMs = take();
    view.hitsTaken = take();
    view.parries = take();
    view.damageDealt = take();
    const ATTACKING = take() === 1;
    for (const NAME of HERO_FIELDS) {
        HERO[NAME] = NAME === 'procItem' ? PROTECTION_ITEMS[take()] : take();
    }
    const [TIME_MS, DURATION_MS, ANGLE, HEAVY] = [take(), take(), take(), take()];
    HERO.attack = ATTACKING ? { timeMs: TIME_MS, durationMs: DURATION_MS, angle: ANGLE, heavy: HEAVY === 1 } : null;
    for (const NAME of BOSS_FIELDS) {
        BOSS[NAME] = take();
    }
    BOSS.state = BOSS_STATES[take()];
    BOSS.pattern = PATTERNS[take()];
    BOSS.parried = take() === 1;
    const count = take();
    view.hazards.length = 0;
    for (let slot = 0; slot < HAZARD_LIMIT; slot++) {
        const type = HAZARD_TYPES[take()];
        const hazard = { type };
        for (const field of HAZARD_VIEW_FIELDS) {
            hazard[field] = take();
        }
        if (slot < count) {
            hazard.sampleX = hazard.x;
            hazard.sampleY = hazard.y;
            hazard.sampleRadius = hazard.radius;
            view.hazards.push(hazard);
        }
    }
    view.trail.set(IN.subarray(i, i + view.trail.length));
}

/** 한 틱의 위치를 기록합니다. 가장 오래된 틱이 앞에 옵니다. */
export function pushTrail(trail, sampleTimeMs, { hero, boss }) {
    trail.copyWithin(0, TRAIL_FIELDS);
    trail.set(
        [
            sampleTimeMs,
            hero.x,
            hero.y,
            boss.x,
            boss.y,
            hero.z,
            boss.z,
            hero.walk,
            hero.attack?.timeMs ?? -1,
            boss.timerMs,
            boss.waveRadius,
            BOSS_STATES.indexOf(boss.state),
            PATTERNS.indexOf(boss.pattern),
            hero.dodgeMs,
            // 대기 0, 평타 양수, 스매시 음수. 0타 스매시도 대기와 구별한다.
            hero.attack ? (hero.attack.heavy ? -1 - hero.reach : hero.chain) : 0,
            hero.weapon ?? 0,
            ...POSE_FIELDS.map((key) => hero[key] ?? 0),
            ...POSE_FIELDS.map((key) => boss[key] ?? 0),
        ],
        trail.length - TRAIL_FIELDS,
    );
}

export function fillTrail(trail, sampleTimeMs, battle) {
    for (let i = 0; i < TRAIL_TICKS; i++) {
        pushTrail(trail, sampleTimeMs - (TRAIL_TICKS - 1 - i) * STEP_MS, battle);
    }
}

/** 기록된 틱 사이를 이어 sampleTimeMs 시각의 위치를 view.hero·view.boss에 씁니다. */
export function applyTrail(view, sampleTimeMs) {
    const { trail: T, hero: HERO, boss: BOSS } = view;
    let from = T.length - TRAIL_FIELDS * 2;
    while (from > 0 && T[from] > sampleTimeMs) {
        from -= TRAIL_FIELDS;
    }
    const TO = from + TRAIL_FIELDS;
    const SPAN = T[TO] - T[from];
    const BLEND = SPAN > 0 ? Math.min(1, Math.max(0, (sampleTimeMs - T[from]) / SPAN)) : 1;
    const mix = (k) => T[from + k] + (T[TO + k] - T[from + k]) * BLEND;
    HERO.x = mix(1);
    HERO.y = mix(2);
    BOSS.x = mix(3);
    BOSS.y = mix(4);
    HERO.z = mix(5);
    BOSS.z = mix(6);
    HERO.walk = mix(7);
    // Hand pose and contact lean share the root's sample clock. Do not
    // interpolate a dropped weapon into a different weapon or a missing pose.
    if (T[from + 15] === HERO.weapon && T[TO + 15] === HERO.weapon) {
        const weightIndex = 16 + POSE_FIELDS.indexOf('rigWeight');
        const valid = T[from + weightIndex] > 0 && T[TO + weightIndex] > 0;
        for (let i = 0; i < POSE_FIELDS.length; i++) {
            const k = 16 + i;
            HERO[POSE_FIELDS[i]] = valid || i < 2 ? mix(k) : T[TO + k];
        }
    }
    const offset = 16 + POSE_FIELDS.length;
    for (const [i, key] of POSE_FIELDS.entries()) {
        BOSS[key] = i < 2 || (T[from + offset + 2] && T[TO + offset + 2]) ? mix(offset + i) : T[TO + offset + i];
    }
    // 새 동작으로 넘어갈 때 이전 동작의 시간을 섞지 않는다.
    // 다음 표본이 올 때까지 같은 view를 여러 번 그린다. 이미 보간한 attack.time과
    // 비교하면 첫 프레임 뒤에 진행이 멎으므로 원본 기록만 기준으로 삼는다.
    const last = T.length - TRAIL_FIELDS;
    if (
        HERO.attack &&
        T[from + 8] >= 0 &&
        T[from + 14] === T[last + 14] &&
        T[TO + 14] === T[last + 14] &&
        T[TO + 8] >= T[from + 8] &&
        T[TO + 8] <= T[last + 8]
    ) {
        HERO.attack.timeMs = mix(8);
    } else if (HERO.attack && T[last + 8] === STEP_MS) {
        // Display the wind-up during the very first physics sample, not a still pose at 50ms.
        HERO.attack.timeMs = Math.max(0, Math.min(STEP_MS, sampleTimeMs + DISPLAY_DELAY_MS - T[last]));
    }
    if (
        T[from + 11] === T[TO + 11] &&
        T[TO + 11] === BOSS_STATES.indexOf(BOSS.state) &&
        T[from + 12] === T[TO + 12] &&
        T[TO + 12] === PATTERNS.indexOf(BOSS.pattern)
    ) {
        BOSS.timerMs = mix(9);
        BOSS.waveRadius = mix(10);
    }
    const blendHazard = Math.max(0, Math.min(1, (sampleTimeMs - view.sampleTimeMs + STEP_MS) / STEP_MS));
    for (const hazard of view.hazards) {
        hazard.x = hazard.prevX + (hazard.sampleX - hazard.prevX) * blendHazard;
        hazard.y = hazard.prevY + (hazard.sampleY - hazard.prevY) * blendHazard;
        hazard.radius = hazard.prevRadius + (hazard.sampleRadius - hazard.prevRadius) * blendHazard;
    }
    if (HERO.dodgeMs > 0 && T[from + 13] >= T[TO + 13]) {
        HERO.dodgeMs = mix(13);
    }
}
