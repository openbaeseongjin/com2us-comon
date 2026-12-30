export const SLOTS = { weapon: '무기', head: '머리', armor: '갑옷', feet: '신발', charm: '장신구', soul: '영혼석' };
export const MATERIALS = {
    fang: { name: '잿빛 송곳니', source: '잿빛 늑대' },
    shard: { name: '부서진 검 조각', source: '이름 잃은 도전자' },
    heart: { name: '잉걸 심장', source: '잉걸 바위', value: 2 },
    soul: { name: '늑대의 혼', source: '첫 사망 후 · 잿빛 늑대', value: 2 },
};

// Weapon order matches combat asset indices. Bare hands have no inventory entry.
export const UNARMED = 5;
const weapons = [
    ['sword', '한손검과 방패', { fang: 2 }],
    ['greatsword', '양손검', { shard: 4 }],
    ['spear', '창', { fang: 2, shard: 2 }],
    ['axe', '도끼', { fang: 4, heart: 1 }],
    ['hammer', '망치', { shard: 2, heart: 1 }],
].map(([id, name, craft], weapon) => ({
    id,
    name,
    weapon,
    craft,
    slot: 'weapon',
    stat: 'power',
    values: [0, 10, 25, 40, 55, 70],
    costs: [{ fang: 16 }, { fang: 2, shard: 4 }, { shard: 4 }, { heart: 1 }, { heart: 1 }],
}));
function accessory(id, name, slot, stat, values, craft) {
    return { id, name, slot, stat, values, craft, costs: [{ shard: 2 }, { heart: 1 }] };
}
export const ITEMS = [
    ...weapons,
    accessory('helm', '잿빛 투구', 'head', 'guard', [3, 5, 7], { fang: 2 }),
    accessory('mail', '파수꾼의 갑옷', 'armor', 'maxHp', [10, 15, 20], { shard: 4 }),
    accessory('boots', '늑대 가죽 장화', 'feet', 'regen', [5, 10, 15], { fang: 4 }),
    accessory('ring', '송곳니 반지', 'charm', 'power', [4, 7, 10], { fang: 4, shard: 2 }),
    accessory('seal', '수호의 인장', 'charm', 'guard', [4, 7, 10], { shard: 2, fang: 2 }),
    accessory('eye', '매의 눈', 'charm', 'crit', [4, 7, 10], { fang: 4, shard: 2 }),
    accessory('stone', '잉걸 영혼석', 'soul', 'crit', [6, 10, 14], { heart: 1 }),
    accessory('wolfStone', '늑대 영혼석', 'soul', 'guard', [3, 5, 7], { fang: 2, soul: 1 }),
];
const catalog = new Map(ITEMS.map((item) => [item.id, item]));
const slots = Object.keys(SLOTS).filter((slot) => slot !== 'weapon');
export function createGear() {
    return {
        levels: Object.fromEntries(ITEMS.map((item) => [item.id, -1])),
        worn: Object.fromEntries(slots.map((slot) => [slot, null])),
    };
}
export function ownsWeapon(p, weapon) {
    return (
        weapon === UNARMED || (Number.isInteger(weapon) && !!weapons[weapon] && p.gear.levels[weapons[weapon].id] >= 0)
    );
}
export function validGear(gear, weapon) {
    return (
        !!gear?.levels &&
        !!gear.worn &&
        ownsWeapon({ gear }, weapon) &&
        ITEMS.every((item) => {
            const level = gear.levels[item.id];
            return Number.isInteger(level) && level >= -1 && level < item.values.length;
        }) &&
        slots.every((slot) => {
            const id = gear.worn[slot];
            return id === null || (catalog.get(id)?.slot === slot && gear.levels[id] >= 0);
        })
    );
}
export const levelOf = (p, item) => p.gear.levels[item.id];
export const isEquipped = (p, item) =>
    item.slot === 'weapon' ? p.weapon === item.weapon : p.gear.worn[item.slot] === item.id;
export function gearStats(p) {
    const stats = { power: p.blessing ?? 0, guard: 0, crit: 0, maxHp: 100, regen: 0 };
    const main = weapons[p.weapon];
    if (main && ownsWeapon(p, p.weapon)) {
        stats.power += main.values[levelOf(p, main)];
    }
    for (const slot of slots) {
        const item = catalog.get(p.gear.worn[slot]);
        if (item) {
            stats[item.stat] += item.values[levelOf(p, item)];
        }
    }
    stats.crit = Math.min(100, stats.crit);
    return stats;
}
export function materialValue(bag) {
    return Object.entries(bag).reduce((total, [key, amount]) => total + amount * (MATERIALS[key].value ?? 1), 0);
}
// Preserve the value of materials already spent for the death reward.
export function itemValue(item, level) {
    if (level < 0) {
        return 0;
    }
    let total = 0;
    for (const cost of [item.craft, ...item.costs.slice(0, level)]) {
        total += materialValue(cost);
    }
    return total;
}
export function gearValue(p) {
    return ITEMS.reduce((sum, item) => sum + itemValue(item, levelOf(p, item)), 0);
}
export function updateMaxHealth(p, before) {
    const after = gearStats(p).maxHp;
    if (before === after) {
        return;
    }
    // Removing armor cannot kill the wearer. Carry any loss below 1 HP across re-equips.
    const raw = (p.battle?.hero.hp ?? p.hp) + after - before - p.hpDebt;
    p.hp = Math.max(1, raw);
    p.hpDebt = p.hp - raw;
    if (p.battle) {
        p.battle.hero.hp = p.hp;
    }
}
export function gearActionValid(action) {
    const item = catalog.get(action.item);
    return (
        action.type === 'world' &&
        !!item &&
        ['forge', 'equip', 'remove'].includes(action.intent) &&
        Number.isInteger(action.level) &&
        action.level >= -1 &&
        action.level < item.values.length
    );
}
export function price(item, level) {
    return level < 0 ? item.craft : item.costs[level];
}
export function ready(p, cost) {
    return !!cost && Object.entries(cost).every(([key, n]) => p.bag[key] >= n);
}
export function changeGear(p, action) {
    if (!gearActionValid(action)) {
        return false;
    }
    const item = catalog.get(action.item);
    const level = levelOf(p, item);
    if (level !== action.level) {
        return false;
    }
    if (action.intent === 'forge') {
        const cost = price(item, level);
        if (!ready(p, cost)) {
            return false;
        }
        for (const [key, n] of Object.entries(cost)) {
            p.bag[key] -= n;
        }
        p.gear.levels[item.id]++;
        if (level < 0) {
            if (item.slot === 'weapon') {
                if (p.weapon === UNARMED) {
                    p.weapon = item.weapon;
                }
            } else {
                p.gear.worn[item.slot] ??= item.id;
            }
        }
        return true;
    }
    const remove = action.intent === 'remove';
    if (level < 0 || remove !== isEquipped(p, item)) {
        return false;
    }
    if (item.slot === 'weapon') {
        p.weapon = remove ? UNARMED : item.weapon;
    } else {
        p.gear.worn[item.slot] = remove ? null : item.id;
    }
    return true;
}
