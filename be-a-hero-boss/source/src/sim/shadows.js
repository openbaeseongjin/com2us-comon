import { STEP_MS } from './frame.js';
import { createShadow } from './shadow-combat.js';

const cooldown = 60000 / STEP_MS;
const disengage = 5000 / STEP_MS;
const remaining = (ticks) => Math.ceil((ticks * STEP_MS) / 1000);

function targeted(world, p) {
    return world.hunt.monsters.some((m) => m.hp > 0 && m.victim === p.id && m.state !== 'idle');
}

export function trackCombat(world, p) {
    const h = p.battle.hero;
    if (targeted(world, p) || h.hurtMs || h.reaction || h.attack || h.charging || h.contactMs) {
        p.combatUntil = world.tick + disengage;
    }
}

// Evaluate after the hunting tick, so a hit or acquisition on the request tick wins.
export function shadowBlock(world, p, tick = world.tick) {
    if (!p || p.pending || !p.hp || !['village', 'field'].includes(p.place)) {
        return '개입 불가';
    }
    if (tick < p.shadowReadyTick) {
        return `재소환 ${remaining(p.shadowReadyTick - tick)}초`;
    }
    if (p.place === 'field') {
        const h = p.battle.hero;
        if (targeted(world, p) || h.hurtMs || h.reaction || h.attack || h.charging) {
            return '전투 중';
        }
        if (h.air || h.dodgeMs || h.parryMs || h.recoveryMs || h.landingMs) {
            return '동작 중';
        }
    }
    if (tick < p.combatUntil) {
        return `전투 이탈 ${remaining(p.combatUntil - tick)}초`;
    }
    return '';
}

export function joinShadow(world, slot, arena, tick, challengeId) {
    const seat = world.players.findIndex((p) => p.id === slot.id);
    const p = world.players[seat];
    if (slot.actor.state !== 'title' || shadowBlock(world, p) || arena.shadows.some((s) => s.id === p.id)) {
        return;
    }
    const shadow = createShadow(arena, p.id, seat, tick);
    shadow.lifeId = slot.lifeId;
    slot.actor.neutral();
    slot.epoch++;
    p.shadowFrom = p.place;
    p.shadowResult = null;
    p.lastShadowId = challengeId;
    p.place = 'shadow';
    p.input = {};
    p.gate = null;
    p.waitMs = 0;
    if (p.battle) {
        p.battle.queued = null;
    }
    arena.shadows.push(shadow);
}

export function returnShadow(world, slot, arena, tick) {
    const p = world.players.find((p) => p.id === slot.id);
    if (p.place !== 'shadow') {
        return;
    }
    const actor = arena.shadows.find((s) => s.id === p.id);
    p.shadowResult = {
        hits: actor.hits,
        damage: actor.damageDealt,
        reason: !actor.hp ? 'dead' : tick >= actor.endTick ? 'timeout' : arena.status === 'dead' ? 'stopped' : 'leave',
    };
    arena.shadows = arena.shadows.filter((s) => s.id !== p.id);
    slot.epoch++;
    slot.actor.neutral();
    p.place = p.shadowFrom;
    p.shadowFrom = null;
    p.shadowReadyTick = tick + cooldown;
    p.input = {};
    p.lastInput = tick;
}

export function shadowInput(s, value, tick) {
    if (s.spawning) {
        return;
    }
    const old = s.input;
    s.input = { ...value };
    for (const key of ['attackPressed', 'heavyPressed', 'parryPressed', 'dodge']) {
        if (old[key]) {
            s.input[key] = true;
        }
    }
    s.lastInput = tick;
}
