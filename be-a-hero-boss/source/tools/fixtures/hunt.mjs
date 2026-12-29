// An opt-in, headless hunting lane. A module gets input intents and a tick,
// without seeing peers, packets, save slots, transport or presentation.
const inReach = (hunter) => Math.abs(hunter.x) <= 1;
const SCATTER_MS = 50;
const EXCLUSIVE_MS = 500;

export const hunt = {
    key: 'hunt',
    create(ids) {
        return {
            hunters: ids.map((id, i) => ({ id, x: i < 2 ? -2 : 2, hp: 10, inventory: [] })),
            golem: { hp: 3, killer: null },
            drops: [],
        };
    },
    valid(action) {
        return (
            action.type === 'hunt' &&
            ['left', 'right', 'attack'].includes(action.intent) &&
            Object.keys(action).length === 2
        );
    },
    step({ hunters, golem, drops }, commands, { tick, dtMs, emit }) {
        const acted = new Set();
        for (const { id, action } of commands) {
            const hunter = hunters.find((h) => h.id === id);
            if (!hunter.hp || acted.has(id)) {
                continue;
            }
            acted.add(id);
            if (action.intent !== 'attack') {
                hunter.x = Math.max(-2, Math.min(2, hunter.x + (action.intent === 'right' ? 1 : -1)));
                continue;
            }
            if (!golem.hp || !inReach(hunter)) {
                continue;
            }
            golem.hp--;
            emit({ type: 'strike', tick, id, hp: golem.hp });
            if (!golem.hp) {
                golem.killer = id;
                emit({ type: 'kill', tick, id });
                for (const direction of [-1, 1]) {
                    drops.push({ item: direction < 0 ? 'steel' : 'gem', born: tick, x: 0, direction });
                }
            }
        }
        if (golem.hp && tick % 5 === 0) {
            for (const hunter of hunters) {
                if (hunter.hp && inReach(hunter)) {
                    hunter.hp--;
                    emit({ type: 'hurt', tick, id: hunter.id, hp: hunter.hp });
                }
            }
        }
        for (let i = drops.length - 1; i >= 0; i--) {
            const drop = drops[i],
                age = (tick - drop.born) * dtMs;
            drop.x = drop.direction * Math.min(1, age / SCATTER_MS);
            if (age < SCATTER_MS) {
                continue;
            }
            const holder = hunters.find(
                (h) => h.hp && h.x === drop.x && (h.id === golem.killer || age >= EXCLUSIVE_MS),
            );
            if (holder) {
                holder.inventory.push(drop.item);
                drops.splice(i, 1);
                emit({ type: 'pickup', tick, id: holder.id, item: drop.item });
            }
        }
    },
};
