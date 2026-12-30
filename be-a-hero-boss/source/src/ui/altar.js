import { ITEMS, isEquipped, levelOf } from '../sim/gear.js';
import { POWERS, SLOT_NAMES } from '../sim/offerings.js';
import { weaponIcon } from './arsenal.js';

const weapons = ITEMS.filter((item) => item.slot === 'weapon');
const HOLD_MS = 700;
// A send is fire-and-forget; never spend a second item automatically on retry.
const RECEIPT_MS = 3000;
const icon = (item) =>
    `<svg aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${weaponIcon(item.weapon)}"/></svg>`;
const available = (item, player, offerings) => levelOf(player, item) >= 0 && !offerings[POWERS[item.id].slot];

function slots(offerings, selected) {
    return Object.entries(SLOT_NAMES)
        .map(([slot, label]) => {
            const id = offerings[slot];
            return `<button type="button" data-offer-slot="${slot}" aria-pressed="${POWERS[selected.id].slot === slot}">
            <small>${label}</small><strong>${id ? POWERS[id].boss : '비어 있음'}</strong></button>`;
        })
        .join('');
}

function list(p, offerings, selected) {
    return weapons
        .map((item) => {
            const level = levelOf(p, item);
            const used = offerings[POWERS[item.id].slot];
            const state =
                used === item.id
                    ? '헌납됨'
                    : used
                      ? '봉인됨'
                      : level < 0
                        ? '미보유'
                        : isEquipped(p, item)
                          ? '착용 중'
                          : '보유';
            return `<button type="button" data-offer-item="${item.id}" aria-pressed="${selected === item}">
            ${icon(item)}<span>${item.name}${level > 0 ? ' +' + level : ''}</span><small class="${used || level < 0 ? 'gear-dim' : ''}">${state}</small></button>`;
        })
        .join('');
}

function preview(p, offerings, item, submitting) {
    const { boss, shadow, slot, description } = POWERS[item.id];
    const used = offerings[slot];
    const equipped = isEquipped(p, item);
    const canOffer = available(item, p, offerings);
    let warning = '바친 무기와 강화 단계는 사라집니다.';
    if (used) {
        warning =
            used === item.id
                ? '이번 판이 끝날 때까지 모두에게 적용됩니다.'
                : `${SLOT_NAMES[slot]}에 이미 ‘${POWERS[used].boss}’이 적용 중입니다.`;
    } else if (!canOffer) {
        warning = '마을 북서쪽 대장간에서 이 무기를 만드세요.';
    } else if (equipped) {
        warning = '착용 중입니다. 헌납하면 무기가 사라지고 맨손이 됩니다.';
    }
    const action = submitting ? '헌납 중…' : used ? '권능 적용 중' : canOffer ? '0.7초 눌러 헌납' : '무기 미보유';
    return `<div class="gear-scroll">
        <div class="gear-heading">${icon(item)}<div><small>${SLOT_NAMES[slot]}</small><h3>${item.name}${levelOf(p, item) > 0 ? ' +' + levelOf(p, item) : ''}</h3></div></div>
        <div class="altar-effects"><span>마왕 <b>${boss}</b></span><span>분신 <b>${shadow}</b></span></div>
        <p>${description}</p>
    </div>
    <strong class="altar-warning">${warning}</strong>
    <div class="gear-actions"><button type="button" data-offer-hold ${!canOffer || submitting ? 'disabled' : ''}>${action}</button></div>`;
}

export class Altar {
    active = false;
    constructor(game) {
        this.game = game;
        this.dialog = document.createElement('dialog');
        this.dialog.className = 'gear-panel altar-panel';
        this.dialog.setAttribute('aria-labelledby', 'altar-title');
        this.dialog.addEventListener('cancel', (event) => {
            event.preventDefault();
            this.close();
        });
        this.dialog.addEventListener('click', (event) => {
            const button = event.target.closest('button');
            if (event.target === this.dialog || button?.hasAttribute('data-altar-close')) {
                this.close();
                return;
            }
            if (!button || this.pending) {
                return;
            }
            const { offerItem, offerSlot } = button.dataset;
            if (offerSlot) {
                const p = game.modes.hunt.self;
                const offerings = game.battle.match.world.offerings;
                const choices = weapons.filter((item) => POWERS[item.id].slot === offerSlot);
                this.selected =
                    choices.find((item) => item.id === offerings[offerSlot]) ??
                    choices.find((item) => levelOf(p, item) >= 0) ??
                    choices[0];
            } else if (offerItem) {
                this.selected = weapons.find((item) => item.id === offerItem);
            } else {
                return;
            }
            this.signature = null;
            this.update();
        });
        this.dialog.addEventListener('pointerdown', (event) => {
            if (
                event.button !== 0 ||
                !event.isPrimary ||
                !event.target.hasAttribute('data-offer-hold') ||
                event.target.disabled
            ) {
                return;
            }
            event.preventDefault();
            event.target.setPointerCapture(event.pointerId);
            this.begin(event.target, event.pointerId);
        });
        this.dialog.addEventListener('pointermove', (event) => {
            if (this.hold?.input !== event.pointerId) {
                return;
            }
            const { left, top, right, bottom } = this.hold.button.getBoundingClientRect();
            if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
                this.cancel();
            }
        });
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            this.dialog.addEventListener(type, (event) => {
                if (this.hold?.input === event.pointerId) {
                    this.cancel();
                }
            });
        }
        this.dialog.addEventListener('contextmenu', (event) => event.preventDefault());
        addEventListener(
            'keydown',
            (event) => {
                if (!this.active) {
                    return;
                }
                event.stopPropagation();
                if (event.target.hasAttribute?.('data-offer-hold') && ['Space', 'Enter'].includes(event.code)) {
                    event.preventDefault();
                    if (!event.repeat) {
                        this.begin(event.target, event.code);
                    }
                } else if (event.code === 'Tab') {
                    this.cancel();
                }
            },
            true,
        );
        addEventListener(
            'keyup',
            (event) => {
                if (this.hold?.input === event.code) {
                    this.cancel();
                }
            },
            true,
        );
        addEventListener('blur', () => this.cancel());
        document.addEventListener('visibilitychange', () => this.cancel());
        document.body.append(this.dialog);
    }
    begin(button, input) {
        if (this.hold || this.pending || button.disabled) {
            return;
        }
        this.hold = { button, input, start: performance.now() };
        button.classList.add('holding');
    }
    cancel() {
        this.hold?.button.classList.remove('holding');
        this.hold = null;
    }
    open() {
        const { modes, battle, walk } = this.game;
        if (this.active || !modes.village.walking || !battle.match) {
            return;
        }
        const p = modes.hunt.self;
        const offerings = battle.match.world.offerings;
        this.selected =
            weapons.find((item) => available(item, p, offerings) && !isEquipped(p, item)) ??
            weapons.find((item) => available(item, p, offerings)) ??
            weapons[0];
        walk.stop();
        this.active = true;
        this.signature = null;
        this.update();
        if (this.active) {
            this.dialog.showModal();
        }
    }
    close() {
        this.cancel();
        this.active = false;
        this.pending = false;
        this.dialog.close();
    }
    update() {
        if (!this.active) {
            return;
        }
        const { modes, battle, current } = this.game;
        const p = modes.hunt.self;
        if (
            current !== modes.village ||
            !p ||
            p.place !== 'village' ||
            p.pending ||
            battle.match.winner ||
            modes.village.scene.nearby?.id !== 'altar'
        ) {
            this.close();
            return;
        }
        const offerings = battle.match.world.offerings;
        const item = this.selected;
        const signature = JSON.stringify([p.gear.levels, p.weapon, offerings]);
        if (signature !== this.signature) {
            this.cancel();
            this.pending = false;
            this.signature = signature;
            this.render(p, offerings);
        }
        if (this.pending && performance.now() - this.sentAt >= RECEIPT_MS) {
            this.pending = false;
            this.render(p, offerings);
            this.dialog.querySelector('.altar-warning').textContent =
                '헌납이 확인되지 않았습니다. 보유 상태를 확인하고 다시 시도하세요.';
        }
        if (this.hold && performance.now() - this.hold.start >= HOLD_MS && available(item, p, offerings)) {
            this.cancel();
            this.pending = true;
            this.sentAt = performance.now();
            this.render(p, offerings);
            this.game.submit({ type: 'world', intent: 'offer', item: item.id, level: levelOf(p, item) });
        }
    }
    render(p, offerings) {
        this.dialog.innerHTML = `<section class="gear-box gear-forge altar-box">
        <header><h2 id="altar-title">마왕의 제단</h2><span>한 번 바치면 이번 판 내내 모두에게 적용됩니다.</span>
        <button type="button" data-close data-altar-close aria-label="닫기">×</button></header>
        <nav aria-label="공유 권능">${slots(offerings, this.selected)}</nav>
        <section class="gear-list"><h3>헌납할 무기</h3><div class="gear-scroll">${list(p, offerings, this.selected)}</div></section>
        <section class="gear-details" aria-live="polite">${preview(p, offerings, this.selected, this.pending)}</section>
        </section>`;
        this.dialog.querySelector('[data-offer-item][aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
    }
}
