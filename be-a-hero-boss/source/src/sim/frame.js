// 시뮬레이션과 화면이 주고받는 고정 길이 표본의 형식입니다. 두 쪽이 이 파일 하나만 봅니다.
import { PATTERNS } from './core.js';

export const TICK_RATE = 20;
export const STEP_SECONDS = 1 / TICK_RATE;
export const STEP_MS = 1000 / TICK_RATE;

export const GAME_STATES = ['title', 'playing', 'paused', 'dead', 'won'];
const BATTLE_STATUSES = ['fighting', 'dead', 'won'];
const BOSS_STATES = ['idle', 'windup', 'active', 'recovery'];

/** 부드러운 표시를 위해 최근 몇 틱의 위치를 함께 보냅니다. */
export const TRAIL_TICKS = 5;
const TRAIL_FIELDS = 15;
export const TRAIL_SIZE = TRAIL_TICKS * TRAIL_FIELDS;

const HERO_FIELDS = [
    'poise',
    'maxPoise',
    'reaction',
    'reactionTime',
    'z',
    'vz',
    'air',
    'landing',
    'chain',
    'reach',
    'follow',
    'tired',
    'chainTime',
    'x',
    'y',
    'hp',
    'maxHp',
    'stamina',
    'angle',
    'dodge',
    'dodgeX',
    'dodgeY',
    'parry',
    'parryRecovery',
    'parryCooldown',
    'parryFlash',
    'invulnerable',
    'hurt',
    'walk',
];
const BOSS_FIELDS = [
    'poise',
    'maxPoise',
    'reaction',
    'reactionTime',
    'z',
    'x',
    'y',
    'hp',
    'maxHp',
    'angle',
    'timer',
    'duration',
    'phase',
    'combo',
    'originX',
    'originY',
    'targetX',
    'targetY',
    'waveRadius',
    'hurt',
];
const HEADER = 6;
const FRAME_LENGTH = HEADER + 5 + HERO_FIELDS.length + 4 + BOSS_FIELDS.length + 3 + TRAIL_SIZE;
export const FRAME_BYTES = FRAME_LENGTH * Float64Array.BYTES_PER_ELEMENT;

export function writeFrame(bytes, { sequence, timeMs, state, stateTimeMs, hitStopMs, battle, trail }) {
    const OUT = new Float64Array(bytes.buffer, bytes.byteOffset, FRAME_LENGTH);
    const { hero: HERO, boss: BOSS } = battle;
    let i = 0;
    const put = (value) => {
        OUT[i++] = value;
    };
    put(sequence);
    put(timeMs);
    put(GAME_STATES.indexOf(state));
    put(stateTimeMs);
    put(hitStopMs);
    put(BATTLE_STATUSES.indexOf(battle.status));
    put(battle.time);
    put(battle.hitsTaken);
    put(battle.parries);
    put(battle.damageDealt);
    put(HERO.attack ? 1 : 0);
    for (const NAME of HERO_FIELDS) {
        put(HERO[NAME]);
    }
    put(HERO.attack?.time ?? 0);
    put(HERO.attack?.duration ?? 0);
    put(HERO.attack?.angle ?? 0);
    put(HERO.attack?.heavy ? 1 : 0);
    for (const NAME of BOSS_FIELDS) {
        put(BOSS[NAME]);
    }
    put(BOSS_STATES.indexOf(BOSS.state));
    put(PATTERNS.indexOf(BOSS.pattern));
    put(BOSS.parried ? 1 : 0);
    for (const VALUE of trail) {
        put(VALUE);
    }
}

/** 화면이 읽는 전투 상태. 필드 이름과 단위(px, 초)는 전투 규칙(core.js)과 같습니다. */
export function createView() {
    return {
        sequence: -1,
        timeMs: 0,
        state: 'title',
        stateTimeMs: 0,
        hitStopMs: 0,
        status: 'fighting',
        time: 0,
        hitsTaken: 0,
        parries: 0,
        damageDealt: 0,
        hero: { attack: null },
        boss: {},
        trail: new Float64Array(TRAIL_SIZE),
    };
}

export function readFrame(bytes, view) {
    const IN = new Float64Array(bytes.buffer, bytes.byteOffset, FRAME_LENGTH);
    const { hero: HERO, boss: BOSS } = view;
    let i = 0;
    const take = () => IN[i++];
    view.sequence = take();
    view.timeMs = take();
    view.state = GAME_STATES[take()];
    view.stateTimeMs = take();
    view.hitStopMs = take();
    view.status = BATTLE_STATUSES[take()];
    view.time = take();
    view.hitsTaken = take();
    view.parries = take();
    view.damageDealt = take();
    const ATTACKING = take() === 1;
    for (const NAME of HERO_FIELDS) {
        HERO[NAME] = take();
    }
    const [TIME, DURATION, ANGLE, HEAVY] = [take(), take(), take(), take()];
    HERO.attack = ATTACKING ? { time: TIME, duration: DURATION, angle: ANGLE, heavy: HEAVY === 1 } : null;
    for (const NAME of BOSS_FIELDS) {
        BOSS[NAME] = take();
    }
    BOSS.state = BOSS_STATES[take()];
    BOSS.pattern = PATTERNS[take()];
    BOSS.parried = take() === 1;
    view.trail.set(IN.subarray(i, i + view.trail.length));
}

/** 한 틱의 위치를 기록합니다. 가장 오래된 틱이 앞에 옵니다. */
export function pushTrail(trail, timeMs, { hero, boss }) {
    trail.copyWithin(0, TRAIL_FIELDS);
    trail.set(
        [
            timeMs,
            hero.x,
            hero.y,
            boss.x,
            boss.y,
            hero.z,
            boss.z,
            hero.walk,
            hero.attack?.time ?? -1,
            boss.timer,
            boss.waveRadius,
            BOSS_STATES.indexOf(boss.state),
            PATTERNS.indexOf(boss.pattern),
            hero.dodge,
            // 대기 0, 평타 양수, 스매시 음수. 0타 스매시도 대기와 구별한다.
            hero.attack ? (hero.attack.heavy ? -1 - hero.reach : hero.chain) : 0,
        ],
        trail.length - TRAIL_FIELDS,
    );
}

export function fillTrail(trail, timeMs, battle) {
    for (let i = 0; i < TRAIL_TICKS; i++) {
        pushTrail(trail, timeMs - (TRAIL_TICKS - 1 - i) * STEP_MS, battle);
    }
}

/** 기록된 틱 사이를 이어 timeMs 시각의 위치를 view.hero·view.boss에 씁니다. */
export function applyTrail(view, timeMs) {
    const { trail: T, hero: HERO, boss: BOSS } = view;
    let from = T.length - TRAIL_FIELDS * 2;
    while (from > 0 && T[from] > timeMs) {
        from -= TRAIL_FIELDS;
    }
    const TO = from + TRAIL_FIELDS;
    const SPAN = T[TO] - T[from];
    const BLEND = SPAN > 0 ? Math.min(1, Math.max(0, (timeMs - T[from]) / SPAN)) : 1;
    const mix = (k) => T[from + k] + (T[TO + k] - T[from + k]) * BLEND;
    HERO.x = mix(1);
    HERO.y = mix(2);
    BOSS.x = mix(3);
    BOSS.y = mix(4);
    HERO.z = mix(5);
    BOSS.z = mix(6);
    HERO.walk = mix(7);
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
        HERO.attack.time = mix(8);
    }
    if (
        T[from + 11] === T[TO + 11] &&
        T[TO + 11] === BOSS_STATES.indexOf(BOSS.state) &&
        T[from + 12] === T[TO + 12] &&
        T[TO + 12] === PATTERNS.indexOf(BOSS.pattern)
    ) {
        BOSS.timer = mix(9);
        BOSS.waveRadius = mix(10);
    }
    if (HERO.dodge > 0 && T[from + 13] >= T[TO + 13]) {
        HERO.dodge = mix(13);
    }
}
