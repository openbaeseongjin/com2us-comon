import { ITEMS, UNARMED, levelOf } from './gear.js';
import { statelessRandom } from '../../vendor/gamekit/deterministic.js';

export const SLOT_NAMES = { normal: '일반 공격', heavy: '강공격', special: '특수 기술' };
export const POWERS = {
    sword: {
        slot: 'special',
        boss: '정면 방어',
        shadow: '방패 돌진',
        description: '마왕이 방패를 들면 정면 피해가 80% 줄어듭니다. 분신은 돌진할 때 방패를 듭니다.',
    },
    greatsword: {
        slot: 'normal',
        boss: '이중 베기',
        shadow: '이중 베기',
        description: '마왕과 분신이 첫 베기 뒤 도전자를 다시 노리고 한 번 더 벱니다.',
    },
    spear: {
        slot: 'special',
        boss: '관통 돌진',
        shadow: '관통 돌진',
        description: '마왕과 분신이 도전자를 지나 더 멀리 돌진합니다. 옆으로 피하세요.',
    },
    axe: {
        slot: 'normal',
        boss: '광폭 회전',
        shadow: '회전 베기',
        description: '마왕과 분신이 몸을 돌려 사방을 벱니다. 등 뒤도 위험합니다.',
    },
    hammer: {
        slot: 'heavy',
        boss: '연쇄 지진',
        shadow: '지진 강타',
        description: '마왕의 내려찍기와 분신의 강타 뒤에 충격파가 퍼집니다. 점프로 넘으세요.',
    },
};
const weapons = new Map(ITEMS.filter((i) => i.slot === 'weapon').map((i) => [i.id, i]));
export const emptyOfferings = () => ({ normal: null, heavy: null, special: null });
export function validOfferings(value) {
    return (
        !!value &&
        Object.keys(value).length === 3 &&
        Object.keys(SLOT_NAMES).every(
            (slot) => value[slot] === null || (weapons.has(value[slot]) && POWERS[value[slot]].slot === slot),
        )
    );
}
export function validOffer(action) {
    const item = weapons.get(action.item);
    return (
        action.type === 'world' &&
        action.intent === 'offer' &&
        !!item &&
        Number.isInteger(action.level) &&
        action.level >= 0 &&
        action.level < item.values.length
    );
}

// Collect requests before consuming anything. A simultaneous loser keeps the weapon.
export function offerWeapons(world, slots, requests, emit) {
    const candidates = new Map();
    for (const { id, action } of requests) {
        const donor = world.players.find((p) => p.id === id);
        const { actor, critSeed } = slots.get(id);
        const item = weapons.get(action.item);
        if (
            donor.place !== 'village' ||
            donor.pending ||
            actor.state !== 'title' ||
            actor.location?.nearby !== 'altar' ||
            !item ||
            levelOf(donor, item) !== action.level
        ) {
            continue;
        }
        const slot = POWERS[item.id].slot;
        if (world.offerings[slot]) {
            continue;
        }
        const priority = statelessRandom(critSeed, world.tick);
        if (!candidates.has(slot) || priority > candidates.get(slot).priority) {
            candidates.set(slot, { donor, item, priority });
        }
    }
    for (const [slot, { donor, item }] of candidates) {
        const level = levelOf(donor, item);
        if (donor.weapon === item.weapon) {
            donor.weapon = UNARMED;
        }
        donor.gear.levels[item.id] = -1;
        world.offerings[slot] = item.id;
        emit({ type: 'world-offer', id: donor.id, item: item.id, level, slot });
    }
    if (candidates.size) {
        for (const p of world.players) {
            if (p.place === 'castle') {
                slots.get(p.id).actor.arena.offerings = { ...world.offerings };
            }
        }
    }
}
