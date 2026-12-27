// 같은 그림을 다시 만드는 고정 장면입니다. 화면을 원본과 비교할 때 씁니다.
// ?debug=1&scene=boss&pattern=cross&state=windup&progress=0.6&phase=2&tick=30
// ?debug=1&scene=intro&tick=900        (한 틱은 1/30초)
// ?debug=1&scene=ending&tick=600       (대신 걸어서 왕좌에 앉습니다)
// ?debug=1&scene=village&x=560&y=211&graves=9&champion=1
import { showEnding, showIntro } from './modes/film-modes.js';
import { Records } from './records.js';
import { BattleScene } from './scenes/battle.js';
import { EndingScene } from './scenes/ending.js';
import { IntroScene } from './scenes/intro.js';
import { Navigation } from './sim/navigation.js';
import { VillageScene } from './scenes/village.js';
import { FRAME_BYTES, STEP_MS, STEP_SECONDS, createView, readFrame } from './sim/frame.js';
import { createSimulationRuntime } from './sim/runtime.js';
import { FilmUi } from './ui/film-ui.js';
import { fitScreen } from './ui/fit.js';
import { Hud, PATTERN_NAMES } from './ui/hud.js';
import { VillageUi } from './ui/village-ui.js';
import { loadAssets } from './view/assets.js';
import { Stage } from './view/stage.js';

const SEED = 7;
const FILM_STEP = 1 / 30;
const STILL = { x: 0, y: 0, fast: false };
const NAME = '검은용사 A';

async function openStage() {
    const STAGE = new Stage(document.querySelector('#stage'), await loadAssets(), { seed: SEED });
    try {
        fitScreen(STAGE);
        await STAGE.warmUp();
    } catch (error) {
        STAGE.dispose();
        throw error;
    }
    document.querySelector('#gate').hidden = true;
    return STAGE;
}

function createRecords(graves, champion) {
    const RECORDS = new Records();
    const CAUSES = Object.values(PATTERN_NAMES);
    RECORDS.data.nickname = NAME;
    RECORDS.data.graves = Array.from({ length: graves }, (_, i) => ({
        name: NAME,
        date: '2026-12-24 21:03',
        cause: CAUSES[i % CAUSES.length],
        seconds: 20 + i * 31,
        bossHealth: Math.max(1, 100 - i * 7),
    }));
    if (champion) {
        const HERO = { name: NAME, date: '2026-12-24 21:03', seconds: 372, hitsTaken: 0, parries: 41 };
        RECORDS.data.champion = { ...HERO, testRound: 1, test: false };
    }
    return RECORDS;
}

async function boss({
    pattern = 'cleave',
    state = 'windup',
    progress = '0.5',
    phase = '1',
    hero = '',
    boss: bossAt = '',
    angle = '',
}) {
    const STAGE = await openStage();
    const HUD = new Hud(document.querySelector('#hud'));
    HUD.shown = true;
    const SCENE = new BattleScene(STAGE);
    const VIEW = createView();
    // 같은 틱 수가 늘 같은 장면이 되도록, 메시지를 거치지 않고 전투 실행부를 바로 부릅니다.
    const BYTES = new Uint8Array(FRAME_BYTES);
    const RUNTIME = createSimulationRuntime(
        {
            publish: (write) => write(BYTES),
            emit: (event) => event.events.forEach((item) => SCENE.handle(item, event)),
            emitFrameBoundary() {},
        },
        { manual: true },
    );
    readFrame(BYTES, VIEW);
    const pointOf = (text, fallback) => (text ? text.split(',').map(Number) : fallback);
    const [BOSS_X, BOSS_Y] = pointOf(bossAt, [VIEW.boss.x, VIEW.boss.y]);
    const DURATION_MS = 1000;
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
            durationMs: DURATION_MS,
            timerMs: DURATION_MS * (1 - Number(progress)),
        },
    });
    readFrame(BYTES, VIEW);
    SCENE.enter();
    SCENE.reset(VIEW);
    SCENE.update(VIEW, 0, 0, null);
    return {
        step() {
            RUNTIME.command({ type: 'advance', ticks: 1 });
            readFrame(BYTES, VIEW);
            SCENE.update(VIEW, STEP_SECONDS, STEP_SECONDS, null);
        },
        render() {
            STAGE.render();
            HUD.update(VIEW, NAME, false, 0);
            HUD.placeTexts(STAGE.effects.texts, STAGE.camera);
        },
        state: () => ({ view: VIEW, draws: STAGE.stats.snapshot() }),
        dispose() {
            SCENE.exit();
            RUNTIME.close();
            HUD.shown = false;
            HUD.parts.elements.texts.replaceChildren();
            STAGE.dispose();
        },
    };
}

async function intro() {
    const STAGE = await openStage();
    const FILM = new FilmUi(document.querySelector('#film'));
    const SCENE = new IntroScene(STAGE);
    SCENE.enter({ leadIn: 0 });
    FILM.shown = true;
    FILM.reset('opening');
    return {
        step: () => SCENE.update(FILM_STEP, null),
        render() {
            STAGE.render();
            showIntro(FILM, SCENE.state());
        },
        state: () => ({ film: SCENE.state(), draws: STAGE.stats.snapshot() }),
        dispose() {
            FILM.dispose();
            STAGE.dispose();
        },
    };
}

/** 사람 대신 파수꾼을 돌아 왕좌까지 걸어가 앉습니다. */
function standIn(scene) {
    const { side, ahead } = scene.heroAt;
    if (scene.part !== 'walk' || ahead > 20) {
        if (scene.time > 11) {
            scene.sit();
        }
        return STILL;
    }
    const PAST_BOSS = ahead > -3.4;
    const AROUND = !PAST_BOSS && side < 1.75 ? 1 : 0;
    return { x: PAST_BOSS && side > 0.1 ? -0.6 : AROUND, y: -1, fast: false };
}

// 고정 장면은 입력을 직접 한 프레임씩 보내 실제 실행과 같은 이동 규칙으로 재현한다.
function previewWalk(scene, graves, at) {
    const navigation = new Navigation(scene, graves, at);
    let pendingMs = 0;
    return {
        frame(dt, move) {
            pendingMs += dt * 1000;
            while (pendingMs + 1e-8 >= STEP_MS) {
                navigation.advance(move, STEP_MS);
                pendingMs -= STEP_MS;
            }
            return navigation.sample();
        },
    };
}

async function ending({ graves = '9' }) {
    const STAGE = await openStage();
    const FILM = new FilmUi(document.querySelector('#film'));
    const SCENE = new EndingScene(STAGE, previewWalk('ending'));
    const RECORDS = createRecords(Number(graves), true);
    SCENE.enter(NAME);
    FILM.shown = true;
    FILM.reset('hero');
    return {
        step: () => SCENE.update(FILM_STEP, standIn(SCENE)),
        render() {
            STAGE.render();
            showEnding(FILM, SCENE, RECORDS, false);
        },
        state: () => ({ part: SCENE.part, time: SCENE.time, draws: STAGE.stats.snapshot() }),
        dispose() {
            FILM.dispose();
            STAGE.dispose();
        },
    };
}

async function village({ x = '560', y = '576', graves = '0', champion = '' }) {
    const STAGE = await openStage();
    const RECORDS = createRecords(Number(graves), Boolean(champion));
    const SCENE = new VillageScene(
        STAGE,
        RECORDS,
        previewWalk('village', Number(graves), { x: Number(x), y: Number(y) }),
    );
    const UI = new VillageUi(document.querySelector('#village'), SCENE.labels);
    SCENE.enter({ x: Number(x), y: Number(y) });
    UI.shown = true;
    return {
        step: () => SCENE.update(STEP_SECONDS, STILL, false),
        render() {
            STAGE.render();
            UI.update(SCENE, RECORDS, { fade: 0, touch: false, dt: 0 });
        },
        state: () => ({ nearby: SCENE.nearby, draws: STAGE.stats.snapshot() }),
        dispose() {
            UI.dispose();
            STAGE.dispose();
        },
    };
}

export const DEBUG_SCENES = { boss, intro, ending, village };
