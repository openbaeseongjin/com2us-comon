// 보스전을 전투 실행부(Worker)와 잇고, 결과를 기록에 남깁니다.
import { createSimulationHost } from '../../vendor/gamekit/simulation-host.js';
import { fileUrl } from '../files.js';
import { BattleScene } from '../scenes/battle.js';
import { FRAME_BYTES, STEP_MS, applyTrail, createView, readFrame } from '../sim/frame.js';
import { RESULT_DELAY_MS } from '../sim/runtime.js';
import { Hud, PATTERN_NAMES } from '../ui/hud.js';

const HIT_STOP_SPEED = 0.1;
/** 두 틱 사이를 이어 그리기 위해 화면을 늦추는 시간입니다. */
const DISPLAY_DELAY_MS = STEP_MS * 1.2;
/** 승리 화면을 그대로 두면 이만큼 뒤에 영웅의 길로 넘어갑니다. */
const VICTORY_REST_MS = 8000;
const NEXT = { dead: 'village', won: 'ending' };

const epochNow = () => performance.timeOrigin + performance.now();

export class BattleMode {
    walking = false;
    #active = false;

    /** @param {import('../main.js').Game} game */
    constructor(game) {
        this.game = game;
        this.scene = new BattleScene(game.stage);
        this.hud = new Hud(document.querySelector('#hud'));
        this.view = createView();
        this.hud.parts.elements.pause.addEventListener('click', () => this.pause());
    }

    async connect(onError) {
        this.host = await createSimulationHost({
            runtimeModuleUrl: fileUrl('src/sim/runtime.js'),
            workerUrl: fileUrl('vendor/gamekit/simulation-host-worker.js'),
            frameBytes: FRAME_BYTES,
            mode: 'auto',
            init: {},
            onEvent: (event) => this.#active && this.#handle(event),
            onError,
        });
        if (this.host.mode === 'inline') {
            console.warn('Worker를 쓸 수 없어 전투를 화면과 같은 스레드에서 계산합니다');
        }
        this.#read();
    }

    #read() {
        this.host.readFrame((bytes) => readFrame(bytes, this.view));
    }

    enter() {
        this.#active = true;
        this.#read();
        this.scene.enter();
        this.scene.reset(this.view);
        this.hud.shown = true;
        this.host.send({ type: 'start' });
    }

    exit() {
        this.#active = false;
        this.hud.shown = false;
        this.host.send({ type: 'leave' });
    }

    get fighting() {
        return this.#active && this.view.state === 'playing';
    }

    send(input) {
        this.host.send({ type: 'input', value: input });
    }

    pause() {
        this.host.send({ type: 'pause' });
    }

    aimAt(pointer) {
        return this.scene.pointAt(pointer.u * 2 - 1, 1 - pointer.v * 2);
    }

    #handle(event) {
        if (event.type === 'reset') {
            this.#read();
            this.scene.reset(this.view);
            return;
        }
        for (const ITEM of event.events) {
            this.scene.handle(ITEM, event);
            this.game.sound.handle(ITEM);
            if (ITEM.type === 'hurt') {
                this.hud.hurt();
            }
        }
        const { result: RESULT } = event;
        if (RESULT?.won) {
            this.game.records.crown(RESULT);
        } else if (RESULT) {
            this.hud.deathCause = PATTERN_NAMES[RESULT.cause];
            this.game.records.addGrave({ ...RESULT, cause: this.hud.deathCause });
        }
    }

    command(action) {
        const { state: STATE, stateTimeMs: AGE } = this.view;
        const CONFIRMS = action === 'confirm' || action === 'tap';
        if (action === 'clear') {
            this.host.send({ type: 'clear' });
        } else if (STATE === 'paused') {
            if (CONFIRMS || action === 'pause') {
                this.host.send({ type: 'confirm' });
            }
        } else if (STATE === 'playing') {
            if (action === 'pause' || action === 'cancel') {
                this.pause();
            }
        } else if (CONFIRMS && AGE > RESULT_DELAY_MS[STATE]) {
            this.game.go(NEXT[STATE]);
        }
    }

    frame(dt) {
        const { view: VIEW } = this;
        const { controls: CONTROLS, records: RECORDS } = this.game;
        this.#read();
        applyTrail(VIEW, epochNow() - DISPLAY_DELAY_MS);
        if (VIEW.state === 'won' && VIEW.stateTimeMs > VICTORY_REST_MS) {
            this.game.go(NEXT.won);
            return;
        }
        const VISIBLE_DT = VIEW.state === 'paused' ? 0 : dt;
        const POINTER = CONTROLS.pointer();
        const AIM = this.fighting && POINTER ? this.aimAt(POINTER) : null;
        const ACTION_DT = VIEW.hitStopMs > 0 ? VISIBLE_DT * HIT_STOP_SPEED : VISIBLE_DT;
        this.scene.update(VIEW, VISIBLE_DT, ACTION_DT, AIM?.ground);
        CONTROLS.update();
        this.hud.update(VIEW, RECORDS.displayName, CONTROLS.isTouch(), VISIBLE_DT);
        this.hud.placeTexts(this.game.stage.effects.texts, this.game.stage.camera);
    }
}
