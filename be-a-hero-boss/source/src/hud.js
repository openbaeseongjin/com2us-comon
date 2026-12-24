// 체력·기력·예고 글자와 시작·결과 화면입니다. 값이 바뀐 요소만 고칩니다.
import * as THREE from 'three';
import { BOSS_ATTACKS, PARRY } from './sim/core.js';
import { RESULT_DELAY_MS } from './sim/runtime.js';

const HERO_NAME = '용사';
const PATTERN_NAMES = { cleave: '전방 베기', rush: '돌진', wave: '충격파', smash: '잿불 낙인', cross: '십자 베기' };
const PHASES = ['PHASE I · 잿빛 파수꾼', 'PHASE II · 깨어난 분노', 'PHASE III · 최후의 광란'];
const LOW_STAMINA = 30;
const COLORS = { yellow: 'var(--yellow)', red: 'var(--red)', open: 'rgb(168 255 204)', muted: 'var(--muted)' };
const HELP = {
    mouse: 'WASD 이동 · 마우스 조준 · 좌클릭 베기 · Shift+좌클릭 강공격 · 우클릭 / F 패링 · Space 회피 · P 일시정지 · M 소리',
    touch: '왼쪽을 끌어 이동 · 오른쪽 버튼으로 공격, 패링, 회피 · 조준은 파수꾼을 자동으로 향합니다',
};

export function clock(seconds) {
    const TOTAL = Math.floor(seconds);
    return `${String(Math.floor(TOTAL / 60)).padStart(2, '0')}:${String(TOTAL % 60).padStart(2, '0')}`;
}

function cueOf({ boss, hero }) {
    if (boss.state === 'windup' || boss.state === 'active') {
        const { parryable: PARRYABLE } = BOSS_ATTACKS[boss.pattern];
        const NEXT = boss.state === 'windup' && boss.combo > 0 ? ` · 후속 ${boss.combo}회` : '';
        return {
            text: `${PARRYABLE ? '패링 가능' : '회피 필수'} · ${PATTERN_NAMES[boss.pattern]}${NEXT}`,
            color: PARRYABLE ? COLORS.yellow : COLORS.red,
            timing: boss.state === 'windup' ? 1 - boss.timer / boss.duration : 0,
        };
    }
    if (boss.state === 'recovery') {
        return {
            text: boss.parried ? '패링 성공 · 보스 경직' : '빈틈 · 공격할 기회입니다',
            color: COLORS.open,
            timing: boss.timer / boss.duration,
        };
    }
    const TIRED = hero.stamina < LOW_STAMINA;
    return { text: TIRED ? '기력 부족 · 공격을 멈추고 회복하세요' : '', color: COLORS.muted, timing: 0 };
}

function parryStateOf(hero) {
    if (hero.parryFlash > 0) {
        return ['패링 성공', true];
    }
    if (hero.parry > 0) {
        return ['패링 발동', true];
    }
    if (hero.parryRecovery > 0) {
        return ['자세 회복', false];
    }
    if (hero.parryCooldown > 0) {
        return [`${hero.parryCooldown.toFixed(1)}초`, false];
    }
    return hero.stamina < PARRY.cost ? ['기력 부족', false] : ['준비 완료', true];
}

export class Hud {
    #values = new Map();
    #floating = [];
    #flash = 0;
    #point = new THREE.Vector3();
    deathCause = 'cleave';

    /** @param {HTMLElement} root index.html의 #hud */
    constructor(root) {
        this.parts = Object.fromEntries([...root.querySelectorAll('[data-hud]')].map((el) => [el.dataset.hud, el]));
        this.resize();
    }

    resize() {
        // 원본 화면은 높이를 1080칸으로 나눠 그립니다. 작은 화면에서는 글자를 읽을 만큼 키웁니다.
        const UNIT = Math.max(innerHeight / 1080, Math.min(innerWidth, innerHeight) < 500 ? 0.6 : 0.55);
        document.documentElement.style.setProperty('--u', `${UNIT}px`);
    }

    #set(name, property, value) {
        const KEY = `${name}.${property}`;
        if (this.#values.get(KEY) === value) {
            return;
        }
        this.#values.set(KEY, value);
        const PART = this.parts[name];
        if (property === 'text') {
            PART.textContent = value;
        } else if (property === 'hidden') {
            PART.hidden = value;
        } else {
            PART.style.setProperty(property, value);
        }
    }

    #bar(name, ratio) {
        this.#set(name, '--value', Math.max(0, Math.min(1, ratio)).toFixed(4));
    }

    hurt() {
        this.#flash = 0.35;
    }

    setMuted(muted) {
        this.#set('mute', 'text', muted ? '소리 켜기' : '소리 끄기');
    }

    /** @param {{ attempts: number, clears: number, bestMs: number | null }} record */
    update(view, record, touch, dt) {
        const FIGHTING = view.state !== 'title';
        this.#set('fight', 'hidden', !FIGHTING);
        this.#set('pause', 'hidden', view.state !== 'playing');
        if (FIGHTING) {
            this.#updateFight(view);
        }
        this.#updatePanel(view, record, touch);
        this.#flash = Math.max(0, this.#flash - dt);
        this.#set('flash', 'opacity', (this.#flash * 0.8).toFixed(3));
    }

    #updateFight(view) {
        const { boss: BOSS, hero: HERO } = view;
        const HEALTH = BOSS.hp / BOSS.maxHp;
        this.#set('phase', 'text', PHASES[BOSS.phase - 1]);
        this.#set('phase', 'color', BOSS.phase === 3 ? COLORS.red : 'var(--gold)');
        this.#bar('bossHp', HEALTH);
        this.#set('bossPercent', 'text', `${(HEALTH * 100).toFixed(1)}%`);
        this.#set('time', 'text', clock(view.time));

        const CUE = view.status === 'fighting' ? cueOf(view) : { text: '', timing: 0 };
        this.#set('cue', 'text', CUE.text);
        if (CUE.text) {
            this.#set('cueArea', '--cue', CUE.color);
        }
        this.#set('timing', 'hidden', CUE.timing <= 0);
        this.#bar('timing', CUE.timing);

        this.#set('heroName', 'text', HERO_NAME);
        this.#bar('heroHp', HERO.hp / HERO.maxHp);
        this.#bar('stamina', HERO.stamina / 100);
        this.#set('stamina', '--color', HERO.stamina < LOW_STAMINA ? 'rgb(217 140 64)' : 'rgb(107 184 133)');
        const [PARRY_TEXT, READY] = parryStateOf(HERO);
        this.#set('parry', 'text', `패링 · ${PARRY_TEXT}`);
        this.#set('parry', 'color', READY ? COLORS.yellow : COLORS.muted);
        this.#set('parries', 'text', `성공 ${view.parries}회`);
        this.#set('test', 'hidden', view.status !== 'fighting');
    }

    #updatePanel(view, record, touch) {
        const PANEL = this.#panelOf(view, record, touch);
        this.#set('panel', 'hidden', !PANEL);
        this.#set('help', 'hidden', view.state !== 'title');
        if (!PANEL) {
            return;
        }
        this.#set('panel', '--accent', PANEL.accent ?? 'var(--gold)');
        for (const NAME of ['eyebrow', 'title', 'body', 'action']) {
            this.#set(NAME, 'text', PANEL[NAME]);
        }
        this.#set('help', 'text', touch ? HELP.touch : HELP.mouse);
    }

    #panelOf(view, record, touch) {
        const confirm = (text) => `${touch ? '화면을 누르면' : 'Enter 또는 클릭'} · ${text}`;
        const LATE = view.stateTimeMs > (RESULT_DELAY_MS[view.state] ?? 0);
        const PANELS = {
            title: () => ({
                eyebrow: 'CHAPTER 01 · THE FIRST GUARDIAN',
                title: '잊힌 자의 정원',
                body: record.bestMs
                    ? `도전 ${record.attempts}회 · 격파 ${record.clears}회 · 최고 기록 ${clock(record.bestMs / 1000)}`
                    : '잿빛 파수꾼이 기다리고 있습니다. 한 번의 피격으로 사망합니다.',
                action: confirm('파수꾼에게 도전'),
            }),
            paused: () => ({
                eyebrow: 'TAKE A BREATH',
                title: '잠시 숨을 고르세요',
                body: '전투가 멈췄습니다.',
                action: touch ? '화면을 누르면 · 계속하기' : 'P 또는 클릭 · 계속하기',
            }),
            dead: () => ({
                eyebrow: 'ANOTHER NAME IN THE DUST',
                title: '이름 하나가 무덤에 새겨졌다',
                body: [
                    HERO_NAME,
                    `사인 ${PATTERN_NAMES[this.deathCause] ?? '알 수 없음'}`,
                    `도전 시간 ${clock(view.time)}`,
                    `남은 보스 체력 ${Math.ceil((view.boss.hp / view.boss.maxHp) * 100)}%`,
                ].join(' · '),
                action: confirm('다시 도전'),
                accent: 'var(--red)',
            }),
            won: () => ({
                eyebrow: 'A HERO HAS RISEN',
                title: '마을은 당신을 기억할 것이다',
                body: `격파 시간 ${clock(view.time)} · 피격 ${view.hitsTaken}회 · 패링 ${view.parries}회`,
                action: confirm('다시 도전'),
            }),
        };
        return LATE ? PANELS[view.state]?.() : undefined;
    }

    /** 3D 위치에 떠오르는 글자를 화면에 맞춰 놓습니다. */
    placeTexts(texts, camera) {
        while (this.#floating.length < texts.length) {
            const EL = document.createElement('span');
            this.parts.texts.append(EL);
            this.#floating.push(EL);
        }
        this.#floating.forEach((el, i) => {
            const TEXT = texts[i];
            const AT = TEXT && this.#point.copy(TEXT.position).project(camera);
            el.hidden = !AT || AT.z > 1;
            if (el.hidden) {
                return;
            }
            if (el.textContent !== TEXT.text) {
                el.textContent = TEXT.text;
            }
            el.style.color = TEXT.color;
            el.style.fontSize = `calc(${TEXT.size} * var(--u))`;
            el.style.opacity = Math.min(1, TEXT.life * 3).toFixed(2);
            const [X, Y] = [((AT.x + 1) / 2) * innerWidth, ((1 - AT.y) / 2) * innerHeight];
            el.style.transform = `translate(${X.toFixed(1)}px, ${Y.toFixed(1)}px) translate(-50%, -100%)`;
        });
    }
}
