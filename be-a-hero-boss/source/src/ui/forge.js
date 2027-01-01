import { ITEMS, MATERIALS, SLOTS, isEquipped, levelOf, price, ready } from '../sim/gear.js';
import { icon, effect, explanation, worn } from './gear-display.js';
import { art } from './forge-icons.js';

const materials = Object.keys(MATERIALS);
const byId = new Map(ITEMS.map((i) => [i.id, i]));
const shortName = { fang: '송곳니', shard: '검 조각', heart: '심장' };
const groups = [
    ['재료', materials],
    ['기본 장비', ['helm', 'mail', 'boots']],
    ['장신구 · 영혼석', ['ring', 'seal', 'eye', 'stone']],
    ['무기', ITEMS.filter((i) => i.slot === 'weapon').map((i) => i.id)],
];
const tier = (n) => (n > 0 ? ' +' + n : '');
const money = (cost) =>
    Object.entries(cost)
        .map(([m, n]) => `<span class="coin ${m}">${icon(m)}${n}</span>`)
        .join('');
const costText = (cost) =>
    Object.entries(cost)
        .map(([m, n]) => shortName[m] + ' ' + n + '개')
        .join(' · ');
const missing = (p, cost) =>
    Object.entries(cost)
        .filter(([k, n]) => n > p.bag[k])
        .map(([k, n]) => shortName[k] + ' ' + (n - p.bag[k]) + '개');
function tile(p, id, selected, extra = '', caption, base = false) {
    const item = byId.get(id),
        level = item ? levelOf(p, item) : -1;
    const cost = item && price(item, base ? -1 : level);
    const can = item && !base && ready(p, cost);
    const name = item ? item.name + tier(level) : MATERIALS[id].name;
    const tip = item
        ? [
              name,
              effect(item, Math.max(0, level)),
              cost ? costText(cost) : '최대 단계',
              cost && missing(p, cost).join(' · ') ? missing(p, cost).join(' · ') + ' 부족' : '',
          ]
              .filter(Boolean)
              .join(' / ')
        : name + ' ×' + p.bag[id] + ' / ' + MATERIALS[id].source;
    const tag = can ? '✓' : level >= 0 ? (isEquipped(p, item) ? '◆' : '•') : '';
    return `<button data-${item ? 'item' : 'material'}="${id}" ${base ? 'data-recipe="base"' : ''} aria-label="${tip}" data-tip="${tip}" aria-pressed="${selected === id}" class="shop-tile ${can ? 'gear-ready' : ''} ${extra}">
 <span class="shop-square">${art(id)}${tag ? '<b>' + tag + '</b>' : ''}${!item ? '<i>' + p.bag[id] + '</i>' : ''}</span>
 ${caption === null ? '' : '<small>' + (caption ?? (item ? (cost ? money(cost) : '최대') : shortName[id])) + '</small>'}</button>`;
}
const axes = [
    ['all', '전체', 'forge'],
    ['weapon', '무기', 'weapon'],
    ['head', '머리', 'head'],
    ['armor', '갑옷', 'armor'],
    ['feet', '신발', 'feet'],
    ['charm', '장신구', 'charm'],
    ['soul', '영혼석', 'soul'],
];
const stats = [
    ['power', '공격력', 'weapon'],
    ['crit', '치명타', 'eye'],
    ['maxHp', '체력', 'heart'],
    ['speed', '이동속도', 'feet'],
    ['protection', '마왕전 생존', 'head'],
];
function filters(list, key) {
    return list
        .map(
            ([v, name, img]) =>
                `<button data-${key}="${v}" aria-label="${name}" data-tip="${name}">${icon(img, byId.get(img))}</button>`,
        )
        .join('');
}
function catalogue(p, shop) {
    const query = shop.search.value.trim().replaceAll(' ', '');
    return groups
        .map(([title, ids]) => {
            const tiles = ids
                .filter((id) => {
                    const i = byId.get(id);
                    if (!i) {
                        return true;
                    }
                    const level = levelOf(p, i);
                    if (
                        (shop.filter === 'ready' && !ready(p, price(i, level))) ||
                        (shop.filter === 'owned' && level < 0)
                    ) {
                        return false;
                    }
                    if (shop.slot !== 'all' && i.slot !== shop.slot) {
                        return false;
                    }
                    if (
                        shop.stat &&
                        !(shop.stat === 'protection'
                            ? ['helm', 'block', 'revive'].includes(i.stat)
                            : i.stat === shop.stat)
                    ) {
                        return false;
                    }
                    return [
                        i.name,
                        effect(i, Math.max(0, level)),
                        ...Object.keys(i.craft).map((k) => MATERIALS[k].name),
                    ]
                        .join('')
                        .replaceAll(' ', '')
                        .includes(query);
                })
                .map((id) => {
                    const item = byId.get(id);
                    const related = item && (item.craft[shop.id] || price(item, levelOf(p, item))?.[shop.id]);
                    return tile(p, id, shop.id, related ? 'linked' : '');
                });
            if (shop.reverse) {
                tiles.reverse();
            }
            return tiles.length ? `<section><h3>${title}</h3><div>${tiles.join('')}</div></section>` : '';
        })
        .join('');
}
function loadout(p) {
    return Object.entries(SLOTS)
        .map(([slot, name]) => {
            const item = worn(p, slot);
            return item
                ? tile(p, item.id, null, '', null)
                : `<button disabled aria-label="${name} 비어 있음" data-tip="${name} 비어 있음">${icon(slot)}</button>`;
        })
        .join('');
}
function upgrades(p, id, base) {
    const item = byId.get(id);
    const rows = [];
    if (item) {
        const level = levelOf(p, item),
            from = base ? 0 : Math.max(0, level);
        if (price(item, from)) {
            rows.push(
                `<button class="shop-tile" data-preview data-tip="${item.name}${tier(from + 1)} / ${effect(item, from + 1)} / ${costText(price(item, from))}"><span class="shop-square">${art(id)}<i>+${from + 1}</i></span></button>`,
            );
        }
    } else {
        for (const i of ITEMS) {
            const level = levelOf(p, i),
                cost = price(i, level);
            if (!i.craft[id] && !cost?.[id]) {
                continue;
            }
            const basic = level >= 0 && !cost?.[id];
            const n = (basic ? i.craft : cost)[id];
            const shortage = Math.max(0, n - p.bag[id]);
            rows.push(
                tile(
                    p,
                    i.id,
                    null,
                    '',
                    basic ? '보유' : shortage ? `<span class="shop-loss">−${shortage}</span>` : '×' + n,
                    basic,
                ),
            );
        }
    }
    const blanks = '<span class="empty-recipe"></span>'.repeat(Math.max(0, 7 - rows.length));
    return rows.join('') + blanks;
}
function details(p, id, base, back, locked, preview) {
    const item = byId.get(id),
        level = item ? levelOf(p, item) : -1;
    const cost = item && price(item, base ? -1 : preview ? Math.max(level, 0) : level);
    const target = base ? 0 : preview ? Math.max(level, 0) + 1 : cost ? level + 1 : level;
    const isPreview = preview && level < 0;
    const title = item ? item.name + tier(target) : MATERIALS[id].name;
    const current = item && worn(p, item.slot);
    const parts = cost
        ? Object.entries(cost)
              .map(([k, n]) => {
                  const have = p.bag[k],
                      ok = have >= n;
                  return tile(
                      p,
                      k,
                      null,
                      ok ? 'enough' : 'short',
                      `${shortName[k]} ${have} / ${n}${ok ? ' ✓' : '<br><span class="shop-loss">' + (n - have) + '개 부족</span>'}`,
                  );
              })
              .join('')
        : '';
    const costLine = cost ? money(cost) : item ? '최대 단계' : '보유 ' + p.bag[id] + '개';
    const sources = cost
        ? Object.entries(cost)
              .filter(([k, n]) => n > p.bag[k])
              .map(([k]) => MATERIALS[k].source)
        : [];
    const text = item
        ? [
              (level >= 0 && cost && !base ? effect(item, level) + ' → ' : '') + effect(item, target),
              explanation[item.stat],
              isPreview
                  ? '먼저 기본 장비를 제작하세요.'
                  : current && item !== current
                    ? `교체 시 ${current.name} · ${effect(current, levelOf(p, current))} 해제`
                    : level < 0 && !current
                      ? '제작 시 바로 장착'
                      : '',
              sources.length ? '획득처 · ' + sources.join(', ') : '',
          ].filter(Boolean)
        : ['획득처 · ' + MATERIALS[id].source, '상위 아이템을 선택하면 필요한 재료를 볼 수 있습니다.'];
    const label = locked
        ? '제작 확인 중'
        : isPreview
          ? '기본 장비 보기'
          : base
            ? '보유 중'
            : !item
              ? '재료'
              : !cost
                ? '최대 단계'
                : !ready(p, cost)
                  ? '재료 부족'
                  : level < 0
                    ? '제작'
                    : '+' + (level + 1) + ' 강화';
    return `<div class="shop-builds"><div>상위 아이템<button data-close aria-label="닫기">×</button></div><div class="shop-up">${upgrades(p, id, base)}</div></div>
 <div class="forge-path">
 <button data-back aria-label="뒤로" ${back ? '' : 'disabled'}>←</button>
 ${level >= 0 ? '<button data-base>' + (base ? '현재 단계' : '기본 제작식') + '</button>' : ''}
 <div class="recipe-node"><span class="shop-square">${art(id)}</span><small>${costLine}</small></div>
 ${parts ? `<div class="shop-parts">${isPreview ? tile(p, id, null, 'short', '기본 장비') : ''}${parts}</div>` : ''}
 </div>
 <section class="shop-desc"><div>${art(id)}<div><strong>${title}</strong><small>${costLine}</small></div><span>${item ? (level < 0 ? '미보유' : isEquipped(p, item) ? '착용 중' : '보유 중') : '재료'}</span></div>
 ${text.map((line) => '<p>' + line + '</p>').join('')}</section>
 <button class="shop-buy" ${isPreview ? 'data-preview' : 'data-intent="forge"'} ${!isPreview && (locked || base || !item || !ready(p, cost)) ? 'disabled' : ''}>${label}</button>`;
}

export class Forge {
    constructor(dialog, player) {
        this.dialog = dialog;
        this.history = [];
        this.filter = 'all';
        this.slot = 'all';
        this.id = materials.reduce((a, b) => (player.bag[b] > player.bag[a] ? b : a));
        dialog.innerHTML = `<section class="forge-shop">
 <nav aria-label="착용 장비"></nav>
 <main>
 <header id="gear-title" aria-label="대장간"><button data-filter="ready">제작 가능</button><button data-filter="all">전체 아이템</button><button data-filter="owned">보유 아이템</button></header>
 <label class="shop-search"><input type="search" aria-label="아이템 검색" placeholder="아이템, 능력치, 재료 검색" maxlength="50"></label>
 <div class="shop-types">${filters(axes, 'slot')}<button data-reverse data-tip="순서 뒤집기" aria-label="순서 뒤집기">⇅</button></div>
 <div class="shop-browser"><aside><button data-clear data-tip="필터 초기화" aria-label="필터 초기화">≡×</button>${filters(stats, 'stat')}</aside>
 <section class="gear-list"><div class="gear-scroll forge-catalogue"></div></section></div>
 <footer><button data-prev>뒤로</button><button data-clear>초기화</button><section></section></footer>
 </main>
 <section class="forge-tree" aria-live="polite"></section>
 <div class="shop-tooltip" hidden></div></section>`;
        this.list = dialog.querySelector('.forge-catalogue');
        this.tree = dialog.querySelector('.forge-tree');
        this.search = dialog.querySelector('input');
        this.search.oninput = () => this.render(this.player, { top: 0, detail: 0 });
        const tip = dialog.querySelector('.shop-tooltip');
        const shop = dialog.querySelector('.forge-shop');
        shop.onpointerover = (e) => {
            const el = e.target.closest('[data-tip]');
            if (!el || e.pointerType === 'touch') {
                return;
            }
            tip.textContent = el.dataset.tip;
            tip.hidden = false;
            const r = el.getBoundingClientRect(),
                parent = shop.getBoundingClientRect();
            tip.style.left = Math.min(parent.width - tip.offsetWidth - 5, Math.max(4, r.left - parent.left)) + 'px';
            tip.style.top =
                (r.bottom - parent.top + tip.offsetHeight + 5 < parent.height
                    ? r.bottom - parent.top + 3
                    : r.top - parent.top - tip.offsetHeight - 3) + 'px';
        };
        shop.onpointerout = () => (tip.hidden = true);
        shop.addEventListener('scroll', () => (tip.hidden = true), true);
    }
    position() {
        return {
            id: this.id,
            base: this.base,
            filter: this.filter,
            slot: this.slot,
            stat: this.stat,
            reverse: this.reverse,
            query: this.search.value,
            preview: this.preview,
            top: this.list.scrollTop,
            detail: this.tree.querySelector('.forge-path')?.scrollTop ?? 0,
        };
    }
    click(button, p, submit) {
        const d = button.dataset;
        const previous = this.position();
        if (d.intent === 'forge') {
            const item = byId.get(this.id);
            const level = levelOf(p, item);
            if (this.pending.has(item) || this.base || !ready(p, price(item, level))) {
                return;
            }
            // The simulation validates the expected level as well. Hold across
            // the acknowledgement so a second tap cannot buy the next level.
            this.pending.set(item, { level, start: performance.now() });
            button.disabled = true;
            button.textContent = '제작 확인 중';
            submit({ type: 'world', intent: 'forge', item: item.id, level });
            return;
        }
        if (d.slot || d.stat || 'reverse' in d || 'clear' in d) {
            if (d.slot) {
                this.slot = d.slot;
            }
            if (d.stat) {
                this.stat = this.stat === d.stat ? null : d.stat;
            }
            if ('reverse' in d) {
                this.reverse = !this.reverse;
            }
            if ('clear' in d) {
                this.filter = 'all';
                this.stat = null;
                this.slot = 'all';
                this.reverse = false;
                this.search.value = '';
            }
            this.render(p, { top: 0, detail: 0 });
            return;
        }
        if (d.filter) {
            this.filter = d.filter;
            this.render(p, { top: 0, detail: previous.detail });
            return;
        }
        if (d.back !== undefined || 'prev' in d) {
            const state = this.history.pop();
            if (state) {
                this.id = state.id;
                this.base = state.base;
                this.filter = state.filter;
                this.slot = state.slot;
                this.stat = state.stat;
                this.reverse = state.reverse;
                this.search.value = state.query;
                this.preview = state.preview;
                this.render(p, state);
            }
            return;
        }
        this.preview = false;
        if ('preview' in d) {
            this.preview = !previous.preview;
            this.base = false;
        } else if (d.base !== undefined) {
            this.base = !this.base;
        } else if (d.item || d.material) {
            this.id = d.item || d.material;
            this.base = d.recipe === 'base';
        } else {
            return;
        }
        if (!!previous.preview !== this.preview || this.id !== previous.id || !!this.base !== !!previous.base) {
            this.history.push(previous);
        }
        this.render(p, { top: previous.top, detail: 0 });
    }
    pending = new Map();
    update(p, changed) {
        for (const [item, { level, start }] of this.pending) {
            const elapsed = performance.now() - start;
            if (elapsed >= 2500 || (levelOf(p, item) !== level && elapsed >= 500)) {
                this.pending.delete(item);
                changed = true;
            }
        }
        if (changed) {
            this.render(p);
        }
    }
    render(p, { top, detail } = this.position()) {
        const focus = this.dialog.contains(document.activeElement) ? document.activeElement : null;
        const selector = focus?.dataset;
        const area = focus?.closest('.gear-list,.forge-tree,nav');
        this.dialog
            .querySelectorAll('[data-filter]')
            .forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.filter === this.filter)));
        this.player = p;
        this.dialog.querySelector('.shop-tooltip').hidden = true;
        this.dialog.querySelector('[data-prev]').disabled = !this.history.length;
        this.dialog
            .querySelectorAll('[data-slot],[data-stat],[data-reverse]')
            .forEach((btn) =>
                btn.setAttribute(
                    'aria-pressed',
                    String(
                        btn.dataset.slot === this.slot ||
                            (!!this.stat && btn.dataset.stat === this.stat) ||
                            ('reverse' in btn.dataset && !!this.reverse),
                    ),
                ),
            );
        this.list.innerHTML = catalogue(p, this);
        this.dialog.querySelector('footer section').innerHTML = money(p.bag);
        this.tree.innerHTML = details(
            p,
            this.id,
            this.base,
            this.history.length > 0,
            this.pending.has(byId.get(this.id)),
            this.preview,
        );
        this.dialog.querySelector('nav').innerHTML = loadout(p);
        this.list.scrollTop = top;
        this.tree.querySelector('.forge-path').scrollTop = detail;
        if (area && selector && !focus.isConnected) {
            const key = ['item', 'material', 'intent', 'back', 'base'].find((k) => k in selector);
            const replacement = key && area.querySelector('button[data-' + key + '="' + selector[key] + '"]');
            (replacement || this.tree.querySelector('[data-back]'))?.focus({ preventScroll: true });
        }
    }
}
