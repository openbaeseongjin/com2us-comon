// 시작점: 자료를 읽고, 오프닝·마을·보스전·엔딩을 차례로 잇습니다.
import { chooseSession } from './ui/online.js';
import { installDebugHost } from '../vendor/gamekit/debug-tools.js';
import { createControls } from './controls.js';
import { DEBUG_SCENES } from './debug-scenes.js';
import { WalkHost } from './modes/walk-host.js';
import { BattleMode } from './modes/battle-mode.js';
import { EndingMode, IntroMode } from './modes/film-modes.js';
import { HuntMode } from './modes/hunt-mode.js';
import { VillageMode } from './modes/village-mode.js';
import { Records } from './records.js';
import { createSound } from './sound.js';
import { FilmUi } from './ui/film-ui.js';
import { GearMenu } from './ui/gear-menu.js';
import { Altar } from './ui/altar.js';
import { SoloRace } from './ui/solo-race.js';
import { ShadowMode } from './modes/shadow-mode.js';
import { ShadowUI } from './ui/shadow-ui.js';
import { InputLatency } from './ui/input-latency.js';
import { fitScreen } from './ui/fit.js';
import { loadAssets } from './view/assets.js';
import { Stage } from './view/stage.js';
import { UNARMED } from './sim/gear.js';
import { HumanDemoRecorder } from './research/human-demo-recorder.js';

const TARGET_FPS = 60;
const FRAME_MS = 1000 / TARGET_FPS;
const MAX_FRAME_MS = 50;

const canvas = document.querySelector('#stage');
const gate = document.querySelector('#gate');
const gateText = gate.querySelector('p');
const startButton = gate.querySelector('button');
const measuring = new URLSearchParams(location.search).get('latency') === '1';

function fail(message, error) {
    console.error(error);
    gate.hidden = false;
    startButton.hidden = true;
    gateText.hidden = false;
    gateText.textContent = message;
}

/** 장면들이 함께 쓰는 것과, 장면을 옮겨 다니는 일을 맡습니다. */
export class Game {
    current = null;
    practice = false;
    practiceWeapon = UNARMED;
    contentEvents = new EventTarget();

    // New actions take the same route on this computer and on a mesh.
    submit(action) {
        this.battle.host.send({ type: 'action', action });
    }
    #name = null;

    constructor({ stage, records, sound }) {
        this.stage = stage;
        this.records = records;
        this.sound = sound;
        this.film = new FilmUi(document.querySelector('#film'));
        this.latency = measuring ? new InputLatency() : null;
        this.battle = new BattleMode(this);
        this.walk = new WalkHost((message) => this.battle.host.send(message));
        this.modes = {
            battle: this.battle,
            village: new VillageMode(this),
            hunt: new HuntMode(this),
            shadow: new ShadowMode(this),
            intro: new IntroMode(this),
            ending: new EndingMode(this),
        };
        const { battle: BATTLE } = this;
        this.controls = createControls({
            canvas,
            touchLayer: document.querySelector('#touch'),
            isFighting: () =>
                BATTLE.fighting ||
                this.current === this.modes.shadow ||
                (this.modes.hunt.fighting && !this.gear?.active),
            scene: BATTLE.scene,
            latency: this.latency,
            send: (input) => (this.current === this.modes.shadow ? this.modes.shadow.send(input) : BATTLE.send(input)),
            onCommand: (action) => {
                if (action === 'mute') {
                    this.toggleMute();
                } else if (action === 'shadow') {
                    this.toggleShadow();
                } else {
                    this.current?.command(action);
                }
            },
            onGesture: () => sound.unlock(),
        });
        this.gear = new GearMenu(this);
        this.altar = new Altar(this);
        this.race = new SoloRace(this);
        this.shadowUI = new ShadowUI(this);
        this.muteButton = document.querySelector('#mute');
        this.muteButton.addEventListener('click', () => this.toggleMute());
        this.#showMute();
    }

    #showMute() {
        this.muteButton.textContent = this.records.data.muted ? '소리 켜기' : '소리 끄기';
    }

    toggleMute() {
        const MUTED = !this.records.data.muted;
        this.sound.setMuted(MUTED);
        this.records.setMuted(MUTED);
        this.#showMute();
    }

    toggleShadow() {
        if (!this.practice) {
            this.modes.shadow.toggle();
        }
    }

    /** @param {'intro' | 'village' | 'hunt' | 'battle' | 'shadow' | 'ending'} name */
    go(name) {
        this.altar.close();
        this.gear.close(false);
        this.current?.exit();
        if (name === 'battle' || name === 'shadow') {
            this.modes.hunt.note.hidden = true;
        }
        this.#name = name;
        this.current = this.modes[name];
        this.current.enter();
        this.#dressPage();
    }

    /** 장면에 따라 커서와 터치 버튼을 바꿉니다. */
    #dressPage() {
        const { classList: CLASSES, dataset: DATA } = document.body;
        DATA.mode = this.#name;
        CLASSES.toggle(
            'playing',
            this.battle.fighting || this.modes.hunt.fighting || this.current === this.modes.shadow,
        );
        CLASSES.toggle('walking', this.current.walking);
    }

    frame(dt) {
        if (!this.current) {
            return;
        }
        if (this.practice) {
            this.current.frame(dt);
            this.#dressPage();
            this.stage.render();
            return;
        }
        this.race.update();
        this.modes.hunt.sync(dt, this.#name);
        this.modes.shadow.sync();
        this.current.frame(dt);
        this.gear.update();
        this.altar.update();
        this.shadowUI.update();
        this.#dressPage();
        this.stage.render();
        this.latency?.rendered(this.battle);
    }

    async beginPractice(onError) {
        this.practice = true;
        this.practiceReady = this.battle.connect(onError);
        await this.practiceReady;
        if (this.practice) {
            this.go('village');
        }
    }

    async endPractice() {
        if (!this.practice) {
            return;
        }
        await this.practiceReady.catch(() => {});
        this.current?.exit();
        this.current = null;
        this.controls.reset();
        this.battle.host?.close();
        this.battle.host = null;
        this.battle.match = null;
        this.practice = false;
        document.body.classList.remove('playing', 'walking');
        delete document.body.dataset.mode;
    }

    /** 문제를 살필 때 콘솔에서 읽는 값입니다. */
    status() {
        const motion = this.battle.scene.motion;
        return {
            mode: this.#name,
            product: { ...document.querySelector('#product').dataset },
            latency: this.latency?.snapshot(),
            motion: motion && { hero: motion.hero.action, boss: motion.boss?.action },
            simulation: this.battle.host?.mode,
            practice: this.practice,
            match: structuredClone(this.battle.match),
            draws: this.stage.stats.snapshot(),
            droppedPaint: this.stage.effects.paint.dropped,
            sound: this.sound.snapshot(),
            view: structuredClone(this.battle.view),
            records: structuredClone(this.records.data),
            village: this.modes.village.status(),
            ending: this.modes.ending.status(),
        };
    }
}

/** 브라우저는 누르기 전에는 소리를 내지 않으므로, 시작 버튼을 한 번 받습니다. */
async function play() {
    const RECORDS = await Records.open();
    const SOUND = createSound({ muted: RECORDS.data.muted });
    const [ASSETS] = await Promise.all([loadAssets(), SOUND.loadMusic()]);
    const STAGE = new Stage(canvas, ASSETS, { seed: Math.floor(Math.random() * 2 ** 32) });
    fitScreen(STAGE);
    const GAME = new Game({ stage: STAGE, records: RECORDS, sound: SOUND });

    if (HumanDemoRecorder.enabled(location)) {
        const PRODUCT = document.querySelector('#product').dataset;
        GAME.demoRoundOffset = HumanDemoRecorder.roundOffset(location);
        GAME.demoRecorder = new HumanDemoRecorder({
            version: PRODUCT.version,
            build: PRODUCT.build,
            sourceBase: '07715f57d570bce14b4cea21f9ed6e752eca7d80',
            gameKit: '0.87.5',
            pace: HumanDemoRecorder.pace(location),
            clock: 'fixed-logical-tick-paced-wall',
        });
        GAME.demoRecorder.expose();
        GAME.demoRecorder.mount((intent) => {
            if (!GAME.practice && !GAME.online && !GAME.latency) {
                GAME.battle.host?.send({ type: 'research-human-demo-clock', intent });
            }
        });
    }

    await STAGE.warmUp();

    const pause = () => {
        GAME.walk.stop();
        if (GAME.battle.fighting) {
            GAME.battle.pause();
        }
    };
    addEventListener('blur', pause);
    document.addEventListener('visibilitychange', () => {
        SOUND.setHidden(document.hidden);
        if (document.hidden) {
            pause();
        }
    });
    canvas.addEventListener('webglcontextlost', (event) => {
        event.preventDefault();
        pause();
        fail('그래픽 장치 연결이 끊겼습니다. 새로고침해 주세요.', new Error('webglcontextlost'));
    });

    if (measuring) {
        startButton.textContent = '입력 측정 시작 · 전적 저장 안 함';
    }
    let practicePending = null;
    const practice = {
        async enter() {
            if (!practicePending) {
                practicePending = GAME.beginPractice((error) => console.error(error));
                await SOUND.unlock();
            }
            try {
                await practicePending;
            } catch (error) {
                await this.leave();
                throw error;
            }
        },
        async leave() {
            if (!practicePending) {
                return;
            }
            await GAME.endPractice();
            practicePending = null;
        },
        switch(weapon) {
            if (!GAME.practice || !GAME.current) {
                return;
            }
            GAME.practiceWeapon = weapon;
            GAME.go(GAME.current === GAME.modes.village ? 'battle' : 'village');
        },
    };
    let lastMs = performance.now();
    let nextMs = lastMs;
    requestAnimationFrame(function frame(nowMs) {
        requestAnimationFrame(frame);
        // 다음 표시 시각을 누적해 60 Hz 화면에서 반올림 오차로 프레임을 거르지 않습니다.
        if (nowMs + 0.5 < nextMs) {
            return;
        }
        nextMs += (1 + Math.floor((nowMs + 0.5 - nextMs) / FRAME_MS)) * FRAME_MS;
        const DT = Math.min(MAX_FRAME_MS, Math.max(0, nowMs - lastMs)) / 1000;
        lastMs = nowMs;
        GAME.frame(DT);
    });
    globalThis.bearoStatus = () => GAME.status();
    GAME.online = await chooseSession(gate, measuring, practice);
    await practice.leave();
    document.body.classList.toggle('online', !!GAME.online);
    await GAME.battle.connect((error) => fail('전투 실행부에 문제가 생겼습니다. 새로고침해 주세요.', error));
    if (GAME.online) {
        GAME.online.attach(GAME.battle.host);
        addEventListener('pagehide', () => GAME.online.close(), { once: true });
    }
    await SOUND.unlock();
    if (GAME.online?.init.roomMeta?.resumed) {
        GAME.controls.reset();
        // Restore the confirmed participant location, not a new village spawn.
        while (!GAME.online.finished) {
            const match = GAME.battle.match;
            if (
                match?.net?.ready &&
                match.net.confirmedTick > 0 &&
                !match.net.paused &&
                match.net.activeIds.includes(match.localId)
            ) {
                const self = match.world.players.find((p) => p.id === match.localId);
                GAME.resumeEntering = true;
                GAME.go(
                    self?.place === 'field'
                        ? 'hunt'
                        : self?.place === 'castle'
                          ? 'battle'
                          : self?.place === 'shadow'
                            ? 'shadow'
                            : 'village',
                );
                GAME.resumeEntering = false;
                break;
            }
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }
    } else {
        GAME.go(measuring ? 'battle' : GAME.online || RECORDS.data.introSeen ? 'village' : 'intro');
    }
    gate.hidden = true;
}

if (!installDebugHost({ scenes: DEBUG_SCENES })) {
    play().catch((error) => fail('게임을 시작하지 못했습니다. WebGL2를 지원하는 최신 브라우저가 필요합니다.', error));
}
