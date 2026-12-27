// 녹화한 입력을 재생하고 기록된 시점의 전투 상태를 비교합니다.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { PATTERNS } from '../src/sim/core.js';
import { FRAME_BYTES, TICK_TIME, createView, readFrame } from '../src/sim/frame.js';
import { createSimulationRuntime } from '../src/sim/runtime.js';

const [PARITY_PATH] = process.argv.slice(2);
if (!PARITY_PATH || process.argv.length !== 3) {
    throw new Error('사용법: npm run check -- <녹화 파일 경로>');
}

const BOSS_STATES = ['idle', 'windup', 'active', 'recovery'];
const STATUSES = ['fighting', 'dead', 'won'];
const MAX_HIT_STOP_TICKS = TICK_TIME.ceilTicks(1000);

function openBattle() {
    const BYTES = new Uint8Array(FRAME_BYTES);
    const VIEW = createView();
    let events = 0;
    let emitted = 0;
    const RUNTIME = createSimulationRuntime(
        {
            publish: (write) => write(BYTES),
            emit: (message) => {
                events = message.events.length;
                emitted += events;
            },
            emitFrameBoundary() {},
        },
        { manual: true },
    );
    RUNTIME.command({ type: 'confirm' });
    return {
        step(input) {
            events = 0;
            RUNTIME.command({ type: 'input', value: input });
            const BEFORE = VIEW.timeMs;
            for (let i = 0; i < MAX_HIT_STOP_TICKS; i++) {
                RUNTIME.command({ type: 'advance', ticks: 1 });
                readFrame(BYTES, VIEW);
                // 타격 정지로 멈춘 틱은 전투가 다시 흐를 때까지 넘깁니다.
                if (VIEW.timeMs !== BEFORE) {
                    return { view: VIEW, events };
                }
            }
            throw new Error('전투가 멈춘 채 흐르지 않습니다');
        },
        emitted: () => emitted,
        close: () => RUNTIME.close(),
    };
}

function parseInput(parts) {
    const BITS = Number(parts[0]);
    const [MOVE_X, MOVE_Y, AIM_X, AIM_Y] = parts.slice(1).map(Number);
    const VALUE = {
        moveX: MOVE_X,
        moveY: MOVE_Y,
        attack: Boolean(BITS & 1),
        heavy: Boolean(BITS & 2),
        attackPressed: Boolean(BITS & 4),
        heavyPressed: Boolean(BITS & 8),
        parryPressed: Boolean(BITS & 16),
        dodge: Boolean(BITS & 32),
        jump: Boolean(BITS & 128),
    };
    return BITS & 64 ? { ...VALUE, aimX: AIM_X, aimY: AIM_Y } : VALUE;
}

// 녹화 파일의 시간 값은 초 단위다. 비교 시에만 파일 형식에 맞춘다.
const stateOf = ({ view: { hero: H, boss: B, parries, status }, events }) => [
    ...[
        H.x,
        H.y,
        H.angle,
        H.hp,
        H.stamina,
        H.dodgeMs / 1000,
        H.parryMs / 1000,
        H.invulnerableMs / 1000,
        H.attack ? H.attack.timeMs / 1000 : -1,
    ],
    ...[B.x, B.y, B.angle, B.hp, B.timerMs / 1000, B.targetX, B.targetY, B.waveRadius],
    ...[BOSS_STATES.indexOf(B.state), PATTERNS.indexOf(B.pattern), B.phase, B.combo, parries],
    ...[STATUSES.indexOf(status), events],
];

let battle = null;
let name = '';
let result = null;
let battles = 0;
let ticks = 0;
let events = 0;
let comparisons = 0;
const ENDINGS = { fighting: 0, dead: 0, won: 0 };

function finish() {
    if (battle) {
        if (!result) {
            throw new Error(`${name}: 재생할 입력이 없습니다`);
        }
        ENDINGS[result.view.status]++;
        events += battle.emitted();
        battle.close();
    }
}

for await (const LINE of createInterface({ input: createReadStream(PARITY_PATH) })) {
    const [KIND, ...PARTS] = LINE.split(' ');
    if (KIND === 'B') {
        finish();
        result = null;
        name = PARTS.join(' ');
        battle = openBattle();
        battles++;
    } else if (KIND === 'I') {
        result = battle.step(parseInput(PARTS));
        ticks++;
    } else if (KIND === 'S') {
        if (!result) {
            throw new Error(`${name}: 입력보다 상태가 먼저 기록됐습니다`);
        }
        const ACTUAL = stateOf(result);
        const WRONG = ACTUAL.findIndex((value, i) => value !== Number(PARTS[i]));
        if (WRONG >= 0 || ACTUAL.length !== PARTS.length) {
            throw new Error(`${name} ${ticks}틱의 ${WRONG}번째 값: 기대 ${PARTS[WRONG]}, 실제 ${ACTUAL[WRONG]}`);
        }
        comparisons++;
    }
}
finish();
if (!comparisons) {
    throw new Error('비교할 전투 상태가 없습니다');
}
console.log(`전투 ${battles}판, ${ticks}틱, 이벤트 ${events}개, 녹화 상태 ${comparisons}개 일치`, ENDINGS);
