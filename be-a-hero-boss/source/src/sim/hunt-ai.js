import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { GATES, hasLine, regionAt } from './world-map.js';
import { UNARMED } from './gear.js';

// A small input-only policy for exercising both sides of the world. The same
// path is usable when a human leaves a hunt. No actor or loot is mutated here.
export function fieldDecision(tick, seat, view) {
    const world = view.content.world;
    const p = world.players[seat];
    if (p.pending) {
        return { type: 'world', intent: 'choose', option: world.open.shortcut ? 'treasure' : 'shortcut' };
    }
    if (p.place === 'village' && view.walk) {
        if (tick < seat * 100) {
            return null;
        }
        if (p.hp < 22 || p.bag.fang + p.bag.shard + p.bag.heart >= 6) {
            const x = 560 + 60 * (seat - 2) - view.walk.x,
                y = 490 - view.walk.y;
            const length = M.hypot(x, y);
            return { type: 'move', x: length > 12 ? x / length : 0, y: length > 12 ? y / length : 0 };
        }
        const target = seat % 2 ? 'ruins' : 'hunt';
        if (view.walk.nearby === target) {
            return { type: 'move', x: 0, y: 0 };
        }
        if (target === 'ruins') {
            const dx = 560 - view.walk.x;
            if (Math.abs(dx) > 12) {
                return { type: 'move', x: Math.sign(dx), y: 0 };
            }
            return { type: 'move', x: 0, y: 1 };
        }
        if (view.walk.x < 680 && view.walk.y > 413) {
            return { type: 'move', x: 0, y: -1 };
        }
        if (view.walk.x < 680 && view.walk.y < 384) {
            return { type: 'move', x: 0, y: 1 };
        }
        return { type: 'move', x: 1, y: 0 };
    }
    if (p.place !== 'field') {
        return null;
    }
    const hero = p.battle.hero;
    const distance = (t) => M.hypot(t.x - hero.x, t.y - hero.y);
    const visible = (t) => hasLine(hero, t, world.open);
    const order = (a, b) => distance(a) - distance(b);
    const target = world.hunt.monsters.filter((m) => m.hp > 0 && visible(m)).sort(order)[0];
    const drop = world.hunt.drops.filter((d) => visible(d) && distance(d) < 165).sort(order)[0];
    const gate = GATES.find((g) => g.region === regionAt(hero.x, hero.y));
    const home = (hero.hp < 22 || p.bag.fang + p.bag.shard + p.bag.heart >= 6) && visible(gate);
    if (home && distance(gate) < 39) {
        return { type: 'input', value: { moveX: 0, moveY: 0 } };
    }
    const goal = home ? gate : (drop ?? target ?? gate);
    const d = distance(goal);
    const strike = goal === target && d < (hero.weapon === UNARMED ? 49 : 76);
    const move = !strike && d > 18;
    return {
        type: 'input',
        value: {
            aimBoss: true,
            moveX: move ? (goal.x - hero.x) / d : 0,
            moveY: move ? (goal.y - hero.y) / d : 0,
            attackPressed: strike && !hero.attack && (hero.chain < 2 || hero.stamina <= 19),
            heavyPressed: strike && !hero.attack && hero.chain >= 2 && hero.stamina > 19,
        },
    };
}
