// 보스전의 체력·기력·예고 글자와 멈춤·결과 화면입니다.
import { clock } from '../records.js';
import { BOSS_ATTACKS, PARRY, REACTION, SMASH } from '../sim/core.js';
import { RESULT_DELAY_MS } from '../sim/runtime.js';
import { Parts, toScreen } from './parts.js';

export const PATTERN_NAMES = {
    cleave: '전방 베기',
    rush: '돌진',
    wave: '충격파',
    smash: '잿불 낙인',
    cross: '십자 베기',
};
const PHASES = ['PHASE I · 잿빛 파수꾼', 'PHASE II · 깨어난 분노', 'PHASE III · 최후의 광란'];
const LOW_STAMINA = 30;
const COLORS = { yellow: 'var(--yellow)', red: 'var(--red)', open: 'rgb(168 255 204)', muted: 'var(--muted)' };
function cueOf({ boss, hero }) {
    if (boss.state === 'windup' || boss.state === 'active') {
        const { parryable: PARRYABLE } = BOSS_ATTACKS[boss.pattern];
        const NEXT = boss.state === 'windup' && boss.combo > 0 ? ` · 후속 ${boss.combo}회` : '';
        return {
            text: `${PARRYABLE ? '패링 가능' : boss.pattern === 'smash' ? '착지 지점 이탈' : '점프로 넘기'} · ${PATTERN_NAMES[boss.pattern]}${NEXT}`,
            color: PARRYABLE ? COLORS.yellow : COLORS.red,
            timing: boss.state === 'windup' ? 1 - boss.timerMs / boss.durationMs : 0,
        };
    }
    if (hero.reaction) {
        return { text: '', timing: 0 };
    }
    if (boss.state === 'recovery') {
        if (boss.reaction === REACTION.knock || boss.reaction === REACTION.rise) {
            return {
                text: boss.reaction === REACTION.knock ? '파수꾼이 넘어졌습니다' : '파수꾼이 일어납니다',
                color: COLORS.open,
                timing: boss.timerMs / boss.durationMs,
            };
        }
        return {
            text: boss.parried ? '패링 성공 · 보스 경직' : '빈틈 · 공격할 기회입니다',
            color: COLORS.open,
            timing: boss.timerMs / boss.durationMs,
        };
    }
    const TIRED = hero.stamina < LOW_STAMINA;
    return { text: TIRED ? '기력 부족 · 공격을 멈추고 회복하세요' : '', color: COLORS.muted, timing: 0 };
}

function parryStateOf(hero) {
    if (hero.reaction) {
        return ['자세 회복', false];
    }
    if (hero.parryFlashMs > 0) {
        return ['패링 성공', true];
    }
    if (hero.parryMs > 0) {
        return ['패링 발동', true];
    }
    if (hero.parryRecoveryMs > 0) {
        return ['자세 회복', false];
    }
    if (hero.parryCooldownMs > 0) {
        return [`${(hero.parryCooldownMs / 1000).toFixed(1)}초`, false];
    }
    return hero.stamina < PARRY.cost ? ['기력 부족', false] : ['준비 완료', true];
}

const AIR_SKILLS = ['내려찍기', '관통 베기', '공중 연격'];
function comboHint(hero, touch, variant) {
    if (hero.reaction === REACTION.knock || hero.reaction === REACTION.rise) {
        return hero.reaction === REACTION.knock ? '넘어짐 · 피해 면역' : '일어서는 중 · 피해 면역';
    }
    if (hero.tiredMs > 0) {
        return '기력 부족';
    }
    const smash = touch ? '스매시' : '우클릭';
    if (hero.air === 2 || (hero.landingMs > 0 && hero.reach === 7)) {
        return '공중 내려찍기';
    }
    if (hero.air === 5) {
        return smash + ' → 공중 내려찍기';
    }
    if (hero.air) {
        return AIR_SKILLS[variant - 1];
    }
    const next = hero.follow || hero.chain;
    if (next) {
        const current = hero.chain ? hero.chain + '타' : SMASH[hero.reach].name;
        return current + '   ·   ' + smash + ' → ' + SMASH[next].name;
    }
    if (hero.attack?.heavy) {
        return SMASH[hero.reach].name;
    }
    return touch ? '베기 → 스매시' : '좌클릭 1~4회 → 우클릭 스매시';
}

export class Hud {
    #floating = [];
    #flashMs = 0;
    /** 용사를 쓰러뜨린 공격의 이름 */
    deathCause = '';

    /** @param {HTMLElement} root index.html의 #hud */
    constructor(root, measuring = false) {
        this.measuring = measuring;
        this.root = root;
        this.parts = new Parts(root);
    }

    set shown(value) {
        this.root.hidden = !value;
    }

    #set(name, property, value) {
        this.parts.set(name, property, value);
    }

    #bar(name, ratio) {
        this.#set(name, '--value', Math.max(0, Math.min(1, ratio)).toFixed(4));
    }

    hurt() {
        this.#flashMs = 350;
    }

    /** @param {string} name 용사의 이름 */
    update(view, name, touch, dt, variant = 1, sensitivity = 1) {
        const FIGHTING = view.state !== 'title';
        this.#set('fight', 'hidden', !FIGHTING);
        this.#set('pause', 'hidden', view.state !== 'playing');
        if (FIGHTING) {
            this.#updateFight(view, name);
            this.#set('combo', 'text', comboHint(view.hero, touch, variant));
            this.#set('variant', 'text', (touch ? '공중기 · ' : '1~3 공중기 · ') + AIR_SKILLS[variant - 1]);
            this.#set('camera', 'text', 'V 보스 보기　C 감도 · ' + ['낮음', '기본', '높음'][sensitivity]);
        }
        this.#updatePanel(view, name, touch);
        this.#flashMs = Math.max(0, this.#flashMs - dt * 1000);
        this.#set('flash', 'opacity', ((this.#flashMs / 1000) * 0.8).toFixed(3));
    }

    #updateFight(view, name) {
        const { boss: BOSS, hero: HERO } = view;
        const HEALTH = BOSS.hp / BOSS.maxHp;
        this.#set('phase', 'text', PHASES[BOSS.phase - 1]);
        this.#set('phase', 'color', BOSS.phase === 3 ? COLORS.red : 'var(--gold)');
        this.#bar('bossHp', HEALTH);
        this.#bar('poise', BOSS.poise / BOSS.maxPoise);
        this.#set('poiseLabel', 'text', BOSS.poise ? `강인도 ${BOSS.poise}` : '강인도 붕괴');
        this.#set('bossPercent', 'text', `${(HEALTH * 100).toFixed(1)}%`);
        this.#set('time', 'text', clock(view.timeMs / 1000));

        const CUE = view.status === 'fighting' ? cueOf(view) : { text: '', timing: 0 };
        this.#set('cue', 'text', CUE.text);
        if (CUE.text) {
            this.#set('cueArea', '--cue', CUE.color);
        }
        this.#set('timing', 'hidden', CUE.timing <= 0);
        this.#bar('timing', CUE.timing);

        this.#set('heroName', 'text', name);
        this.#bar('heroHp', HERO.hp / HERO.maxHp);
        this.#set('heroHpValue', 'text', `${HERO.hp} / ${HERO.maxHp}`);
        this.#bar('stamina', HERO.stamina / 100);
        this.#set('stamina', '--color', HERO.stamina < LOW_STAMINA ? 'rgb(217 140 64)' : 'rgb(107 184 133)');
        const [PARRY_TEXT, READY] = parryStateOf(HERO);
        this.#set('parry', 'text', `패링 · ${PARRY_TEXT}`);
        this.#set('parry', 'color', READY ? COLORS.yellow : COLORS.muted);
        this.#set('parries', 'text', `성공 ${view.parries}회`);
        this.#set('test', 'hidden', view.status !== 'fighting');
    }

    #updatePanel(view, name, touch) {
        const PANEL = this.#panelOf(view, name, touch);
        this.#set('panel', 'hidden', !PANEL);
        if (!PANEL) {
            return;
        }
        this.#set('panel', '--accent', PANEL.accent ?? 'var(--gold)');
        for (const NAME of ['eyebrow', 'title', 'body', 'action']) {
            this.#set(NAME, 'text', PANEL[NAME]);
        }
    }

    #panelOf(view, name, touch) {
        const confirm = (text) => `${touch ? '화면 터치' : 'Enter 또는 클릭'} · ${text}`;
        const LATE = view.stateTimeMs > (RESULT_DELAY_MS[view.state] ?? 0);
        if (this.measuring && view.state !== 'playing' && view.state !== 'title') {
            const paused = view.state === 'paused';
            return LATE || paused
                ? {
                      eyebrow: 'INPUT LATENCY',
                      title: '입력 반응 시간 (ms)',
                      body: touch ? '최근 120회 · 새로고침으로 초기화' : '최근 120회 · Backspace 초기화',
                      action: confirm(paused ? '계속하기' : '다시 측정'),
                      accent: 'var(--gold)',
                  }
                : undefined;
        }
        const PANELS = {
            paused: () => ({
                eyebrow: 'TAKE A BREATH',
                title: '잠시 숨을 고르세요',
                body: touch
                    ? '오른쪽 화면을 끌어 시점을 돌리세요.'
                    : 'Space 점프 · Shift 구르기 · F 패링\nV 보스 보기 · C 감도 · 휠 거리 · 1~3 공중기',
                action: touch ? '화면 터치 · 계속하기' : 'P 또는 클릭 · 계속하기',
            }),
            dead: () => ({
                eyebrow: 'ANOTHER NAME IN THE DUST',
                title: '이름 하나가 무덤에 새겨졌다',
                body: [
                    name,
                    `마지막 일격 · ${this.deathCause}   피격 ${view.hitsTaken}회`,
                    `도전 시간 ${clock(view.timeMs / 1000)}`,
                    `남은 보스 체력 ${Math.ceil((view.boss.hp / view.boss.maxHp) * 100)}%`,
                ].join('   ·   '),
                action: confirm('마을로 돌아가기'),
                accent: 'var(--red)',
            }),
            won: () => ({
                eyebrow: 'A HERO HAS RISEN',
                title: '마을은 당신을 기억할 것이다',
                body: `격파 시간 ${clock(view.timeMs / 1000)}   ·   피격 ${view.hitsTaken}회   ·   패링 ${view.parries}회`,
                action: confirm('영웅의 길로'),
            }),
        };
        return LATE ? PANELS[view.state]?.() : undefined;
    }

    /** 3D 위치에 떠오르는 글자를 화면에 맞춰 놓습니다. */
    placeTexts(texts, camera) {
        while (this.#floating.length < texts.length) {
            const EL = document.createElement('span');
            this.parts.elements.texts.append(EL);
            this.#floating.push(EL);
        }
        this.#floating.forEach((el, i) => {
            const TEXT = texts[i];
            const AT = TEXT && toScreen(TEXT.position, camera);
            el.hidden = !AT;
            if (el.hidden) {
                return;
            }
            if (el.textContent !== TEXT.text) {
                el.textContent = TEXT.text;
            }
            el.style.color = TEXT.color;
            el.style.fontSize = `calc(${TEXT.size} * var(--u))`;
            el.style.opacity = Math.min(1, (TEXT.lifeMs / 1000) * 3).toFixed(2);
            el.style.transform = `translate(${AT.x.toFixed(1)}px, ${AT.y.toFixed(1)}px) translate(-50%, -100%)`;
        });
    }
}
