import { weaponAttack } from '../sim/weapons.js';
import { ownsWeapon, UNARMED } from '../sim/gear.js';

const FAMILIES = [
    [
        '검과 방패',
        '방패 패링',
        'M6 25 19 6l5-2-1 5L9 27z M6 20l7 6 M3 29l5-5 M22 14l7 2v5q0 5-7 9-7-4-7-9v-5z M22 17v10',
    ],
    ['양손검', '어깨치기', 'M10 19 23 4l6-1-1 6L13 22z M13 19 26 6 M5 16l11 11 M3 29l7-8 M2 27l3 3'],
    ['창', '자세 전환', 'M3 29 21 11 M18 10 30 2l-8 12z M15 13l4 4 M13 15l4 4 M5 25l2 2'],
    ['도끼', '광폭화', 'M4 29 25 4 M7 6q8 2 12-3l10 9q-4 6-2 12-8-2-10-10Q9 13 7 6z M14 6l12 12'],
    ['망치', '반동 받기', 'M3 27 16 14l3 3L6 30z M9 8l6-6 15 14-6 7z M12 6l15 14 M19 6l3-3 6 6-3 3'],
    [
        '맨손',
        '순간 가드',
        'M6 14V8a3 3 0 0 1 6 0V5a3 3 0 0 1 6 0v2a3 3 0 0 1 6 0v3a3 3 0 0 1 5 1v6l-5 8v4H10v-4l-7-7q-1-4 3-4h10q3 5-6 6M12 8v6M18 7v7M24 10v5M10 25h14',
    ],
];
const KEY_COLOR = ['#93e2ec', '#ffbc79', '#91ddd3', '#ff8268', '#edc077', '#f5dab7'];
const shortcut = (i) => (i === UNARMED ? 0 : i + 1);
export const weaponSkill = (i) => FAMILIES[i][1];
export const weaponIcon = (i) => FAMILIES[i][2];
export function weaponNotice(player, i) {
    if (i !== UNARMED && (!player || !ownsWeapon(player, i))) {
        return FAMILIES[i][0] + ' · 마을 대장간에서 제작하세요';
    }
    return '';
}
const AIR = ['내려찍기', '관통 베기', '공중 연격'];
const key = (text) => '<kbd>' + text + '</kbd>';
const text = (el, v) => {
    if (el && el.textContent !== v) {
        el.textContent = v;
    }
};
const progress = (ratio) => Math.min(1, Math.max(0, ratio || 0));
const sec = (ms) => (ms / 1000).toFixed(1) + '초';

function action(h) {
    switch (h.weapon) {
        case UNARMED:
            if (h.parryFlashMs > 0) {
                return ['가드 성공', '피해 75% 감소 · 경직 없음', 1];
            }
            if (h.parryMs > 0) {
                return ['가드 중', '정면 공격 피해 75% 감소', 1];
            }
            if (h.parryCooldownMs > 0) {
                return [sec(h.parryCooldownMs), '재사용 대기 중', 1 - h.parryCooldownMs / 720];
            }
            return [h.stamina < 20 ? '기력 부족' : '준비', '노란 공격 직전 F · 피해 75% 감소', 1];
        case 1:
            if (h.shoulderMs > 0) {
                return ['버티는 중', '우클릭을 놓아 모아베기', 1];
            }
            if (h.charging) {
                return [
                    h.chargeMs >= 750 ? '모으기 완료' : '힘 모으기',
                    'F로 한 번 버티기 · 놓으면 베기',
                    h.chargeMs / 750,
                ];
            }
            return ['모아베기', '우클릭 유지 중 F로 버티기', 0];
        case 2:
            if (h.tip && h.follow) {
                return ['창끝 적중', '우클릭으로 추가타', 1];
            }
            return h.shortGrip
                ? ['짧게 잡기', '창대로 근접 연타 · F로 전환', 0.5]
                : ['길게 잡기', '창끝으로 찌르기 · F로 전환', 1];
        case 3:
            if (h.berserkMs && h.axeLinkMs) {
                return ['광폭화 ' + sec(h.berserkMs), '지금 좌클릭으로 평타 연계', h.berserkMs / 6000];
            }
            if (h.berserkMs > 0) {
                return ['광폭화 ' + sec(h.berserkMs), '1·2타 스매시 적중 후 좌클릭', h.berserkMs / 6000];
            }
            return h.rage >= 100
                ? ['발동 가능', 'F로 광폭화 · 스매시에서 평타 연계', 1]
                : ['분노 ' + Math.floor(h.rage || 0) + '%', '공격을 맞혀 분노 충전', h.rage / 100];
        case 4:
            if (h.bounceMs > 0) {
                return ['반동 성공', '우클릭으로 즉시 내려찍기', 1];
            }
            if (h.impactMs > 0) {
                return ['지금 F', '반동을 받아 망치 들기', 1];
            }
            return ['강인도 피해 ×2', '적중 순간 F → 우클릭으로 찍기', 0];
        default:
            if (h.counterMs > 0) {
                return ['패링 성공', '우클릭으로 즉시 반격', 1];
            }
            if (h.parryMs > 0) {
                return ['받아내는 중', '성공 직후 우클릭으로 반격', 1];
            }
            if (h.parryCooldownMs > 0) {
                return [sec(h.parryCooldownMs), '재사용 대기 중', 1 - h.parryCooldownMs / 720];
            }
            return [h.stamina < 20 ? '기력 부족' : '준비', '노란 공격 직전 F → 우클릭 반격', 1];
    }
}

function combo(h, variant, touch, boss) {
    if (h.reaction >= 2) {
        return '넘어짐 · 기상 중 피해 면역';
    }
    if (h.tiredMs > 0) {
        return '기력 부족';
    }
    if (h.weapon === UNARMED) {
        if (h.air) {
            return '공중 내려찍기';
        }
        return h.attack?.heavy
            ? weaponAttack(h, true, h.reach).name
            : '잽 → 스트레이트 → 훅 → 연타  ·  ' + (touch ? '스매시' : '우클릭') + ' 어퍼컷';
    }
    if (h.air === 5 || (h.reach === 7 && h.air === 2)) {
        return '공중 연계  →  ' + weaponAttack(h, true, 7).name;
    }
    if (h.air) {
        return h.air === 6 ? '공중 평타' : AIR[variant - 1];
    }
    if (h.bounceMs > 0 || h.counterMs > 0) {
        return '스매시  →  ' + weaponAttack({ ...h, special: h.bounceMs ? 2 : 1 }, true, 0).name;
    }
    const right = touch ? '스매시' : '우클릭';
    const clean = h.special ? { ...h, special: 0 } : h;
    const active = h.weapon === 2 && h.activeGrip !== h.shortGrip ? { ...h, shortGrip: h.activeGrip } : h;
    const current = h.attack?.heavy ? weaponAttack(active, true, h.reach).name : '';
    const next =
        h.weapon === 2 && h.follow
            ? { ...active, special: h.tip ? 3 : 0 }
            : h.weapon === 4 && h.follow && boss?.reaction >= 2
              ? { ...h, special: 4 }
              : clean;
    if (h.charging) {
        return '모으기  ·  ' + Math.round((h.chargeMs / 750) * 100) + '%';
    }
    if (h.follow > 0) {
        return (current || '추가타') + '  →  ' + weaponAttack(next, true, h.follow).name;
    }
    if (current) {
        return current;
    }
    if (h.chain > 0) {
        return '평타 ' + h.chain + '회  ·  ' + right + ' → ' + weaponAttack(clean, true, h.chain).name;
    }
    return touch ? '평타 1~4회 → 스매시' : '좌클릭 1~4회  →  우클릭 스매시';
}

export class Arsenal {
    constructor(parts) {
        const fight = parts.fight;
        this.parts = parts;
        const holder = document.createElement('div');
        holder.className = 'arsenal';
        holder.innerHTML = `
        <div class="weapon-tools"></div>
        <div class="weapon-dock">
            <div class="weapon-row" role="group" aria-label="무기 선택">${FAMILIES.map(
                ([name, , path], i) => `
            <button type="button" class="weapon-item" aria-pressed="false" aria-label="${shortcut(i)} ${name}">
              ${key(shortcut(i))}
              <svg aria-hidden="true" viewBox="0 0 32 32" stroke="currentColor" fill="none" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>
              <b>${name}</b>
            </button>`,
            ).join('')}</div>
        </div>
        <div class="weapon-skill">
            <div>${key('F')}<b></b><strong></strong></div>
            <div class="weapon-gauge"><i></i></div>
            <p></p>
        </div>`;
        fight.append(holder);
        this.holder = holder;
        this.slots = [...holder.querySelectorAll('.weapon-item')];
        this.action = holder.querySelector('.weapon-skill b');
        this.state = holder.querySelector('.weapon-skill strong');
        this.hint = holder.querySelector('.weapon-skill p');
        this.gauge = holder.querySelector('.weapon-skill i');
        this.touchAction = document.querySelector('#touch .parry');
        text(document.querySelector('#touch .attack'), '평타');
        holder.querySelector('.weapon-dock').prepend(parts.combo);
        holder.querySelector('.weapon-tools').append(parts.variant);
        holder.querySelector('.weapon-tools').append(parts.camera);
    }

    blocked(message = '동작이 끝나면 다시 교체하세요') {
        this.blockedText = message;
        this.blockedUntil = performance.now() + 1500;
    }

    update(view, variant, touch, sensitivity, player) {
        const h = view.hero,
            idx = h.weapon | 0;
        this.slots.forEach((button, i) => {
            const notice = weaponNotice(player, i);
            if (button.title !== notice) {
                button.title = notice;
                button.setAttribute('aria-disabled', String(!!notice));
                button.setAttribute('aria-label', shortcut(i) + ' ' + FAMILIES[i][0] + (notice ? ' 미보유' : ''));
            }
        });
        if (this.current !== idx) {
            this.current = idx;
            this.blockedUntil = 0;
            this.slots.forEach((el, i) => el.setAttribute('aria-pressed', String(i === idx)));
            this.holder.style.setProperty('--weapon', KEY_COLOR[idx]);
            text(this.action, weaponSkill(idx));
            text(this.touchAction, ['패링', '어깨치기', '전환', '광폭화', '반동', '가드'][idx]);
            this.parts.variant.hidden = idx === UNARMED;
        }
        text(this.parts.variant, (touch ? '공중기 · ' : '6–8 공중기 · ') + AIR[variant - 1] + '  ↻');
        text(this.parts.camera, 'V 보스 보기   C 감도 ' + ['낮음', '기본', '높음'][sensitivity]);
        text(
            this.parts.combo,
            performance.now() < this.blockedUntil ? this.blockedText : combo(h, variant, touch, view.boss),
        );
        const [state, hint, amount] = action(h);
        text(this.state, state);
        text(this.hint, hint);
        const ratio = progress(amount).toFixed(3);
        if (this.ratio !== ratio) {
            this.ratio = ratio;
            this.gauge.style.transform = 'scaleX(' + ratio + ')';
        }
        this.holder.classList.toggle(
            'weapon-ready',
            !!(
                h.counterMs ||
                h.impactMs ||
                h.bounceMs ||
                h.berserkMs ||
                h.rage >= 100 ||
                (h.chargeMs >= 750 && h.charging)
            ),
        );
    }
}
