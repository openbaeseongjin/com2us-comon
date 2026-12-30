import { STEP_MS } from '../../src/sim/frame.js';
import { ITEMS, isEquipped, levelOf, price, ready } from '../../src/sim/gear.js';
import { villageRoute } from '../../src/sim/village-ai.js';
import { GATE_WAIT_MS } from '../../src/sim/world-map.js';
import { createFieldPilot, destination } from '../fixtures/field-pilot.mjs';

const sword = ITEMS.find((item) => item.id === 'sword');
const helm = ITEMS.find((item) => item.id === 'helm');
const plans = new Map([
    ['bare', []],
    ['wolfStone', [[ITEMS.find((item) => item.id === 'wolfStone'), 0]]],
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
    let last, path, field, recipe, smithTicks;
    return (view, p) => {
        const world = view.content.world;
        if (p.place === 'dead' || p.pending) {
            last = recipe = null;
            if (view.state === 'dead') {
                return { type: 'respawn' };
            }
            return { type: 'world', intent: 'choose', option: world.open.shortcut ? 'treasure' : 'shortcut' };
        }
        // Finish the sword before deciding whether to take a second trip.
        const [item] = plan.find(([gear, goal]) => levelOf(p, gear) < goal) ?? [];
        const cost = item && price(item, levelOf(p, item));
        if (p.place === 'field') {
            last = null;
            if (recipe !== cost || !field) {
                recipe = cost;
                field = createFieldPilot({ craft: cost ?? {} });
            }
            return { type: 'input', value: field(world, p) };
        }
        const equip = plan.find(([gear]) => levelOf(p, gear) >= 0 && !isEquipped(p, gear));
        if (equip) {
            const [gear] = equip;
            return { type: 'world', intent: 'equip', item: gear.id, level: levelOf(p, gear) };
        }
        const target = !item ? 'boss' : ready(p, cost) ? 'smith' : destination({ craft: cost });
        const { x, y, nearby } = view.walk;
        if (last !== target) {
            last = target;
            smithTicks = 0;
            path = villageRoute(target, view.walk);
        }
        if (nearby === (target === 'forest' ? 'hunt' : target)) {
            if (target === 'boss' && p.waitMs >= GATE_WAIT_MS) {
                // Move to rearm the request without retracing the full village route.
                return { type: 'move', x: 0, y: 1 };
            }
            if (target === 'smith' && ++smithTicks >= 1000 / STEP_MS) {
                smithTicks = 0;
                return { type: 'world', intent: 'forge', item: item.id, level: levelOf(p, item) };
            }
            return stop;
        }
        if (path.length > 1 && Math.hypot(path[0][0] - x, path[0][1] - y) < 7) {
            path.shift();
        }
        const dx = path[0][0] - x;
        const dy = path[0][1] - y;
        const distance = Math.hypot(dx, dy);
        return distance ? { type: 'move', x: dx / distance, y: dy / distance } : stop;
    };
}
