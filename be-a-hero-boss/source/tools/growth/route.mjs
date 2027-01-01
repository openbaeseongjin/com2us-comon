import { STEP_MS } from '../../src/sim/frame.js';
import { ITEMS, isEquipped, levelOf, price, ready } from '../../src/sim/gear.js';
import { northGate, toSmith } from '../../src/sim/village-ai.js';
import { castleAction, createFieldPilot } from '../fixtures/field-pilot.mjs';

const sword = ITEMS.find((item) => item.id === 'sword');
const helm = ITEMS.find((item) => item.id === 'helm');
const plans = new Map([
    ['bare', []],
    ['sword', [[sword, 0]]],
    ['upgrade', [[sword, 1]]],
    [
        'armor',
        [
            [sword, 0],
            [helm, 0],
        ],
    ],
]);
const stop = { type: 'move', x: 0, y: 0 };

export function createRoute(name) {
    const plan = plans.get(name);
    if (!plan) {
        throw new Error('Unknown growth route ' + name);
    }
    let field,
        recipe,
        smithTicks = 0;
    return (view, p) => {
        const world = view.content.world;
        if (view.state === 'dead') {
            recipe = null;
            smithTicks = 0;
            return { type: 'respawn' };
        }
        // Finish the sword before deciding whether to take a second trip.
        const [item] = plan.find(([gear, goal]) => levelOf(p, gear) < goal) ?? [];
        const cost = item && price(item, levelOf(p, item));
        if (p.place === 'field' && item) {
            if (recipe !== cost || !field) {
                recipe = cost;
                field = createFieldPilot({ craft: cost });
            }
            return { type: 'input', value: field(world, p) };
        }
        const equip = plan.find(([gear]) => levelOf(p, gear) >= 0 && !isEquipped(p, gear));
        if (equip) {
            const [gear] = equip;
            return { type: 'world', intent: 'equip', item: gear.id, level: levelOf(p, gear) };
        }
        if (!item) {
            return castleAction(view, p);
        }
        if (!ready(p, cost)) {
            return northGate(view.walk);
        }
        if (view.walk.nearby !== 'smith') {
            return toSmith(view.walk);
        }
        if (++smithTicks < 1000 / STEP_MS) {
            return stop;
        }
        smithTicks = 0;
        return { type: 'world', intent: 'forge', item: item.id, level: levelOf(p, item) };
    };
}
