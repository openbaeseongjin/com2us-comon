import { hashBytes, statelessRandom } from '../../vendor/gamekit/deterministic.js';
import { ITEMS, gearStats, isEquipped, itemValue, levelOf, updateMaxHealth } from './gear.js';

const encoder = new TextEncoder();

export function recordContribution(battle, shadow, damage) {
    if (damage <= 0) {
        return;
    }
    let row = battle.contributions.find((e) => e.id === shadow.id && e.lifeId === shadow.lifeId);
    if (!row) {
        row = { id: shadow.id, lifeId: shadow.lifeId, damage: 0, hits: 0 };
        battle.contributions.push(row);
    }
    row.damage += damage;
    row.hits++;
}

export function standings(arena) {
    const rows = arena.contributions.filter((e) => e.damage > 0);
    const total = rows.reduce((sum, e) => sum + e.damage, 0);
    // Resolve equal damage from the match and challenge seed, independent of arrival order.
    const draw = (e) => statelessRandom(arena.lootSeed, hashBytes(encoder.encode(e.id)));
    rows.sort((a, b) => b.damage - a.damage || draw(a) - draw(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const ranked = rows.map((row, i) => ({ ...row, rank: i + 1, percent: Math.floor((100 * row.damage) / total) }));
    // Allocate rounding remainders only for display. Rank always uses exact damage.
    const left = 100 - ranked.reduce((sum, row) => sum + row.percent, 0);
    const remainder = (row) => (100 * row.damage) % total;
    for (const row of [...ranked].sort((a, b) => remainder(b) - remainder(a)).slice(0, left)) {
        row.percent++;
    }
    return ranked;
}

export function lootPool(p) {
    return ITEMS.filter((item) => isEquipped(p, item) && levelOf(p, item) >= 0)
        .map((item) => ({
            item: item.id,
            originalLevel: levelOf(p, item),
            level: Math.max(0, levelOf(p, item) - 1),
            value: itemValue(item, levelOf(p, item)),
        }))
        .sort((a, b) => b.value - a.value || b.originalLevel - a.originalLevel);
}

function give(player, pool, index, convert) {
    const [drop] = pool.splice(index, 1);
    const item = ITEMS.find((i) => i.id === drop.item);
    const previousLevel = levelOf(player, item);
    // Salvage only one basic component, never the full upgrade investment.
    const material = convert ? (item.craft.fang ? 'fang' : item.craft.shard ? 'shard' : 'heart') : null;
    if (material) {
        player.bag[material]++;
    } else {
        const before = gearStats(player).maxHp;
        player.gear.levels[item.id] = drop.level;
        updateMaxHealth(player, before);
        if (player.battle) {
            Object.assign(player.battle.hero, gearStats(player));
        }
    }
    return {
        item: item.id,
        level: drop.level,
        originalLevel: drop.originalLevel,
        previousLevel,
        material,
        amount: convert ? 1 : 0,
    };
}

export function settleLoot(world, slots, challenger, arena, emit) {
    if (world.lastLoot?.challengeId === arena.challengeId) {
        return;
    }
    const player = (id) => world.players.find((p) => p.id === id);
    const eligible = arena.contributions.filter((e) => {
        const p = player(e.id);
        return p && e.id !== challenger.id && slots.get(e.id)?.lifeId === e.lifeId && p.place !== 'dead' && !p.pending;
    });
    const entries = standings({ contributions: eligible, lootSeed: arena.lootSeed }).map((row) => ({
        ...row,
        reward: null,
    }));
    if (!entries.length) {
        return;
    }
    const pool = lootPool(challenger);
    // Each rank gets one pick, even when its only option is salvage.
    for (const row of entries) {
        if (!pool.length) {
            break;
        }
        const p = player(row.id);
        const i = pool.findIndex((drop) => p.gear.levels[drop.item] < drop.level);
        row.reward = give(p, pool, Math.max(i, 0), i < 0);
    }
    world.lastLoot = { type: 'shadow-loot', challengeId: arena.challengeId, challengerId: challenger.id, entries };
    emit(world.lastLoot);
}
