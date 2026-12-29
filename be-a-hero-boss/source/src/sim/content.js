// Register gameplay here once. See tools/fixtures/README.md for the delayed loot scenario.
import { worldRule } from './world.js';
export const gameContent = [worldRule];

export function createContent(modules, ids) {
    const rules = new Map(),
        inboxes = new Map();
    const seats = Object.freeze([...ids]);
    for (const rule of modules) {
        if (
            !/^[a-z][\w-]*$/i.test(rule.key) ||
            rules.has(rule.key) ||
            ['move', 'challenge', 'respawn', 'variant', 'weapon', 'input'].includes(rule.key)
        ) {
            throw new Error('Invalid or duplicate rule ' + rule.key);
        }
        rules.set(rule.key, rule);
        inboxes.set(rule.key, []);
    }
    let state = Object.fromEntries(modules.map((rule) => [rule.key, rule.create(seats)]));
    return {
        valid(action) {
            return rules.get(action?.type)?.valid(action) === true;
        },
        collect(id, action, key = action.type) {
            inboxes.get(key).push({ id, action });
        },
        get(key) {
            return state[key];
        },
        tick(tick, dtMs, emit, slots, begin) {
            for (const [key, rule] of rules) {
                const actions = inboxes.get(key);
                rule.step(state[key], actions, { tick, dtMs, ids: seats, emit, slots, begin });
                actions.length = 0;
            }
        },
        save() {
            return structuredClone(state);
        },
        validate(value) {
            if (!value || typeof value !== 'object' || Object.keys(value).length !== rules.size) {
                return false;
            }
            for (const [key, rule] of rules) {
                if (!Object.hasOwn(value, key) || (rule.validate && !rule.validate(value[key], seats))) {
                    return false;
                }
            }
            return true;
        },
        load(value) {
            state = structuredClone(value);
            for (const actions of inboxes.values()) {
                actions.length = 0;
            }
        },
    };
}
