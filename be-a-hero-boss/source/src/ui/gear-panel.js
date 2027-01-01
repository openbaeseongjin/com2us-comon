import { SLOTS, MATERIALS, ITEMS, levelOf, isEquipped, gearStats } from '../sim/gear.js';
import { canEquip } from '../sim/core.js';
import { Forge } from './forge.js';
import { icon, worn, amount, effect, explanation } from './gear-display.js';

function statsOf(p) {
    const stats = gearStats(p);
    const totals = {
        maxHp: '최대 체력',
        power: '공격력',
        crit: '치명타',
        speed: '이동속도',
        helm: '치명상 무효',
        block: '피해 무효',
        revive: '부활',
    };
    return `<div class="gear-totals">${Object.entries(totals)
        .map(
            ([key, label]) => `<span>${label} <b>${key === 'maxHp' ? stats.maxHp : amount(key, stats[key])}</b></span>`,
        )
        .join('')}</div>`;
}

const knight = `<svg class="gear-knight" viewBox="0 0 96 180" aria-hidden="true" fill="#333630" stroke="#b7ac89" stroke-linejoin="round" stroke-width="1.4">
<circle cx="48" cy="50" r="44" fill="none" opacity=".4"/>
<path d="M18 42L6 153L48 139 91 153 76 42" fill="#583826"/>
<path d="M25 94L17 161 11 167 10 173H32L47 111 62 173H86L76 162 70 94Z"/>
<path d="M22 118L32 113 41 121 32 155 18 158ZM55 121L64 113 74 118 78 158 64 155Z" fill="#555852"/>
<path d="M23 43L36 34H60L73 43 65 82 75 105 48 114 21 105 31 82Z" fill="#5b5b51"/>
<path d="M18 47L48 59 78 47 67 74 48 82 29 74Z M30 80L48 85 66 80V89L48 94 30 89Z"/>
<path d="M31 30V13L48 3 65 13V30L48 43Z" fill="#676960"/>
<path d="M31 17L48 22 65 17 64 24 51 29 48 40 45 29 32 24Z" fill="#131715"/>
<path d="M48 3V21M48 61V80M23 47L11 89 20 96 28 57M74 47L84 89 77 97 68 57"/>
<path d="M8 55L14 41 29 35 39 47 24 59ZM88 55L82 41 67 35 57 47 72 59Z" fill="#747469"/>
<path class="gear-blade" d="M48 75V105M29 100H67L48 107Z M42 105H54V155L48 178 42 155Z" fill="#d9c790" stroke="#ebc374"/>
<path d="M28 75L49 85 44 96 23 90ZM68 75L49 85 54 96 73 90Z" fill="#383528"/>
</svg>`;

const busy = (p) => p.place === 'field' && !canEquip(p.battle.hero);
function firstItem(p, slot) {
    return (
        worn(p, slot) || ITEMS.find((i) => i.slot === slot && levelOf(p, i) >= 0) || ITEMS.find((i) => i.slot === slot)
    );
}

function slots(p, selected) {
    const slots = Object.entries(SLOTS).map(([slot, label]) => {
        const item = worn(p, slot);
        const bare = !item && slot === 'weapon';
        return `<button type="button" data-slot="${slot}" aria-pressed="${slot === selected}">
 ${icon(bare ? 'hand' : slot, item)}<span>${label}</span><small>${item ? '+' + levelOf(p, item) : bare ? '맨손' : '비어 있음'}</small></button>`;
    });
    return `<div class="gear-loadout ${worn(p, 'weapon') ? '' : 'gear-bare'}">${slots[0]}${slots[2]}${slots[4]}${knight}${slots[1]}${slots[3]}${slots[5]}</div>`;
}
function list(p, selected) {
    const items = ITEMS.filter((i) => i.slot === selected.slot && levelOf(p, i) >= 0);
    return `<h3>${SLOTS[selected.slot]} 보관함</h3><div class="gear-scroll">${items.map((i) => `<button type="button" data-item="${i.id}" aria-pressed="${selected === i}">${icon(i.slot, i)}<span>${i.name} +${levelOf(p, i)}</span><small>${isEquipped(p, i) ? '착용' : ''}</small></button>`).join('') || '<p>보유 장비 없음</p>'}</div>`;
}
function details(p, item) {
    const level = levelOf(p, item);
    if (level < 0) {
        return `<div class="gear-heading">${icon(item.slot === 'weapon' ? 'hand' : item.slot)}<h3>${item.slot === 'weapon' ? '맨손' : SLOTS[item.slot] + ' 미장착'}</h3></div>
        ${item.slot === 'weapon' ? '<div class="gear-stat">순간 가드<strong>피해 75% 감소</strong></div>' : ''}
        <p>사냥에서 모은 재료로 마을 대장간에서 장비를 제작하세요.</p>`;
    }

    const equipped = isEquipped(p, item);
    const current = worn(p, item.slot);
    const action = equipped ? (item.slot === 'weapon' ? '맨손으로 전환' : '해제') : '장착';
    return `<div class="gear-scroll"><div class="gear-heading">${icon(item.slot, item)}<div><small>${equipped ? '착용 중' : '보유 중'}</small>
 <h3>${item.name} +${level}</h3></div></div>
 <div class="gear-stat"><strong>${effect(item, level)}</strong></div>
 ${explanation[item.stat] ? `<small>${explanation[item.stat]}</small>` : ''}
 ${!equipped && current ? `<p>교체 시 <span class="gear-loss">${current.name} · ${effect(current, levelOf(p, current))}</span> 효과를 잃습니다.</p>` : ''}</div>
 <div class="gear-actions"><button type="button" data-intent="${equipped ? 'remove' : 'equip'}" ${busy(p) ? 'disabled' : ''}>${busy(p) ? '동작이 끝나면 교체 가능' : action}</button></div>`;
}

export class GearPanel {
    constructor({ submit, close }) {
        this.dialog = document.createElement('dialog');
        this.dialog.className = 'gear-panel';
        this.dialog.setAttribute('aria-labelledby', 'gear-title');
        this.dialog.addEventListener('cancel', (event) => {
            event.preventDefault();
            close();
        });
        this.dialog.addEventListener('click', (event) => {
            const button = event.target.closest('button');
            if (event.target === this.dialog || button?.hasAttribute('data-close')) {
                close();
                return;
            }
            if (!button || button.disabled) {
                return;
            }
            if (this.forge) {
                this.forge.click(button, this.player, submit);
                return;
            }
            const { slot, item, intent } = button.dataset;
            if (intent) {
                submit({ type: 'world', intent, item: this.selected.id, level: levelOf(this.player, this.selected) });
                return;
            }
            this.selected = slot ? firstItem(this.player, slot) : ITEMS.find((i) => i.id === item);
            this.render();
        });
        document.body.append(this.dialog);
    }
    open(player, forge) {
        this.forge = forge ? new Forge(this.dialog, player) : null;
        this.selected = firstItem(player, 'weapon');
        this.signature = null;
        this.update(player);
        this.dialog.showModal();
    }
    update(player) {
        this.player = player;
        const signature = JSON.stringify([player.gear, player.weapon, player.bag, busy(player)]);
        if (this.forge) {
            this.forge.update(player, this.signature !== signature);
            this.signature = signature;
            return;
        }
        if (this.signature !== signature) {
            this.signature = signature;
            this.render();
        }
    }
    hide() {
        this.dialog.close();
    }
    render() {
        const { dialog, player: p, selected } = this;
        dialog.innerHTML = `<section class="gear-box gear-inventory">
        <header><h2 id="gear-title">${icon('armor')}내 장비</h2>
        <div class="gear-bag">${Object.entries(MATERIALS)
            .map(([key, m]) => `<span data-material="${key}">${icon(key)}${m.name} <b>${p.bag[key]}</b></span>`)
            .join('')}</div>
        <button type="button" data-close aria-label="닫기">×</button></header>
        <nav aria-label="장비 부위">${slots(p, selected.slot)}</nav>
        <div class="gear-list">${list(p, selected)}</div>
        <div class="gear-details" aria-live="polite">${details(p, selected)}</div>
        ${statsOf(p)}
        </section>`;
        dialog.querySelector('[data-item][aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
    }
}
