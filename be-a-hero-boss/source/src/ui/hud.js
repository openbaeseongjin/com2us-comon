import { Arsenal } from './arsenal.js';
import { UNARMED } from '../sim/gear.js';
// 보스전의 체력·기력·예고 글자와 멈춤·결과 화면입니다.
import { clock } from '../records.js';
import { BOSS_ATTACKS, REACTION } from '../sim/core.js';
import { RESULT_DELAY_MS } from '../sim/runtime.js';
import { Parts, toScreen } from './parts.js';
import { attackLabel } from '../view/offer-cue.js';

export const PATTERN_NAMES = {
    cleave: '전방 베기',
    rush: '돌진',
    wave: '충격파',
    smash: '잿불 낙인',
    cross: '십자 베기',
    jab: '전방 찌르기',
    slam: '땅울림',
    volley: '반사탄',
    wall: '이동 벽',
    donut: '도넛 충격',
    double: '앞뒤 2단 베기',
    beam: '회전 쐐기',
    marks: '연쇄 폭발',
};
const PHASES = ['PHASE I · 잿빛 파수꾼', 'PHASE II · 깨어난 분노', 'PHASE III · 최후의 광란'];
const LOW_STAMINA = 30;
const COLORS = { yellow: 'var(--yellow)', red: 'var(--red)', open: 'rgb(168 255 204)', muted: 'var(--muted)' };
const PATTERN_CUES = {
    smash: '착지 지점 이탈',
    wave: '파동 점프',
    cross: '십자 사이로',
    slam: '범위 밖으로',
    volley: '공격으로 반사',
    wall: '빈 통로로',
    donut: '안쪽 또는 바깥쪽',
    double: '앞뒤 연속 회피',
    beam: '회전 방향 확인',
    marks: '폭발 순서 확인',
};
const protectionNames = { helm: '투구 방어', mail: '갑옷 방어', stone: '영혼석 부활' };

function cueOf({ boss, hero }) {
    if (boss.burstMs > 0) {
        return { text: '강인도 붕괴 · 공격 피해 2배', color: COLORS.open, timing: boss.burstMs / 2100 };
    }

    if (boss.state === 'windup' || boss.state === 'active') {
        const { parryable: PARRYABLE } = BOSS_ATTACKS[boss.pattern];
        const NEXT = boss.state === 'windup' && boss.combo > 0 ? ` · 후속 최대 ${boss.combo}회` : '';
        return {
            text: `${boss.pattern === 'volley' ? PATTERN_CUES.volley : PARRYABLE ? (hero.weapon === 1 && hero.charging && boss.pattern === 'cleave' ? 'F 버티기' : hero.weapon === UNARMED ? '순간 가드' : hero.weapon ? '구르기' : '패링 가능') : PATTERN_CUES[boss.pattern] || '위치 회피'} · ${attackLabel(boss) || PATTERN_NAMES[boss.pattern]}${NEXT}`,
            color: PARRYABLE ? COLORS.yellow : COLORS.red,
            timing: boss.state === 'windup' ? 1 - boss.timerMs / boss.durationMs : 0,
        };
    }
    if (hero.reaction) {
        return { text: '', timing: 0 };
    }
    if (boss.shieldMs > 0) {
        return { text: '정면 방어 · 뒤를 노리세요', color: COLORS.open, timing: boss.shieldMs / 2000 };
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
    if (hero.rollWindowMs > 0 && !hero.dodgeMs) {
        return { text: '회피 연계 · 전진 공격', color: COLORS.open, timing: hero.rollWindowMs / 850 };
    }
    const TIRED = hero.stamina < LOW_STAMINA;
    return { text: TIRED ? '기력 부족 · 공격을 멈추고 회복하세요' : '', color: COLORS.muted, timing: 0 };
}

export class Hud {
    #floating = [];
    #flashMs = 0;
    /** 용사를 쓰러뜨린 공격의 이름 */
    deathCause = '';
    shadowLoot = '';

    /** @param {HTMLElement} root index.html의 #hud */
    constructor(root, measuring = false) {
        this.measuring = measuring;
        this.root = root;
        this.parts = new Parts(root);
        this.arsenal = new Arsenal(this.parts.elements);
    }

    set shown(value) {
        this.root.hidden = !value;
        if (!value) {
            this.shadowLoot = '';
        }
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
            this.arsenal.update(view, variant, touch, sensitivity);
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
        this.#set(
            'poiseLabel',
            'text',
            !BOSS.poise ? '강인도 붕괴' : BOSS.steady ? '강인도 보호' : `강인도 ${BOSS.poise}`,
        );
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
        this.#set('parry', 'text', '강인도 ' + HERO.poise + ' / ' + HERO.maxPoise);
        this.#set('parries', 'text', '누적 피해 ' + Math.round(view.damageDealt));
        const protection =
            HERO.procMs > 0
                ? protectionNames[HERO.procItem]
                : [
                      view.worn?.head === 'helm' && `투구 ${HERO.helm}`,
                      view.worn?.soul === 'stone' && `부활 ${HERO.revive}`,
                  ]
                      .filter(Boolean)
                      .join(' · ');
        this.#set('protection', 'hidden', !protection);
        this.#set('protection', 'text', protection || '');
    }

    #updatePanel(view, name, touch) {
        const PANEL = this.#panelOf(view, name, touch);
        this.#set('panel', 'hidden', !PANEL);
        if (!PANEL) {
            return;
        }
        this.#set('panel', '--accent', PANEL.accent ?? 'var(--gold)');
        const transfers = view.state === 'dead' && this.shadowLoot;
        this.#set('shadowLoot', 'hidden', !transfers);
        this.#set('shadowLoot', 'text', transfers || '');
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
                    ? '맨손이나 제작한 무기를 누르고 오른쪽 화면을 끌어 시점을 돌리세요.'
                    : 'Space 점프 · Shift 구르기 · F 순간 가드 또는 무기 기술\nV 보스 보기 · C 감도 · 휠 거리 · 6~8 무기 공중기\n테스트 · K 즉시 클리어',
                action: touch ? '화면 터치 · 계속하기' : 'P 또는 클릭 · 계속하기',
            }),
            dead: () => ({
                eyebrow: this.practice ? 'PRACTICE' : 'ANOTHER NAME IN THE DUST',
                title: this.practice ? '연습 종료' : '이름 하나가 무덤에 새겨졌다',
                body: [
                    name,
                    `마지막 일격 · ${this.deathCause}   피격 ${view.hitsTaken}회`,
                    `도전 시간 ${clock(view.timeMs / 1000)}`,
                    `남은 보스 체력 ${Math.ceil((view.boss.hp / view.boss.maxHp) * 100)}%`,
                ].join('   ·   '),
                action: confirm(this.practice ? '다시 연습' : '마을로 돌아가기'),
                accent: 'var(--red)',
            }),
            won: () => ({
                eyebrow: this.practice ? 'PRACTICE' : 'A HERO HAS RISEN',
                title: this.practice ? '격파 성공' : '마을은 당신을 기억할 것이다',
                body: `격파 시간 ${clock(view.timeMs / 1000)}   ·   피격 ${view.hitsTaken}회   ·   패링 ${view.parries}회`,
                action: confirm(this.practice ? '다시 연습' : '영웅의 길로'),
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
