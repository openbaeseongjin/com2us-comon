import { ITEMS, UNARMED, isEquipped } from '../sim/gear.js';
import { weaponIcon, weaponSkill } from './arsenal.js';
const icons = {
    forge: 'M2 12H30L27 17H22Q15 22 23 25H27V29H9V25H13Q17 22 11 17H8Z M5 12V8H16V12 M19 9L23 5 27 9 M17 3L22 8',
    hand: weaponIcon(UNARMED),
    weapon: weaponIcon(0),
    head: 'M4 14Q4 3 16 3T28 14V23L20 29V19L25 16 16 17 7 16 12 19V29L4 23Z M16 3V12L4 10M16 12L28 10M16 17V26',
    armor: 'M11 3Q16 11 21 3L29 7 27 15 23 14 24 27 16 30 8 27 9 14 5 15 3 7Z M5 6L16 14 27 6M16 14V27M9 20L16 24 23 20',
    feet: 'M5 4H22L19 17 28 23V28H5L8 17Z M6 9H21M7 14H18M6 24H27M14 21L18 17',
    ring: 'M10 9L6 4 11 2H21L26 4 22 9 16 13Z M9 9A11 11 0 1 0 23 9M12 11A7 7 0 1 0 20 11 M11 2L16 13 21 2',
    eye: 'M2 16Q16 -3 30 16Q16 35 2 16Z M22 16A6 6 0 1 1 10 16A6 6 0 1 1 22 16M16 13V19',
    charm: 'M3 4L10 14 16 18 22 14 29 4M16 10L25 19 16 29 7 19Z M16 15L20 19 16 23 12 19Z',
    soul: 'M16 2L27 12 24 24 16 30 8 24 5 12Z M16 2L12 13 16 30 20 13Z M5 12L12 13H20L27 12',
    fang: 'M3 28Q14 19 11 5L19 3 28 9Q23 25 3 28Z M12 10L24 16',
    shard: 'M5 23L12 10 18 11 25 2 25 18 16 29Z M5 23L16 18 25 2M16 18V29',
    heart: 'M17 2Q11 9 10 16L6 11Q-1 26 16 30Q34 27 25 10L21 15Z M16 29Q8 25 16 17Q24 25 16 29Z',
};
export function icon(key, item) {
    const path = item && key === 'weapon' ? weaponIcon(item.weapon) : (icons[item?.id] ?? icons[key]);
    return `<svg aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${path}"/></svg>`;
}
const labels = {
    power: '공격력',
    crit: '치명타 확률',
    maxHp: '최대 체력',
    speed: '이동속도',
    helm: '치명상 무효',
    block: '피해 무효',
    revive: '부활',
};
export function amount(key, n) {
    if (key === 'helm' || key === 'revive') {
        return n + '회';
    }
    if (key === 'block' && Math.abs(n - 100 / 3) < 0.01) {
        return '1/3 확률';
    }
    return (['power', 'maxHp', 'speed'].includes(key) ? '+' : '') + n + '%';
}
export function effect(item, level) {
    const extra = labels[item.stat] + ' ' + amount(item.stat, item.values[level]);
    if (item.slot === 'weapon') {
        return weaponSkill(item.weapon) + (level > 0 ? ' · ' + extra : '');
    }
    return extra;
}
export const explanation = {
    helm: '마왕전에서 쓰러질 피해를 받으면 한 번씩 막습니다.',
    block: '마왕전에서 피격마다 판정합니다. 막으면 투구를 아낍니다.',
    revive: '마왕전에서 쓰러지면 체력을 모두 회복하고 부활합니다.',
    speed: '사냥터와 마왕전에서 지상 이동이 빨라집니다.',
    crit: '치명타로 체력에 두 배의 피해를 줍니다. 강인도 피해는 같습니다.',
};
export function worn(p, slot) {
    return ITEMS.find((i) => i.slot === slot && isEquipped(p, i));
}
