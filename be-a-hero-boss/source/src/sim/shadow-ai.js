import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { UNARMED } from './gear.js';
import { SHADOW_ATTACKS, attackSpec, shadowCanMove, shadowHeavyPattern } from './shadow-combat.js';
import { shadowBlock } from './shadows.js';
import { offeringFor } from './village-ai.js';

// Remaining boss health, in percent. Non-overlapping windows also resolve the
// first decision after a controller handoff without any private AI timers.
const windows = [
    [68, 72],
    [73, 85],
    [40, 67],
    [10, 39],
];

function joinOpportunity(seat, p, world, arena, challenge) {
    if (challenge.playerId === p.id || p.lastShadowId === challenge.id) {
        return false;
    }
    const [low, high] = windows[seat];
    const remaining = (100 * arena.boss.hp) / arena.boss.maxHp;
    if (remaining < low || remaining > high || shadowBlock(world, p)) {
        return false;
    }
    // Keep farming after a teammate intervenes unless a healthy challenger
    // is about to win. This is a decision, not a limit on simultaneous summons.
    const defended = world.players.some((other) => other.lastShadowId === challenge.id);
    if (defended && (remaining > 15 || arena.hero.hp < arena.hero.maxHp * 0.6)) {
        return false;
    }
    // Finish collecting the first weapon and don't abandon a fight or nearby loot.
    if (p.weapon === UNARMED && remaining > 30) {
        return false;
    }
    if (p.place === 'field') {
        const h = p.battle.hero;
        if (h.attack || h.dodgeMs || h.reaction || world.hunt.drops.some((d) => M.hypot(h.x - d.x, h.y - d.y) < 110)) {
            return false;
        }
    }
    return true;
}

function steer(s, hero, tick, offerings) {
    const value = { moveX: 0, moveY: 0, aimBoss: true };
    if (!shadowCanMove(s)) {
        return value;
    }
    const dx = hero.x - s.x,
        dy = hero.y - s.y;
    const d = M.hypot(dx, dy);
    const reach = s.radius + hero.radius + 20;
    if (d > reach) {
        value.moveX = dx / d;
        value.moveY = dy / d;
    }
    // Continue moving, but commit to a strike only on a deliberate beat.
    if (
        (s.state !== 'idle' && !s.chainMs) ||
        hero.reaction ||
        hero.invulnerableMs ||
        hero.air ||
        (tick + s.seat) % 6 !== 0
    ) {
        return value;
    }
    const rush = attackSpec({ pattern: 'rush', variantId: offerings?.special === 'spear' ? 4 : 0 }, SHADOW_ATTACKS);
    if (!s.rushCooldownMs && d < rush.range && shadowHeavyPattern(s, hero) === 'rush') {
        value.heavyPressed = true;
    } else if (d <= reach) {
        if (hero.attack?.heavy && !s.dodgeCooldownMs && d) {
            value.dodge = true;
            value.moveX = -dy / d;
            value.moveY = dx / d;
        } else if (
            s.chain === 2 ||
            (!s.chain && s.pattern !== 'smash' && (hero.attack || hero.charging || offerings?.heavy === 'hammer'))
        ) {
            value.heavyPressed = true;
        } else {
            value.attackPressed = true;
        }
    }
    return value;
}

export function shadowDecision(seat, view) {
    const { challenge, arena, content } = view;
    if (!challenge || !arena) {
        return null;
    }
    const world = content.world,
        p = world.players[seat];
    const challengeId = challenge.id;
    if (p.place === 'shadow') {
        const s = arena.shadows.find((other) => other.id === p.id);
        return s
            ? {
                  type: 'shadow',
                  intent: 'control',
                  challengeId,
                  value: steer(s, arena.hero, world.tick, arena.offerings),
              }
            : null;
    }
    if (offeringFor(view, p)) {
        return null;
    }
    return joinOpportunity(seat, p, world, arena, challenge) ? { type: 'shadow', intent: 'join', challengeId } : null;
}
