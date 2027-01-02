// 화면 오른쪽에 늘 떠 있는 조작 안내입니다. 기본 키와 지금 든 무기의 콤보를 보여 주고, 이어 가는 콤보를 밝힙니다.
import { weaponAttack } from '../sim/weapons.js';
import { UNARMED } from '../sim/gear.js';
import { AIR, weaponSkill } from './arsenal.js';

const [LIGHT, HEAVY] = ['좌', '우'];
const VILLAGE_KEYS = [
    ['WASD', '이동'],
    ['마우스', '시점'],
    ['E', '상호작용'],
    ['I', '장비'],
    ['N', '이름'],
    ['M', '소리'],
    ['Esc', '커서 꺼내기'],
];
const SHADOW_KEYS = [
    ['WASD', '이동'],
    ['마우스', '시점'],
    ['좌클릭', '평타'],
    ['우클릭', '스매시'],
    ['Shift', '구르기'],
    ['V', '마왕 보기'],
    ['G', '용사 복귀'],
    ['Esc', '커서 꺼내기'],
];

function fightKeys(weapon, field, online) {
    return [
        ['WASD', '이동'],
        ['마우스', '시점'],
        ['좌클릭', '평타'],
        ['우클릭', '스매시'],
        ['Shift', '구르기'],
        ['Space', '점프'],
        ['F', weaponSkill(weapon)],
        ['V', field ? '사냥감 보기' : '마왕 보기'],
        ...(weapon === UNARMED ? [] : [['6·7·8', '공중기 선택']]),
        ...(field ? [['I', '장비']] : []),
        ...(field ? [['Esc', '커서 꺼내기']] : online ? [] : [['P', '일시정지']]),
    ];
}

/** F로 이어지는 무기별 기술. 창의 자세 전환과 맨손의 가드는 이어지는 공격이 없습니다. */
function skillCombo(weapon) {
    return {
        0: { keys: ['F', HEAVY], names: ['패링 후 ' + weaponAttack({ weapon: 0, special: 1 }, true, 0).name] },
        1: { keys: [HEAVY + ' 길게'], names: ['모아베기'] },
        3: { keys: ['F', LIGHT, HEAVY, LIGHT], names: ['광폭화 평타 연계'] },
        4: { keys: [LIGHT, 'F', HEAVY], names: [weaponAttack({ weapon: 4, special: 2 }, true, 0).name] },
    }[weapon];
}

/** 평타를 섞은 횟수마다 달라지는 스매시. 첫 세 가지는 스매시를 한 번 더 누르면 이어집니다. */
function combosOf(hero, variant) {
    const base = { weapon: hero.weapon, shortGrip: hero.shortGrip };
    const name = (index) => weaponAttack(base, true, index).name;
    const rows = [0, 1, 2, 3, 4].map((lights) => {
        const follow = lights > 0 && lights < 4;
        return {
            keys: [...Array(lights).fill(LIGHT), HEAVY, ...(follow ? [HEAVY] : [])],
            names: follow ? [name(lights), name(lights + 4)] : [name(lights)],
        };
    });
    rows.push({ keys: ['Space', HEAVY], names: [hero.weapon === UNARMED ? name(7) : AIR[variant - 1]] });
    const skill = skillCombo(hero.weapon);
    return skill ? [...rows, skill] : rows;
}

/** 지금 이어 가는 콤보의 줄과, 그 줄에서 이미 누른 횟수 */
function progressOf(hero) {
    if (hero.reaction) {
        return null;
    }
    if (hero.follow > 0) {
        return { row: hero.follow - 4, done: hero.follow - 3 };
    }
    if (hero.attack?.heavy || hero.reach === 7) {
        const row = hero.reach > 4 ? hero.reach - 4 : hero.reach;
        return { row, done: hero.reach > 4 ? row + 2 : row + 1 };
    }
    if (hero.air) {
        return { row: 5, done: hero.air === 1 ? 1 : 2 };
    }
    return hero.chain > 0 ? { row: hero.chain, done: hero.chain } : null;
}

const chip = (key) => {
    const el = document.createElement('kbd');
    el.textContent = key;
    el.classList.toggle('light', key[0] === LIGHT);
    el.classList.toggle('heavy', key[0] === HEAVY);
    return el;
};

export class Guide {
    #key = '';
    #rows = [];

    /** @param {import('../main.js').Game} game */
    constructor(game) {
        this.game = game;
        const root = (this.root = document.createElement('aside'));
        root.id = 'guide';
        root.hidden = true;
        root.setAttribute('aria-label', '조작 안내');
        root.innerHTML = `
            <header><strong>조작 안내</strong><span><kbd>H</kbd> <i></i></span></header>
            <div class="guide-body">
                <div class="guide-keys"></div>
                <div class="guide-fight"><strong>콤보</strong><p class="guide-live"></p><ul></ul></div>
            </div>`;
        this.keys = root.querySelector('.guide-keys');
        this.fight = root.querySelector('.guide-fight');
        this.live = root.querySelector('.guide-live');
        this.list = root.querySelector('ul');
        this.toggleLabel = root.querySelector('header i');
        document.body.append(root);
    }

    toggle() {
        this.game.records.setGuideHidden(!this.game.records.data.guideHidden);
    }

    /** 지금 화면에서 보여 줄 내용. 안내가 필요 없는 장면이면 null입니다. */
    #content() {
        const { current, modes, battle, gear, practice, online, latency, shadowUI, controls } = this.game;
        if (controls.isTouch() || latency || online?.finished) {
            return null;
        }
        if (current === modes.village) {
            return current.walking && !practice
                ? { key: 'village' + !!online, keys: online ? VILLAGE_KEYS : [...VILLAGE_KEYS, ['V', '오프닝']] }
                : null;
        }
        if (current === modes.shadow) {
            return { key: 'shadow', keys: SHADOW_KEYS, shadow: shadowUI.combo };
        }
        const field = current === modes.hunt;
        if (field ? !modes.hunt.fighting || gear.active : current !== battle || !this.#inBattle()) {
            return null;
        }
        const { hero, variant, line } = (field ? modes.hunt.ui : battle.hud).arsenal.live ?? {};
        return (
            hero && {
                key: [field, !!online, hero.weapon, hero.shortGrip, variant].join(),
                keys: fightKeys(hero.weapon, field, online),
                combos: () => combosOf(hero, variant),
                hero,
                line,
            }
        );
    }

    #inBattle() {
        return ['playing', 'paused'].includes(this.game.battle.view.state);
    }

    update() {
        const content = this.#content();
        const hidden = !!this.game.records.data.guideHidden;
        this.root.hidden = !content;
        document.body.classList.toggle('guided', !!content && !hidden);
        if (!content) {
            return;
        }
        this.root.classList.toggle('folded', hidden);
        this.#text(this.toggleLabel, hidden ? '보기' : '숨기기');
        if (hidden) {
            return;
        }
        if (this.#key !== content.key) {
            this.#key = content.key;
            this.#build(content);
        }
        if (content.shadow) {
            this.#showShadow(content.shadow);
        } else if (content.hero) {
            this.#text(this.live, content.line);
            this.#light(progressOf(content.hero));
        }
    }

    #text(el, value) {
        if (el.textContent !== value) {
            el.textContent = value;
        }
    }

    #build({ keys, combos, shadow }) {
        this.keys.replaceChildren(
            ...keys.map(([key, label]) => {
                const el = document.createElement('div');
                el.append(chip(key), label);
                return el;
            }),
        );
        this.fight.hidden = !combos && !shadow;
        this.live.hidden = !!shadow;
        const rows = combos?.() ?? (shadow ? [{ keys: [LIGHT, LIGHT, HEAVY], names: [''] }] : []);
        this.#rows = rows.map(({ keys: presses, names }) => {
            const el = document.createElement('li');
            const input = document.createElement('div');
            const chips = presses.map(chip);
            input.append(...chips);
            const name = document.createElement('span');
            name.textContent = names.join(' → ');
            el.append(input, name);
            return { el, chips, name };
        });
        this.list.replaceChildren(...this.#rows.map(({ el }) => el));
    }

    #light(progress) {
        this.#rows.forEach(({ el, chips }, i) => {
            const active = progress?.row === i;
            el.classList.toggle('active', active);
            chips.forEach((key, n) => {
                key.classList.toggle('done', active && n < progress.done);
                key.classList.toggle('next', active && n === progress.done);
            });
        });
    }

    /** 분신의 콤보는 헌납된 권능과 거리에 따라 바뀌므로, 분신 화면이 정한 글자를 그대로 씁니다. */
    #showShadow(combo) {
        const [{ el, chips, name }] = this.#rows;
        const steps = [...combo.children];
        const closing = combo.classList.contains('closing');
        el.classList.add('active');
        chips.forEach((key, i) => {
            key.hidden = closing && i < 2;
            key.classList.toggle('done', steps[i].classList.contains('linked'));
        });
        this.#text(name, (closing ? steps.slice(2) : steps).map((step) => step.textContent).join(' → '));
    }
}
