export const SLOTS = { weapon: '무기', head: '머리', armor: '갑옷', feet: '신발', charm: '장신구', soul: '영혼석' };
export const MATERIALS = {
    fang: { name: '잿빛 송곳니', source: '잿빛 늑대' },
    shard: { name: '부서진 검 조각', source: '이름 잃은 도전자' },
    heart: { name: '잉걸 심장', source: '잉걸 바위' },
};

// Weapon order matches the combat shortcuts. The base kit is always available.
const weapons = [
    ['sword', '한손검과 방패'],
    ['greatsword', '양손검'],
    ['spear', '창'],
    ['axe', '도끼'],
    ['hammer', '망치'],
].map(([id, name], weapon) => ({
    id,
    name,
    weapon,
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
    accessory('mail', '파수꾼의 갑옷', 'armor', 'guard', [5, 8, 11], { shard: 4 }),
    accessory('boots', '늑대 가죽 장화', 'feet', 'guard', [2, 4, 6], { fang: 4 }),
    accessory('ring', '송곳니 반지', 'charm', 'power', [4, 7, 10], { fang: 4, shard: 2 }),
    accessory('seal', '수호의 인장', 'charm', 'guard', [4, 7, 10], { shard: 2, fang: 2 }),
    accessory('stone', '잉걸 영혼석', 'soul', 'power', [6, 10, 14], { heart: 1 }),
];
const catalog = new Map(ITEMS.map((item) => [item.id, item]));
const slots = Object.keys(SLOTS).filter((slot) => slot !== 'weapon');
export function createGear() {
    return {
        levels: Object.fromEntries(ITEMS.map((item) => [item.id, item.craft ? -1 : 0])),
        worn: Object.fromEntries(slots.map((slot) => [slot, null])),
    };
}
export function validGear(gear, weapon) {
    return (
        Number.isInteger(weapon) &&
        !!weapons[weapon] &&
        !!gear?.levels &&
        !!gear.worn &&
        ITEMS.every((item) => {
            const level = gear.levels[item.id];
            return Number.isInteger(level) && level >= (item.craft ? -1 : 0) && level < item.values.length;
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
function bonus(p, stat) {
    let value = 0;
    for (const slot of slots) {
        const item = catalog.get(p.gear.worn[slot]);
        if (item?.stat === stat) {
            value += item.values[levelOf(p, item)];
        }
    }
    return value;
}
export function gearPower(p, weapon = p.weapon) {
    const item = weapons[weapon];
    return item.values[levelOf(p, item)] + bonus(p, 'power');
}
export const gearGuard = (p) => bonus(p, 'guard');
// Preserve the value of materials already spent for the death reward.
export function gearValue(p) {
    let total = 0;
    for (const item of ITEMS) {
        const level = levelOf(p, item);
        if (level < 0) {
            continue;
        }
        for (const cost of [item.craft, ...item.costs.slice(0, level)]) {
            if (cost) {
                total += (cost.fang ?? 0) + (cost.shard ?? 0) + 2 * (cost.heart ?? 0);
            }
        }
    }
    return total;
}
export function gearActionValid(action) {
    const item = catalog.get(action.item);
    return (
        action.type === 'world' &&
        !!item &&
        ['forge', 'equip', 'remove'].includes(action.intent) &&
        Number.isInteger(action.level) &&
        action.level >= (item.craft ? -1 : 0) &&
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
        if (level < 0 && !p.gear.worn[item.slot]) {
            p.gear.worn[item.slot] = item.id;
        }
        return true;
    }
    const remove = action.intent === 'remove';
    if (level < 0 || remove !== isEquipped(p, item)) {
        return false;
    }
    if (item.slot === 'weapon') {
        if (remove && p.weapon === 0) {
            return false;
        }
        p.weapon = remove ? 0 : item.weapon;
    } else {
        p.gear.worn[item.slot] = remove ? null : item.id;
    }
    return true;
}
