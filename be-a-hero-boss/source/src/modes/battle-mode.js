// 보스전을 전투 실행부(Worker)와 잇고, 결과를 기록에 남깁니다.
import { onlineEvent } from '../ui/online.js';
import { createSimulationHost } from '../../vendor/gamekit/simulation-host.js';
import { fileUrl } from '../files.js';
import { BattleScene } from '../scenes/battle.js';
import {
    FRAME_BYTES,
    STEP_MS,
    DISPLAY_DELAY_MS,
    HIT_STOP_SPEED,
    applyTrail,
    createView,
    readFrame,
} from '../sim/frame.js';
import { RESULT_DELAY_MS } from '../sim/runtime.js';
import { PROBE_BYTES, readProbe } from '../sim/input-probe.js';
import { Hud, PATTERN_NAMES } from '../ui/hud.js';

/** 표본과 화면의 시계 차이는 재생 속도를 최대 5%씩 바꿔 줄인다. */
const CLOCK_ADJUSTMENT = 0.05;
/** 승리 화면을 그대로 두면 이만큼 뒤에 영웅의 길로 넘어갑니다. */
const VICTORY_REST_MS = 8000;
const NEXT = { dead: 'village', won: 'ending' };

const epochNow = () => performance.timeOrigin + performance.now();

export class BattleMode {
    walking = false;
    #active = false;
    #variant = 1;
    #sensitivity = 1;
    #displayMs;

    /** @param {import('../main.js').Game} game */
    constructor(game) {
        this.game = game;
        this.scene = new BattleScene(game.stage);
        this.hud = new Hud(document.querySelector('#hud'), Boolean(game.latency));
        this.view = createView();
        this.hud.parts.elements.variant.addEventListener('click', (event) => {
            event.currentTarget.blur();
            this.#changeVariant((this.#variant % 3) + 1);
        });
        this.hud.parts.elements.pause.addEventListener('click', () => this.pause());
    }

    async connect(onError) {
        this.host = await createSimulationHost({
            runtimeModuleUrl: fileUrl('src/sim/runtime.js'),
            workerUrl: fileUrl('vendor/gamekit/simulation-host-worker.js'),
            frameBytes: this.game.latency ? PROBE_BYTES : FRAME_BYTES,
            mode: 'auto',
            init: {
                practice: this.game.practice,
                peer: this.game.online?.init ?? null,
                latency: Boolean(this.game.latency),
                reportMatch: true,
                demoPace: this.game.demoRecorder?.product.pace ?? 1,
                demoRoundOffset: this.game.demoRoundOffset ?? 0,
                demoFork: this.game.demoRecorder?.fork ?? null,
                humanDemo: !!this.game.demoRecorder && !this.game.practice && !this.game.online && !this.game.latency,
            },
            onEvent: (event) => {
                if (event.type === 'research-human-demo-fork') {
                    this.game.demoRecorder?.restored(event);
                    return;
                }
                if (event.type === 'research-human-demo-clock') {
                    this.game.demoRecorder?.clock(event.paused);
                    return;
                }
                if (event.type === 'research-human-demo') {
                    this.game.demoRecorder?.receive(event.row);
                    return;
                }
                if (this.game.online && (event.type === 'match' || event.type.startsWith('peer-'))) {
                    onlineEvent(this.game, event);
                    if (event.type !== 'match') {
                        return;
                    }
                }
                if (event.type === 'content') {
                    for (const detail of event.events) {
                        this.game.contentEvents.dispatchEvent(new CustomEvent('confirmed', { detail }));
                    }
                    return;
                }
                if (event.type === 'match') {
                    this.match = event.value;
                } else if (event.type === 'walk') {
                    this.game.walk.receive(event);
                } else if (this.#active) {
                    this.#handle(event);
                }
            },
            onError,
        });
        if (this.host.mode === 'inline') {
            console.warn('Worker를 쓸 수 없어 전투를 화면과 같은 스레드에서 계산합니다');
        }
        this.#read();
    }

    #read() {
        this.host.readFrame((bytes) => {
            readFrame(bytes, this.view);
            if (this.game.latency) {
                readProbe(bytes, this.view);
            }
        });
    }

    enter() {
        this.#active = true;
        if (this.game.online) {
            this.game.online.result = null;
        }
        this.#displayMs = undefined;
        this.#read();
        this.scene.enter();
        this.scene.reset(this.view);
        this.hud.practice = this.game.practice;
        this.hud.shown = true;

        if (!this.game.online && !this.match?.challenge) {
            this.host.send({ type: 'start', ...(this.game.practice ? { weapon: this.game.practiceWeapon } : {}) });
        }
        if (!this.game.resumeEntering) {
            this.#changeVariant(this.#variant);
        }
        this.game.controls.enterBattle();
    }

    exit() {
        this.#active = false;
        this.scene.exit();
        this.game.controls.leaveBattle();
        this.hud.shown = false;
        this.host.send({ type: 'leave' });
    }

    get fighting() {
        return this.#active && this.view.state === 'playing';
    }

    get displayMs() {
        return this.#displayMs;
    }

    send(input) {
        this.host.send({ type: 'input', value: this.scene.relative(input), trace: this.game.latency?.begin(input) });
    }

    pause() {
        if (this.game.online) {
            this.host.send({ type: 'pause' });
            return;
        }
        this.game.latency?.finish();
        this.game.controls.leaveBattle();
        this.host.send({ type: 'pause' });
    }

    #changeVariant(n) {
        this.#variant = n;
        this.host.send({ type: 'variant', n });
    }

    #handle(event) {
        if (event.type === 'reset') {
            this.#displayMs = undefined;
            this.#read();
            this.scene.reset(this.view);
            return;
        }
        for (const ITEM of event.events) {
            this.scene.handle(ITEM, event, this.view);
            this.game.sound.handle(ITEM);
            if (ITEM.type === 'hurt') {
                this.hud.hurt();
            }
        }
        const { result: RESULT } = event;
        if (RESULT && this.game.online) {
            this.game.online.result = RESULT;
        }
        if (RESULT) {
            this.game.controls.leaveBattle();
            if (this.game.latency) {
                this.game.latency.finish();
                return;
            }
        }
        if (this.game.practice) {
            return;
        }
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
        if (action === 'clear' && !this.game.practice) {
            this.host.send({ type: 'clear' });
        } else if (STATE === 'paused') {
            if (CONFIRMS || action === 'pause') {
                this.game.controls.enterBattle();
                this.host.send({ type: 'confirm' });
            }
        } else if (STATE === 'playing') {
            if (action === 'pause' || action === 'cancel') {
                this.pause();
            } else if (action === 'replay') {
                this.scene.faceBoss(this.view);
            } else if (action === 'sensitivity') {
                this.#sensitivity = (this.#sensitivity + 2) % 3;
                this.scene.sensitivity = [0.65, 1, 1.4][this.#sensitivity];
            } else if (action.startsWith('air')) {
                this.#changeVariant(Number(action.slice(-1)));
            }
        } else if (
            CONFIRMS &&
            AGE > RESULT_DELAY_MS[STATE] &&
            (!this.game.online || (STATE === 'dead' && this.game.online.result))
        ) {
            if (this.game.online) {
                this.game.online.result = null;
            }
            this.game.go(this.game.practice || this.game.latency ? 'battle' : NEXT[STATE]);
        }
    }

    frame(dt) {
        const { view: VIEW } = this;
        const { controls: CONTROLS, records: RECORDS } = this.game;
        this.#read();
        const now = epochNow();
        const target = now - DISPLAY_DELAY_MS;
        // 프레임 콜백이 실행된 시각은 부하에 따라 흔들린다. 화면의 시간 간격으로
        // 재생하고 늦게 온 표본은 다음 프레임에 한꺼번에 따라잡지 않는다.
        if (VIEW.state !== 'playing') {
            this.#displayMs = undefined;
        } else {
            const expected = this.#displayMs === undefined ? target : this.#displayMs + dt * 1000;
            const error = target - expected;
            const limit = dt * 1000 * CLOCK_ADJUSTMENT;
            const correction = Math.max(-limit, Math.min(limit, error * CLOCK_ADJUSTMENT));
            const next = Math.abs(error) > STEP_MS * 2 ? target : expected + correction;
            this.#displayMs = Math.min(VIEW.sampleTimeMs, next);
            applyTrail(VIEW, this.#displayMs);
        }
        if (
            !this.game.practice &&
            !this.game.online &&
            !this.game.latency &&
            VIEW.state === 'won' &&
            VIEW.stateTimeMs > VICTORY_REST_MS
        ) {
            this.game.go(NEXT.won);
            return;
        }
        const VISIBLE_DT = VIEW.state === 'paused' ? 0 : dt;
        // 50ms보다 짧은 타격 정지는 화면에서 남은 시간만큼만 반영한다.
        const remainingMs = VIEW.hitStopMs - Math.max(0, now - VIEW.sampleTimeMs);
        const slow = Math.min(VISIBLE_DT, Math.max(0, remainingMs) / 1000);
        const ACTION_DT = VISIBLE_DT - slow * (1 - HIT_STOP_SPEED);
        VIEW.tick = this.match?.tick;
        VIEW.shadows = this.match?.arena?.shadows ?? [];
        VIEW.offerings = this.match?.world.offerings;
        this.scene.update(VIEW, VISIBLE_DT, ACTION_DT, null);
        CONTROLS.update();
        this.hud.update(VIEW, RECORDS.displayName, CONTROLS.isTouch(), VISIBLE_DT, this.#variant, this.#sensitivity);
        this.hud.placeTexts(this.game.stage.effects.texts, this.game.stage.camera);
    }
}
