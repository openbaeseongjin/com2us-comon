// Register gameplay here once. See tools/fixtures/README.md for the delayed loot scenario.
import { worldRule } from './world.js';
export const gameContent = [worldRule];

export function createContent(modules, ids, seed) {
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
    let state = Object.fromEntries(modules.map((rule) => [rule.key, rule.create(seats, seed)]));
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
        tick(tick, dtMs, emit, slots, requestChallenge) {
            for (const [key, rule] of rules) {
                const actions = inboxes.get(key);
                rule.step(state[key], actions, { tick, dtMs, ids: seats, emit, slots, requestChallenge });
                actions.length = 0;
            }
        },
        save() {
            return structuredClone(state);
        },
        // Keep physics memory out of the frequently published UI snapshots.
        checkpoint() {
            const data = structuredClone(state);
            for (const [key, rule] of rules) {
                if (rule.checkpoint) {
                    data[key].solver = rule.checkpoint(state[key]);
                }
            }
            return data;
        },
        dispose() {
            for (const [key, rule] of rules) {
                rule.dispose?.(state[key]);
            }
        },
        validate(value) {
            if (!value || typeof value !== 'object' || Object.keys(value).length !== rules.size) {
                return false;
            }
            for (const [key, rule] of rules) {
                if (!Object.hasOwn(value, key) || (rule.validate && !rule.validate(value[key], seats, seed))) {
                    return false;
                }
            }
            return true;
        },
        load(value) {
            this.dispose();
            state = structuredClone(value);
            for (const [key, rule] of rules) {
                if (rule.restore) {
                    rule.restore(state[key], state[key].solver);
                    delete state[key].solver;
                }
            }
            for (const actions of inboxes.values()) {
                actions.length = 0;
            }
        },
    };
}
