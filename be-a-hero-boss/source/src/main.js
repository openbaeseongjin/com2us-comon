// 시작점: 자료를 읽고, 전투(Worker)와 화면·소리·입력을 잇습니다.
import { installDebugHost } from '../vendor/gamekit/debug-tools.js';
import { createSave, localStorageAdapter } from '../vendor/gamekit/save.js';
import { createSimulationHost } from '../vendor/gamekit/simulation-host.js';
import { createControls } from './controls.js';
import { fileUrl } from './files.js';
import { Hud } from './hud.js';
import { FRAME_BYTES, STEP_MS, STEP_SECONDS, applyTrail, createView, readFrame } from './sim/frame.js';
import { createSimulationRuntime } from './sim/runtime.js';
import { createSound } from './sound.js';
import { Stage, loadAssets } from './view/stage.js';

const HIT_STOP_SPEED = 0.1;
const MAX_FRAME_SECONDS = 0.05;
/** 두 틱 사이를 이어 그리기 위해 화면을 늦추는 시간입니다. */
const DISPLAY_DELAY_MS = STEP_MS * 1.2;
const DEBUG_SEED = 7;
const EMPTY_RECORD = { muted: false, attempts: 0, clears: 0, bestMs: null };

const canvas = document.querySelector('#stage');
const loading = document.querySelector('#loading');
const epochNow = () => performance.timeOrigin + performance.now();

function fail(message, error) {
    console.error(error);
    loading.hidden = false;
    loading.textContent = message;
}

function createProgress() {
    return createSave({
        adapter: localStorageAdapter(),
        key: 'bearo-html',
        version: 1,
        create: () => ({ ...EMPTY_RECORD }),
        validate(data) {
            const COUNTS = [data.attempts, data.clears].every((n) => Number.isSafeInteger(n) && n >= 0);
            if (typeof data.muted !== 'boolean' || !COUNTS || !(data.bestMs === null || data.bestMs > 0)) {
                throw new TypeError('저장 기록의 형식이 다릅니다');
            }
        },
    });
}

const createHost = (options) =>
    createSimulationHost({
        runtimeModuleUrl: fileUrl('src/sim/runtime.js'),
        workerUrl: fileUrl('vendor/gamekit/simulation-host-worker.js'),
        frameBytes: FRAME_BYTES,
        ...options,
    });

function fitStage(stage, hud) {
    const resize = () => {
        stage.setSize(innerWidth, innerHeight, devicePixelRatio);
        hud.resize();
    };
    addEventListener('resize', resize);
    resize();
}

async function play() {
    const HUD = new Hud(document.querySelector('#hud'));
    let progress = null;
    let record = { ...EMPTY_RECORD };
    try {
        progress = createProgress();
        record = await progress.load();
    } catch (error) {
        // 저장이 막힌 브라우저에서도 게임은 할 수 있습니다.
        progress = null;
        console.warn('기록을 읽지 못해 이번에는 저장하지 않습니다', error);
    }
    const remember = (change) => {
        record = { ...record, ...change };
        progress
            ?.update((data) => Object.assign(data, change))
            .catch((error) => console.warn('기록을 저장하지 못했습니다', error));
    };

    const STAGE = new Stage(canvas, await loadAssets(), {
        seed: Math.floor(Math.random() * 2 ** 32),
    });
    fitStage(STAGE, HUD);
    const SOUND = createSound({ muted: record.muted });
    HUD.setMuted(record.muted);
    const VIEW = createView();

    function onEvent(event) {
        if (event.type === 'reset') {
            HOST.readFrame((bytes) => readFrame(bytes, VIEW));
            STAGE.reset(VIEW);
            remember({ attempts: record.attempts + 1 });
            return;
        }
        for (const ITEM of event.events) {
            STAGE.handle(ITEM, event);
            SOUND.handle(ITEM);
            if (ITEM.type === 'hurt') {
                HUD.deathCause = ITEM.source;
                HUD.hurt();
            }
        }
        const { result: RESULT } = event;
        if (RESULT?.won && !RESULT.instant) {
            const BEST = Math.min(record.bestMs ?? Infinity, RESULT.timeMs);
            remember({ clears: record.clears + 1, bestMs: BEST });
        }
    }

    const HOST = await createHost({
        mode: 'auto',
        init: {},
        onEvent,
        onError: (error) => fail('전투 실행부에 문제가 생겼습니다. 새로고침해 주세요.', error),
    });
    HOST.readFrame((bytes) => readFrame(bytes, VIEW));
    STAGE.reset(VIEW);
    STAGE.update(VIEW, 0, 0, null);
    await STAGE.warmUp();
    if (HOST.mode === 'inline') {
        console.warn('Worker를 쓸 수 없어 전투를 화면과 같은 스레드에서 계산합니다');
    }

    function toggleMute() {
        const MUTED = !record.muted;
        SOUND.setMuted(MUTED);
        HUD.setMuted(MUTED);
        remember({ muted: MUTED });
    }
    const pointAt = ({ u, v }) => STAGE.pointAt(u * 2 - 1, 1 - v * 2);
    const pause = () => HOST.send({ type: 'pause' });
    const CONTROLS = createControls({
        canvas,
        touchLayer: document.querySelector('#touch'),
        isPlaying: () => VIEW.state === 'playing',
        aimAt: (pointer) => pointAt(pointer)?.battle ?? null,
        send: (value) => HOST.send({ type: 'input', value }),
        on: {
            confirm: () => HOST.send({ type: 'confirm' }),
            pause: () => HOST.send({ type: VIEW.state === 'paused' ? 'confirm' : 'pause' }),
            mute: toggleMute,
            clear: () => HOST.send({ type: 'clear' }),
            gesture: () => SOUND.unlock(),
        },
    });
    document.querySelector('[data-hud="mute"]').addEventListener('click', toggleMute);
    document.querySelector('[data-hud="pause"]').addEventListener('click', pause);
    addEventListener('blur', pause);
    document.addEventListener('visibilitychange', () => document.hidden && pause());
    canvas.addEventListener('webglcontextlost', (event) => {
        event.preventDefault();
        pause();
        fail('그래픽 장치 연결이 끊겼습니다. 새로고침해 주세요.', new Error('webglcontextlost'));
    });

    let lastMs = performance.now();
    function frame(nowMs) {
        const DT = Math.min(MAX_FRAME_SECONDS, Math.max(0, (nowMs - lastMs) / 1000));
        lastMs = nowMs;
        HOST.readFrame((bytes) => readFrame(bytes, VIEW));
        applyTrail(VIEW, epochNow() - DISPLAY_DELAY_MS);
        const PAUSED = VIEW.state === 'paused';
        const VISIBLE_DT = PAUSED ? 0 : DT;
        const POINTER = CONTROLS.pointer();
        const AIM = VIEW.state === 'playing' && POINTER ? pointAt(POINTER) : null;
        STAGE.update(VIEW, VISIBLE_DT, VIEW.hitStopMs > 0 ? VISIBLE_DT * HIT_STOP_SPEED : VISIBLE_DT, AIM?.ground);
        CONTROLS.update();
        STAGE.render();
        HUD.update(VIEW, record, CONTROLS.isTouch(), VISIBLE_DT);
        HUD.placeTexts(STAGE.effects.texts, STAGE.camera);
        document.body.classList.toggle('playing', VIEW.state === 'playing');
        requestAnimationFrame(frame);
    }
    loading.hidden = true;
    requestAnimationFrame(frame);
    // 문제를 살필 때 콘솔에서 읽는 값입니다.
    globalThis.bearoStatus = () => ({
        simulation: HOST.mode,
        draws: STAGE.stats.snapshot(),
        droppedPaint: STAGE.effects.paint.dropped,
        sound: SOUND.snapshot(),
        view: structuredClone(VIEW),
    });
}

/**
 * 같은 그림을 다시 만드는 고정 장면입니다.
 * ?debug=1&scene=boss&pattern=cross&state=windup&progress=0.6&phase=2&tick=30
 */
async function bossScene({
    pattern = 'cleave',
    state = 'windup',
    progress = '0.5',
    phase = '1',
    hero = '',
    boss = '',
    angle = '',
}) {
    const HUD = new Hud(document.querySelector('#hud'));
    const STAGE = new Stage(canvas, await loadAssets(), { seed: DEBUG_SEED });
    fitStage(STAGE, HUD);
    const VIEW = createView();
    // 같은 틱 수가 늘 같은 장면이 되도록, 메시지를 거치지 않고 전투 실행부를 바로 부릅니다.
    const BYTES = new Uint8Array(FRAME_BYTES);
    const RUNTIME = createSimulationRuntime(
        {
            publish: (write) => write(BYTES),
            emit: (event) => event.events.forEach((item) => STAGE.handle(item, event)),
            emitFrameBoundary() {},
        },
        { manual: true },
    );
    readFrame(BYTES, VIEW);
    const pointOf = (text, fallback) => (text ? text.split(',').map(Number) : fallback);
    const [BOSS_X, BOSS_Y] = pointOf(boss, [VIEW.boss.x, VIEW.boss.y]);
    const DURATION = 1;
    const [X, Y] = pointOf(hero, [BOSS_X - 90, BOSS_Y + 130]);
    RUNTIME.command({
        type: 'arrange',
        playing: true,
        hero: { x: X, y: Y, angle: Math.atan2(BOSS_Y - Y, BOSS_X - X) },
        boss: {
            x: BOSS_X,
            y: BOSS_Y,
            pattern,
            state,
            phase: Number(phase),
            angle: angle ? (Number(angle) * Math.PI) / 180 : Math.atan2(Y - BOSS_Y, X - BOSS_X),
            originX: BOSS_X,
            originY: BOSS_Y,
            targetX: X,
            targetY: Y,
            duration: DURATION,
            timer: DURATION * (1 - Number(progress)),
        },
    });
    readFrame(BYTES, VIEW);
    STAGE.reset(VIEW);
    STAGE.update(VIEW, 0, 0, null);
    await STAGE.warmUp();
    loading.hidden = true;
    return {
        step() {
            RUNTIME.command({ type: 'advance', ticks: 1 });
            readFrame(BYTES, VIEW);
            STAGE.update(VIEW, STEP_SECONDS, STEP_SECONDS, null);
        },
        render() {
            STAGE.render();
            HUD.update(VIEW, EMPTY_RECORD, false, 0);
            HUD.placeTexts(STAGE.effects.texts, STAGE.camera);
        },
        state: () => ({ view: VIEW, draws: STAGE.stats.snapshot() }),
        dispose: () => RUNTIME.close(),
    };
}

if (!installDebugHost({ scenes: { boss: bossScene } })) {
    play().catch((error) => fail('게임을 시작하지 못했습니다. WebGL2를 지원하는 최신 브라우저가 필요합니다.', error));
}
