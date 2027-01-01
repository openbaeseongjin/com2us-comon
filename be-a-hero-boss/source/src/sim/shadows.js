import { STEP_MS } from './frame.js';
import { GATE_WAIT_MS } from './world-map.js';
import { createShadow, SHADOW_BUFFER_MS, SHADOW_BUTTONS } from './shadow-combat.js';

export const SHADOW_REJOIN_TICKS = 30000 / STEP_MS;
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
    if (p?.place === 'dead' || p?.hp === 0) {
        return '재시작 대기 중';
    }
    if (!p || !['village', 'field'].includes(p.place)) {
        return '이동 중';
    }
    if (tick < p.shadowReadyTick) {
        return `재소환 ${remaining(p.shadowReadyTick - tick)}초`;
    }
    if (p.place === 'field') {
        const h = p.battle.hero;
        if (targeted(world, p) || h.hurtMs || h.reaction || h.attack || h.charging) {
            return '전투 중';
        }
        if (h.z > 0 || h.air || h.leapMs || h.dodgeMs || h.parryMs || h.recoveryMs || h.landingMs) {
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
    // Cancel a partial stop, but a rejected applicant must still move to reapply.
    if (p.waitMs < GATE_WAIT_MS) {
        p.gate = null;
        p.waitMs = 0;
    }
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
    p.shadowReadyTick = tick + SHADOW_REJOIN_TICKS;
    p.input = {};
    p.lastInput = tick;
}

export function shadowInput(s, value, tick) {
    const old = s.input;
    s.input = { ...value };
    // Held direction is immediately usable on arrival. Only a recent
    // action edge should survive the summon cue, and only one per tick.
    if (s.spawning && (s.spawnUntil - tick) * STEP_MS > SHADOW_BUFFER_MS) {
        for (const key of SHADOW_BUTTONS) {
            s.input[key] = false;
        }
    } else if (!SHADOW_BUTTONS.some((key) => value[key])) {
        for (const key of SHADOW_BUTTONS) {
            if (old[key]) {
                s.input[key] = true;
            }
        }
    }
    s.lastInput = tick;
}
