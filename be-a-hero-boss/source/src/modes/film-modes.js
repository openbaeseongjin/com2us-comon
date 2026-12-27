// 오프닝과 엔딩을 재생하고, 음악과 글자를 장면에 맞춥니다.
import { clock } from '../records.js';
import { EndingScene } from '../scenes/ending.js';
import { IntroScene } from '../scenes/intro.js';
import { ease } from '../view/space.js';

const SKIPS = new Set(['confirm', 'cancel', 'dodge']);
const FAREWELL_SECONDS = 0.9;
const MUSIC_FADE_MS = 200;
const HELP = {
    mouse: 'WASD 왕좌를 향해 걷기   ·   Shift 달리기   ·   Esc 건너뛰기',
    touch: '왼쪽을 끌어 왕좌를 향해 걷기',
};

export class IntroMode {
    walking = false;

    /** @param {import('../main.js').Game} game */
    constructor(game) {
        this.game = game;
        this.scene = new IntroScene(game.stage);
    }

    enter() {
        const { film: FILM } = this.game;
        this.scene.enter();
        this.playing = false;
        FILM.shown = true;
        FILM.reset('opening');
        FILM.onSkip = () => this.#finish();
    }

    exit() {
        this.game.film.shown = false;
        this.game.sound.stopMusic(MUSIC_FADE_MS);
    }

    #finish() {
        this.game.records.markIntroSeen();
        this.game.go('village');
    }

    command(action) {
        if (SKIPS.has(action) && this.scene.state().time > 0.3) {
            this.#finish();
        }
    }

    frame(dt) {
        const { film: FILM, sound: SOUND, controls: CONTROLS } = this.game;
        this.scene.update(dt, this.playing ? SOUND.musicTime('intro') : null);
        if (this.scene.finished) {
            this.#finish();
            return;
        }
        const STATE = this.scene.state();
        if (!this.playing && STATE.time >= 0) {
            this.playing = true;
            SOUND.startMusic('intro');
        }
        showIntro(FILM, STATE);
        FILM.skip(CONTROLS.isTouch() ? '건너뛰기' : 'Esc 건너뛰기');
    }
}

export function showIntro(film, state) {
    if (!state.title) {
        film.card(null);
        film.playShot(state);
        return;
    }
    const OUTRO = ease(state.left / FAREWELL_SECONDS);
    film.black(1);
    film.caption(null, 0);
    film.card({
        title: 'BE A HERO',
        below: '오직 하나의 용사',
        first: ease((state.local - 0.15) / 0.5) * OUTRO,
        second: ease((state.local - 1.4) / 0.9) * OUTRO,
    });
}

export class EndingMode {
    /** @param {import('../main.js').Game} game */
    constructor(game) {
        this.game = game;
        this.scene = new EndingScene(game.stage, game.walk);
    }

    get walking() {
        return this.scene.part === 'walk';
    }

    enter() {
        const { film: FILM, records: RECORDS, sound: SOUND } = this.game;
        this.game.walk.enter('ending');
        this.scene.enter(RECORDS.championName);
        this.part = this.scene.part;
        FILM.shown = true;
        FILM.reset('hero');
        FILM.onSkip = () => this.#skip();
        FILM.onPrompt = () => this.scene.sit();
        SOUND.startMusic('walk');
    }

    exit() {
        this.game.walk.leave();
        this.scene.exit();
        this.game.film.shown = false;
        this.game.sound.stopMusic(MUSIC_FADE_MS);
    }

    status() {
        const { part, time, heroAt } = this.scene;
        return { part, time, ...heroAt };
    }

    #skip() {
        if (this.scene.part === 'reveal') {
            this.scene.beginWalk();
        } else {
            this.game.go('village');
        }
    }

    command(action) {
        const { scene: SCENE } = this;
        const STARTED = SCENE.time > 0.7;
        if (action === 'cancel') {
            if (SCENE.part !== 'reveal' || STARTED) {
                this.game.go('village');
            }
        } else if (SCENE.part === 'walk') {
            if (action === 'interact' || action === 'confirm') {
                SCENE.sit();
            }
        } else if (SKIPS.has(action) || action === 'tap') {
            if (SCENE.part === 'reveal' && STARTED && action !== 'tap') {
                SCENE.beginWalk();
            } else if (SCENE.titleTime > 1) {
                this.game.go('village');
            }
        }
    }

    frame(dt) {
        const { film: FILM, sound: SOUND, controls: CONTROLS, records: RECORDS } = this.game;
        const { scene: SCENE } = this;
        SCENE.update(dt, CONTROLS.move());
        if (SCENE.finished) {
            this.game.go('village');
            return;
        }
        if (this.part !== SCENE.part) {
            this.part = SCENE.part;
            if (SCENE.part === 'crowning') {
                SOUND.stopMusic(1250);
                SOUND.startMusic('crown');
            }
        }
        showEnding(FILM, SCENE, RECORDS, CONTROLS.isTouch());
    }
}

/** 걷는 동안에는 검은 띠가 열립니다. */
function barsOf({ part, time }) {
    if (part === 'walk') {
        return 1 - ease(time / 0.8);
    }
    return part === 'crowning' && time < 0.6 ? ease(time / 0.6) : 1;
}

export function showEnding(film, scene, records, touch) {
    const WALKING = scene.part === 'walk';
    const { graves: GRAVES, champion: CHAMPION } = records.data;
    film.black(scene.black);
    film.bars(barsOf(scene));
    film.parts.elements.caption.classList.toggle('high', WALKING);
    if (scene.titleTime >= 0) {
        const OUTRO = ease(scene.titleLeft / FAREWELL_SECONDS);
        film.caption(null, 0);
        film.skip(null);
        film.black(1);
        film.card({
            above: '잿빛 마을의 영웅',
            title: scene.name,
            below: statsOf(CHAMPION),
            action: touch ? '화면을 눌러 마을로 돌아가기' : 'Enter · 마을로 돌아가기',
            first: ease((scene.titleTime - 0.1) / 0.6) * OUTRO,
            second: ease((scene.titleTime - 1.1) / 0.8) * OUTRO,
        });
        return;
    }
    film.caption(scene.caption, ease((scene.captionAge - 0.15) / 0.6) * (1 - scene.black));
    film.banner(scene.name, scene.nameTime < 0 ? 0 : ease((scene.nameTime - 0.5) / 0.8) * (1 - scene.black));
    film.prompt(scene.canSit ? `${touch ? '' : 'E · '}영웅의 왕좌에 앉기` : null);
    film.help(WALKING ? HELP[touch ? 'touch' : 'mouse'] : null);
    const [KEY, SKIP] = scene.part === 'reveal' ? ['Enter', '넘기기'] : ['Esc', '건너뛰기'];
    if (touch) {
        film.skip(SKIP);
    } else {
        film.skip(WALKING ? null : `${KEY} ${SKIP}`);
    }
    const STONES = WALKING ? scene.nameStones() : [];
    const SHOWN = Math.min(STONES.length, GRAVES.length);
    film.names(SHOWN ? GRAVES.slice(-SHOWN) : [], STONES, scene.stage.camera);
}

function statsOf(champion) {
    if (!champion) {
        return '';
    }
    const { test, seconds, hitsTaken, parries } = champion;
    return test
        ? '테스트 즉시 클리어'
        : `격파 시간 ${clock(seconds)}   ·   피격 ${hitsTaken}회   ·   패링 ${parries}회`;
}
