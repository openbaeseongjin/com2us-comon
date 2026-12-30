import { SLOTS, MATERIALS, ITEMS, UNARMED, levelOf, isEquipped, gearStats, price, ready } from '../sim/gear.js';
import { canEquip } from '../sim/core.js';
import { weaponSkill, weaponIcon } from './arsenal.js';

const icons = {
    forge: 'M2 12H30L27 17H22Q15 22 23 25H27V29H9V25H13Q17 22 11 17H8Z M5 12V8H16V12 M19 9L23 5 27 9 M17 3L22 8',
    hand: weaponIcon(UNARMED),
    weapon: weaponIcon(0),
    head: 'M4 14Q4 3 16 3T28 14V23L20 29V19L25 16 16 17 7 16 12 19V29L4 23Z M16 3V12L4 10M16 12L28 10M16 17V26',
    armor: 'M11 3Q16 11 21 3L29 7 27 15 23 14 24 27 16 30 8 27 9 14 5 15 3 7Z M5 6L16 14 27 6M16 14V27M9 20L16 24 23 20',
    feet: 'M5 4H22L19 17 28 23V28H5L8 17Z M6 9H21M7 14H18M6 24H27M14 21L18 17',
    charm: 'M3 4L10 14 16 18 22 14 29 4M16 10L25 19 16 29 7 19Z M16 15L20 19 16 23 12 19Z',
    soul: 'M16 2L27 12 24 24 16 30 8 24 5 12Z M16 2L12 13 16 30 20 13Z M5 12L12 13H20L27 12',
    fang: 'M3 28Q14 19 11 5L19 3 28 9Q23 25 3 28Z M12 10L24 16',
    shard: 'M5 23L12 10 18 11 25 2 25 18 16 29Z M5 23L16 18 25 2M16 18V29',
    heart: 'M17 2Q11 9 10 16L6 11Q-1 26 16 30Q34 27 25 10L21 15Z M16 29Q8 25 16 17Q24 25 16 29Z',
};
const statLabel = { power: '공격력', guard: '방어력', crit: '치명타 확률', maxHp: '최대 체력', regen: '기력 회복' };
function statValue(stat, amount) {
    return stat === 'maxHp' ? '+' + amount : amount + '%';
}
function statsOf(p) {
    const stats = gearStats(p);
    return `<div class="gear-totals">${Object.entries(statLabel)
        .map(([key, label]) => {
            const value =
                key === 'maxHp'
                    ? stats.maxHp
                    : (key === 'power' || key === 'regen' ? '+' : '') + statValue(key, stats[key]);
            return `<span>${label} <b>${value}</b></span>`;
        })
        .join('')}</div>`;
}
function icon(key, item) {
    const path = item && key === 'weapon' ? weaponIcon(item.weapon) : icons[key];
    return `<svg aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${path}"/></svg>`;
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
function worn(p, slot) {
    return ITEMS.find((i) => i.slot === slot && isEquipped(p, i));
}
function firstItem(p, slot) {
    return (
        worn(p, slot) || ITEMS.find((i) => i.slot === slot && levelOf(p, i) >= 0) || ITEMS.find((i) => i.slot === slot)
    );
}
function slots(p, selected, forge) {
    const slots = Object.entries(SLOTS).map(([slot, label]) => {
        const item = worn(p, slot);
        const bare = !forge && !item && slot === 'weapon';
        const available = forge && ITEMS.some((i) => i.slot === slot && ready(p, price(i, levelOf(p, i))));
        return `<button type="button" data-slot="${slot}" aria-pressed="${slot === selected}" class="${available ? 'gear-ready' : ''}">
        ${icon(bare ? 'hand' : slot, item)}<span>${label}</span>${forge ? '' : `<small>${item ? '+' + levelOf(p, item) : bare ? '맨손' : '비어 있음'}</small>`}</button>`;
    });
    if (forge) {
        return slots.join('');
    }
    return `<div class="gear-loadout ${worn(p, 'weapon') ? '' : 'gear-bare'}">${slots[0]}${slots[2]}${slots[4]}${knight}${slots[1]}${slots[3]}${slots[5]}</div>`;
}
function list(p, selected, forge) {
    const items = ITEMS.filter((i) => i.slot === selected.slot && (forge || levelOf(p, i) >= 0));
    return `<h3>${SLOTS[selected.slot]} ${forge ? '도면' : '보관함'}</h3>
    <div class="gear-scroll">${
        items
            .map((i) => {
                const level = levelOf(p, i);
                const cost = price(i, level);
                const tag = forge ? (!cost ? '최대' : level < 0 ? '제작' : '강화') : isEquipped(p, i) ? '착용' : '';
                return `<button type="button" data-item="${i.id}" aria-pressed="${selected === i}">
        ${icon(i.slot, i)}<span>${i.name}${level < 0 ? '' : ' +' + level}${forge && isEquipped(p, i) ? '<small>착용 중</small>' : ''}</span>
        <small class="${forge && !ready(p, cost) ? 'gear-dim' : ''}">${tag}</small></button>`;
            })
            .join('') || '<p>보유 장비 없음</p>'
    }</div>`;
}
function details(p, item, forge) {
    const level = levelOf(p, item);
    if (!forge && level < 0) {
        return `<div class="gear-heading">${icon(item.slot === 'weapon' ? 'hand' : item.slot)}<h3>${item.slot === 'weapon' ? '맨손' : SLOTS[item.slot] + ' 미장착'}</h3></div>
        ${item.slot === 'weapon' ? '<div class="gear-stat">순간 가드<strong>피해 75% 감소</strong></div>' : ''}
        <p>사냥에서 모은 재료로 마을 대장간에서 장비를 제작하세요.</p>`;
    }
    const cost = price(item, level);
    const equipped = isEquipped(p, item);
    const current = worn(p, item.slot);
    const next = forge && cost ? level + 1 : Math.max(0, level);
    const source = forge ? level >= 0 && item : current;
    const before = source && source.stat === item.stat ? source.values[levelOf(p, source)] : 0;
    const lost = source && source.stat !== item.stat;
    const after = item.values[next];
    const title = level < 0 ? '제작' : !cost ? '최대 강화' : '강화';
    const equip = level >= 0;
    const action = equipped ? (item.slot === 'weapon' ? '맨손으로 전환' : '해제') : '장착';
    return `<div class="gear-scroll">
    <div class="gear-heading">${icon(item.slot, item)}<div><small>${equipped ? '착용 중' : level < 0 ? '미보유' : '보유 중'}</small>
    <h3>${item.name}${level < 0 ? '' : ' +' + level}${forge && cost && level >= 0 ? ' → +' + next : ''}</h3></div></div>
    ${
        item.slot === 'weapon' && !after && !before
            ? `<div class="gear-stat">무기 기술<strong>${weaponSkill(item.weapon)}</strong></div>`
            : `<div class="gear-stat">${item.slot === 'weapon' ? '강화 보너스' : statLabel[item.stat]}<strong>${before === after ? '' : statValue(item.stat, before) + ' → '}<b class="${after < before ? 'gear-loss' : ''}">${statValue(item.stat, after)}</b></strong></div>`
    }
    ${lost ? `<div class="gear-stat">${statLabel[source.stat]}<strong>${statValue(source.stat, source.values[levelOf(p, source)])} → <b class="gear-loss">${statValue(source.stat, 0)}</b></strong></div>` : ''}
    ${item.stat === 'crit' ? '<small>치명타는 체력 피해만 2배입니다. 강인도 피해는 그대로입니다.</small>' : ''}
    ${
        forge && cost
            ? Object.entries(cost)
                  .map(([key, n]) => {
                      const { name, source } = MATERIALS[key];
                      return `<div class="gear-cost" data-material="${key}">${icon(key)}<div>${name}<small>${source}</small></div><strong class="${p.bag[key] < n ? 'gear-loss' : ''}">${p.bag[key]} / ${n}</strong></div>`;
                  })
                  .join('')
            : !forge && !equipped && current
              ? `<p>현재 착용 · ${current.name} +${levelOf(p, current)}</p>`
              : ''
    }
    ${forge && level < 0 && !current ? '<small>제작하면 빈 슬롯에 바로 장착합니다.</small>' : ''}
    </div>
    <div class="gear-actions">
    ${equip ? `<button type="button" data-intent="${equipped ? 'remove' : 'equip'}" ${busy(p) ? 'disabled' : ''}>${busy(p) ? '동작이 끝나면 교체 가능' : action}</button>` : ''}
    ${forge ? `<button type="button" data-intent="forge" ${ready(p, cost) ? '' : 'disabled'}>${cost && !ready(p, cost) ? '재료 부족' : title}</button>` : ''}
    </div>`;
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
        this.forge = forge;
        this.selected = firstItem(player, 'weapon');
        this.signature = null;
        this.update(player);
        this.dialog.showModal();
    }
    update(player) {
        this.player = player;
        const signature = JSON.stringify([player.gear, player.weapon, player.bag, player.blessing, busy(player)]);
        if (this.signature !== signature) {
            this.signature = signature;
            this.render();
        }
    }
    hide() {
        this.dialog.close();
    }
    render() {
        const { dialog, player: p, selected, forge } = this;
        dialog.innerHTML = `<section class="gear-box ${forge ? 'gear-forge' : 'gear-inventory'}">
        <header><h2 id="gear-title">${icon(forge ? 'forge' : 'armor')}${forge ? '대장간' : '내 장비'}</h2>
        <div class="gear-bag">${Object.entries(MATERIALS)
            .map(([key, m]) => `<span data-material="${key}">${icon(key)}${m.name} <b>${p.bag[key]}</b></span>`)
            .join('')}</div>
        <button type="button" data-close aria-label="닫기">×</button></header>
        <nav aria-label="장비 부위">${slots(p, selected.slot, forge)}</nav>
        <div class="gear-list">${list(p, selected, forge)}</div>
        <div class="gear-details" aria-live="polite">${details(p, selected, forge)}</div>
        ${forge ? '' : statsOf(p)}
        </section>`;
        dialog.querySelector('[data-item][aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
    }
}
