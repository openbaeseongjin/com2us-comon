// 전투 규칙이 원본과 같은지 확인합니다.
// 1) core.js 본문이 원본과 한 글자도 다르지 않은지
// 2) 원본에서 녹화한 전투를 이 게임의 실행부(runtime.js)로 다시 돌렸을 때 매 틱의 값이 같은지
// 사용법: node tools/check-battle.mjs <원본 core.js> <parity.txt>
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { PATTERNS } from '../src/sim/core.js';
import { FRAME_BYTES, createView, readFrame } from '../src/sim/frame.js';
import { createSimulationRuntime } from '../src/sim/runtime.js';
import { BEGIN, END } from './sync-core.mjs';

const [CORE_PATH, PARITY_PATH] = process.argv.slice(2);
if (!CORE_PATH || !PARITY_PATH) {
    throw new Error('사용법: node tools/check-battle.mjs <원본 core.js> <parity.txt>');
}

const ORIGINAL = await readFile(CORE_PATH, 'utf8');
const WRAPPED = await readFile(path.resolve(import.meta.dirname, '../src/sim/core.js'), 'utf8');
const BODY = WRAPPED.slice(WRAPPED.indexOf(BEGIN) + BEGIN.length, WRAPPED.indexOf(END));
if (BODY.trimEnd() !== ORIGINAL.trimEnd()) {
    throw new Error('core.js가 원본과 다릅니다. tools/sync-core.mjs로 다시 가져오세요');
}
console.log('core.js 본문: 원본과 같음');

const BOSS_STATES = ['idle', 'windup', 'active', 'recovery'];
const STATUSES = ['fighting', 'dead', 'won'];
const MAX_HIT_STOP_TICKS = 20;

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
            const BEFORE = VIEW.time;
            for (let i = 0; i < MAX_HIT_STOP_TICKS; i++) {
                RUNTIME.command({ type: 'advance', ticks: 1 });
                readFrame(BYTES, VIEW);
                // 타격 정지로 멈춘 틱은 전투가 다시 흐를 때까지 넘깁니다.
                if (VIEW.time !== BEFORE) {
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
    };
    return BITS & 64 ? { ...VALUE, aimX: AIM_X, aimY: AIM_Y } : VALUE;
}

const stateOf = ({ view: { hero: H, boss: B, parries, status }, events }) => [
    ...[H.x, H.y, H.angle, H.hp, H.stamina, H.dodge, H.parry, H.invulnerable, H.attack ? H.attack.time : -1],
    ...[B.x, B.y, B.angle, B.hp, B.timer, B.targetX, B.targetY, B.waveRadius],
    ...[BOSS_STATES.indexOf(B.state), PATTERNS.indexOf(B.pattern), B.phase, B.combo, parries],
    ...[STATUSES.indexOf(status), events],
];

let battle = null;
let name = '';
let result = null;
let battles = 0;
let ticks = 0;
let events = 0;
const ENDINGS = { fighting: 0, dead: 0, won: 0 };

function finish() {
    if (battle) {
        ENDINGS[result.view.status]++;
        events += battle.emitted();
        battle.close();
    }
}

for await (const LINE of createInterface({ input: createReadStream(PARITY_PATH) })) {
    const [KIND, ...PARTS] = LINE.split(' ');
    if (KIND === 'B') {
        finish();
        name = PARTS.join(' ');
        battle = openBattle();
        battles++;
    } else if (KIND === 'I') {
        result = battle.step(parseInput(PARTS));
        ticks++;
    } else if (KIND === 'S') {
        const ACTUAL = stateOf(result);
        const WRONG = ACTUAL.findIndex((value, i) => value !== Number(PARTS[i]));
        if (WRONG >= 0 || ACTUAL.length !== PARTS.length) {
            throw new Error(`${name} ${ticks}틱의 ${WRONG}번째 값: 기대 ${PARTS[WRONG]}, 실제 ${ACTUAL[WRONG]}`);
        }
    }
}
finish();
console.log(`전투 ${battles}판, ${ticks}틱, 이벤트 ${events}개가 원본과 완전히 같음`, ENDINGS);
