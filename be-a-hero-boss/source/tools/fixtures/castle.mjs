import assert from 'node:assert/strict';
import { createBattle, equip } from '../../src/sim/core.js';
import { gearStats } from '../../src/sim/gear.js';
import { castleGate, villageToField, regionAt, GATE_WAIT_MS } from '../../src/sim/world-map.js';
import { STEP_MS } from '../../src/sim/frame.js';

// Test checkpoint only. Admission, including ties and occupied gates, always runs in the live simulation.
function position(target, ids, point, waited) {
    const state = target.save ? target.save() : target;
    const match = state.match ?? state;
    const seed = match.content.world.hunt.seed;
    const { x, y, angle = -Math.PI / 2 } = point(seed);
    for (const id of ids) {
        const p = match.content.world.players.find((player) => player.id === id);
        assert.ok(p && ['village', 'field'].includes(p.place), 'expected a free seat: ' + id);
        const slot = match.slots.find((seat) => seat.id === id);
        slot.actor.navigation = null;
        const battle = createBattle();
        equip(battle.hero, p.weapon);
        Object.assign(battle.hero, gearStats(p), { hp: p.hp, x, y, angle });
        Object.assign(p, {
            place: 'field',
            battle,
            input: {},
            lastInput: match.tick,
            region: regionAt(x, y, seed),
            blockTravel: false,
            gate: waited ? 'boss' : null,
            waitMs: waited * STEP_MS,
        });
    }
    target.load?.(state);
    return state;
}

export function atCastleGate(target, ids, waited = GATE_WAIT_MS / STEP_MS - 1) {
    assert.ok(Number.isInteger(waited) && waited >= 0 && waited * STEP_MS < GATE_WAIT_MS);
    return position(target, ids, castleGate, waited);
}

export function atField(target, ids) {
    return position(target, ids, (seed) => villageToField({ x: 560, y: 61, angle: -Math.PI / 2 }, seed), 0);
}

export function villageExit(tick) {
    assert.ok(tick >= 0 && tick < 46);
    return { type: 'move', x: 0, y: -1 };
}
