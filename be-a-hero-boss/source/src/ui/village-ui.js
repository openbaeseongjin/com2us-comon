// 마을의 글자와 창입니다. 장소 이름표, 말 걸기 안내, 이름 입력, 무덤과 영웅의 목록을 그립니다.
import { gearStats } from '../sim/gear.js';
import { POWERS } from '../sim/offerings.js';
import { NAME_LIMIT } from '../records.js';
import { Parts, toScreen } from './parts.js';
import { VillageMap } from './village-map.js';

const NOTICE_SECONDS = 4.5;
const ROWS_SHOWN = 6;
/** 이름표가 덮지 않아야 할 위쪽 제목 줄과 용사의 몸(1080칸 기준) */
const HEADER_HEIGHT = 122;
const HERO_BOX = { left: 45, top: 75, width: 90, height: 170 };
/** 이름표끼리 띄우는 간격(px)과, 겹칠 때 위로 옮겨 볼 횟수 */
const LABEL_GAP = 6;
const LABEL_MOVES = 5;
/** 멀리서도 늘 이름을 보여 주는 마을 사람 */
const NPCS = new Set(['smith', 'elder']);
const FOREVER = '\u00a0';

/**
 * @typedef {object} Panel
 * @property {string} eyebrow
 * @property {string} title
 * @property {string} [body] 줄바꿈으로 문장을 나눕니다.
 * @property {string[][]} [rows] 이름, 설명, 오른쪽 글자
 * @property {string} [empty] 목록이 비었을 때의 글
 * @property {{ value: string, submit: (name: string) => void }} [entry] 이름 입력칸
 * @property {{ label: string, code: string, run: () => void, silent?: boolean }[]} actions 첫 번째가 주 버튼입니다.
 */

export class VillageUi {
    /** @type {Panel | null} */
    #panel = null;
    #noticeAge = 0;
    #submitting = false;
    #listeners = new AbortController();
    #panelListeners;
    #focusFrame;
    #submitTimer;

    /** @param {HTMLElement} root index.html의 #village */
    constructor(root, labels) {
        this.root = root;
        this.parts = new Parts(root);
        this.map = new VillageMap(this.parts.elements.map);
        this.labels = labels.map((label) => {
            const EL = document.createElement('div');
            const [TITLE, SUBTITLE] = [document.createElement('strong'), document.createElement('span')];
            TITLE.textContent = label.title;
            EL.append(TITLE, SUBTITLE);
            this.parts.elements.labels.append(EL);
            return { ...label, el: EL, subtitle: SUBTITLE };
        });
        const { entry: ENTRY, rows: ROWS } = this.parts.elements;
        const { signal } = this.#listeners;
        addEventListener('keydown', (event) => this.#key(event), { capture: true, signal });
        ENTRY.maxLength = NAME_LIMIT;
        ROWS.addEventListener('scroll', () => this.#countRows(), { signal });
    }

    dispose() {
        this.#listeners.abort();
        this.shown = false;
        this.parts.elements.labels.replaceChildren();
        this.parts.elements.rowList.replaceChildren();
        this.parts.elements.actions.replaceChildren();
        this.labels.length = 0;
    }

    set shown(value) {
        this.root.hidden = !value;
        if (!value) {
            this.close();
        }
    }

    get busy() {
        return this.#panel !== null;
    }

    // ------------------------------------------------------------ 창

    /** @param {Panel} panel @param {boolean} touch */
    open(panel, touch) {
        this.#cancelPanel();
        this.#panelListeners = new AbortController();
        const { rowList: LIST, actions: ACTIONS, entry: ENTRY, rows: ROWS } = this.parts.elements;
        this.#panel = panel;
        this.#submitting = false;
        this.parts.set('panelEyebrow', 'text', panel.eyebrow);
        this.parts.set('panelTitle', 'text', panel.title);
        const BODY = panel.rows ? panel.rows.length === 0 && panel.empty : panel.body;
        this.parts.set('panelBody', 'hidden', !BODY);
        this.parts.set('panelBody', 'text', BODY || FOREVER);
        this.parts.set('rows', 'hidden', !panel.rows?.length);
        LIST.replaceChildren(...(panel.rows ?? []).map(createRow));
        this.parts.set('entry', 'hidden', !panel.entry);
        ACTIONS.replaceChildren(
            ...panel.actions
                .filter(({ silent }) => !silent)
                .map((action) => {
                    const BUTTON = document.createElement('button');
                    BUTTON.type = 'button';
                    BUTTON.textContent = touch ? action.label.replace(/ \([^)]*\)$/, '') : action.label;
                    BUTTON.addEventListener('click', () => this.#run(action), { signal: this.#panelListeners.signal });
                    return BUTTON;
                }),
        );
        this.parts.set('shade', 'hidden', false);
        ROWS.scrollTop = 0;
        this.#countRows();
        if (panel.entry) {
            ENTRY.value = panel.entry.value;
            // 창을 연 N 글자가 이름에 들어가지 않게 다음 화면에서 입력을 받습니다.
            this.#focusFrame = requestAnimationFrame(() => {
                ENTRY.focus();
                ENTRY.select();
            });
        }
    }

    close() {
        this.#cancelPanel();
        this.#panel = null;
        this.parts.set('shade', 'hidden', true);
        this.parts.elements.entry.blur();
    }

    #cancelPanel() {
        this.#panelListeners?.abort();
        cancelAnimationFrame(this.#focusFrame);
        clearTimeout(this.#submitTimer);
    }

    #run(action) {
        if (this.#panel?.entry && action === this.#panel.actions[0]) {
            this.#submit();
        } else {
            action.run();
        }
    }

    /** 한글은 마지막 글자가 조합 중일 수 있어, 글자가 완성된 뒤에 이름을 읽습니다. */
    #submit(composing = false) {
        const { entry: ENTRY } = this.parts.elements;
        if (this.#submitting) {
            return;
        }
        this.#submitting = true;
        const PANEL = this.#panel;
        const finish = () => {
            this.#submitTimer = setTimeout(() => {
                this.#submitting = false;
                const NAME = ENTRY.value.trim();
                if (this.#panel === PANEL && NAME) {
                    PANEL.entry.submit(NAME);
                }
            });
        };
        if (composing) {
            ENTRY.addEventListener('compositionend', finish, { once: true, signal: this.#panelListeners.signal });
        } else {
            finish();
        }
    }

    #key(event) {
        if (!this.#panel) {
            return;
        }
        // 창이 열려 있는 동안 누른 키는 게임으로 넘기지 않습니다.
        event.stopImmediatePropagation();
        const { entry, actions } = this.#panel;
        const CODE = event.code === 'NumpadEnter' ? 'Enter' : event.code;
        if (CODE === 'Tab') {
            return;
        }
        if (entry && CODE === 'Enter') {
            const ON_BUTTON = document.activeElement?.tagName === 'BUTTON';
            if (!ON_BUTTON && !event.repeat) {
                this.#submit(event.isComposing);
            }
            return;
        }
        if (event.isComposing || event.repeat) {
            return;
        }
        if (CODE === 'Enter' && this.parts.elements.actions.contains(document.activeElement)) {
            return;
        }
        const ACTION = actions.find(({ code }) => code === CODE);
        if (ACTION && (!entry || CODE === 'Escape')) {
            event.preventDefault();
            ACTION.run();
            return;
        }
        const STEP = { ArrowDown: 1, KeyS: 1, ArrowUp: -1, KeyW: -1 }[CODE];
        if (STEP && !entry) {
            event.preventDefault();
            this.parts.elements.rows.scrollBy({ top: STEP * this.#rowHeight() });
        }
    }

    #rowHeight() {
        return this.parts.elements.rowList.firstElementChild?.offsetHeight ?? 1;
    }

    #countRows() {
        const COUNT = this.#panel?.rows?.length ?? 0;
        this.parts.set('rowCount', 'hidden', COUNT <= ROWS_SHOWN);
        if (COUNT > ROWS_SHOWN) {
            const { rows: ROWS } = this.parts.elements;
            const FIRST = Math.min(COUNT - ROWS_SHOWN, Math.round(ROWS.scrollTop / this.#rowHeight())) + 1;
            this.parts.set('rowCount', 'text', `${FIRST}–${FIRST + ROWS_SHOWN - 1} / ${COUNT} · ↑↓ 또는 휠`);
        }
    }

    // ------------------------------------------------------------ 늘 보이는 글자

    /**
     * @param {import('../scenes/village.js').VillageScene} scene
     * @param {import('../records.js').Records} records
     * @param {{ fade: number, touch: boolean, dt: number }} state fade는 장면이 바뀔 때의 어둠
     */
    update(scene, records, { adventurer, offerings, occupied, online, fade, touch, dt }) {
        const { data: DATA, displayName: NAME } = records;
        const HERO = DATA.champion ? `마을의 영웅 ${DATA.champion.name}` : '아직 영웅이 없습니다';
        const memorial = !online && !!DATA.champion;
        this.parts.set('newRound', 'hidden', !memorial || this.busy);
        this.parts.set('newRound', 'text', touch ? '새 판 시작' : 'R · 새 판 시작');
        const stats = adventurer && gearStats(adventurer);
        const powers = Object.values(offerings ?? {})
            .filter(Boolean)
            .map((id) => POWERS[id].boss);
        this.parts.set(
            'round',
            'text',
            memorial
                ? '경쟁 종료 · 영웅 기록'
                : adventurer
                  ? `체력 ${adventurer.hp}/${stats.maxHp} · 공격력 +${stats.power}% · 붉은 첨탑 방향으로 출발`
                  : '안전 지역',
        );
        this.parts.set('name', 'text', NAME);
        this.parts.set('summary', 'text', `무덤 ${DATA.graves.length} · ${HERO}`);
        this.parts.fade('fade', fade);

        const { nearby: NEARBY } = scene;
        const { camera: CAMERA } = scene.stage;
        const manual = NEARBY?.action && !NEARBY.title;
        this.parts.set('prompt', 'hidden', this.busy || !manual);
        if (manual) {
            const action = memorial && ['smith', 'altar'].includes(NEARBY.id) ? '회차 기록 보기' : NEARBY.action;
            this.parts.set('prompt', 'text', touch ? action : `E · ${action}`);
        }
        this.parts.set('buttons', 'hidden', this.busy || !touch);

        this.parts.set('map', 'hidden', this.busy);
        if (!this.busy) {
            this.map.draw(scene.blocks, scene.village, NEARBY?.id);
        }

        const { feet: FEET, body: BODY } = scene.heroAnchors();
        const UNDER = toScreen(FEET, CAMERA);
        this.parts.set('heroName', 'hidden', this.busy || !UNDER);
        if (UNDER) {
            this.parts.set('heroName', 'text', NAME);
            this.parts.set(
                'heroName',
                'transform',
                `translate(${UNDER.x.toFixed(1)}px, ${UNDER.y.toFixed(1)}px) translateX(-50%)`,
            );
        }
        this.#placeLabels(
            { champion: online ? null : DATA.champion, graves: DATA.graves, occupied, powers },
            NEARBY,
            CAMERA,
            toScreen(BODY, CAMERA),
        );
        this.#showNotice(records, dt);
    }

    #subtitleOf(landmark, { champion, graves, powers }) {
        return {
            altar: champion ? '경쟁 종료' : powers.length ? `권능 ${powers.length} / 3` : '무기 헌납',
            monument: champion ? champion.name : '아직 영웅이 없다',
            graves: `${graves.length}개의 기록`,
        }[landmark];
    }

    #placeLabels(data, nearby, camera, hero) {
        const UNIT = parseFloat(document.documentElement.style.getPropertyValue('--u'));
        const placed = [];
        // 말을 걸 수 있는 곳, 마을 사람, 가까운 곳 순으로 자리를 먼저 잡습니다.
        const rank = ({ landmark }) => (landmark === nearby?.id ? 0 : NPCS.has(landmark) ? 1 : 2);
        const priority = this.labels
            .slice()
            .sort((a, b) => rank(a) - rank(b) || camera.position.distanceTo(a.at) - camera.position.distanceTo(b.at));
        if (hero) {
            const x = hero.x - HERO_BOX.left * UNIT;
            const y = hero.y - HERO_BOX.top * UNIT;
            placed.push({ x, y, right: x + HERO_BOX.width * UNIT, bottom: y + HERO_BOX.height * UNIT });
        }
        const HEADER = (this.parts.elements.buttons.hidden ? HEADER_HEIGHT : HEADER_HEIGHT + 65) * UNIT;
        for (const LABEL of priority) {
            const { el: EL, landmark, at, subtitle } = LABEL;
            const SUBTITLE = this.#subtitleOf(landmark, data);
            if (LABEL.shownSubtitle !== SUBTITLE) {
                LABEL.shownSubtitle = SUBTITLE;
                subtitle.textContent = SUBTITLE;
                LABEL.size = null;
            }
            const close = nearby?.id === landmark;
            const AT = this.busy || !hero ? null : toScreen(at, camera);
            const outside = !AT || AT.x < 0 || AT.x > innerWidth || AT.y < 0 || AT.y > innerHeight;
            if (outside || (!close && landmark === 'monument' && !data.champion)) {
                EL.hidden = true;
                continue;
            }
            if (!LABEL.size || LABEL.unit !== UNIT) {
                EL.hidden = false;
                LABEL.size = { w: EL.offsetWidth, h: EL.offsetHeight };
                LABEL.unit = UNIT;
            }
            const { w, h } = LABEL.size;
            const X = Math.max(0, Math.min(innerWidth - w, AT.x - w / 2));
            let Y = Math.min(innerHeight - h, AT.y - h / 2);
            const blocker = () =>
                placed.find(
                    (r) =>
                        X < r.right + LABEL_GAP &&
                        X + w > r.x - LABEL_GAP &&
                        Y < r.bottom + LABEL_GAP &&
                        Y + h > r.y - LABEL_GAP,
                );
            // 겹치면 숨기지 않고 먼저 놓인 이름표나 용사 위로 올립니다.
            let block = blocker();
            for (let i = 0; block && i < LABEL_MOVES; i++) {
                Y = block.y - h - LABEL_GAP;
                block = blocker();
            }
            EL.hidden = !!block || Y < HEADER;
            if (!EL.hidden) {
                placed.push({ x: X, y: Y, right: X + w, bottom: Y + h });
                EL.style.transform = `translate(${X.toFixed(1)}px, ${Y.toFixed(1)}px)`;
                EL.classList.toggle('active', close);
            }
        }
    }

    #showNotice(records, dt) {
        this.parts.set('notice', 'hidden', !records.notice);
        if (!records.notice) {
            return;
        }
        this.parts.set('notice', 'text', records.notice);
        this.#noticeAge += dt;
        if (this.#noticeAge > NOTICE_SECONDS) {
            records.notice = null;
            this.#noticeAge = 0;
        }
    }
}

function createRow([title, detail, side]) {
    const ROW = document.createElement('li');
    const [TITLE, DETAIL, SIDE] = ['strong', 'span', 'em'].map((tag) => document.createElement(tag));
    TITLE.textContent = title;
    DETAIL.textContent = detail;
    SIDE.textContent = side;
    ROW.append(TITLE, DETAIL, SIDE);
    return ROW;
}
