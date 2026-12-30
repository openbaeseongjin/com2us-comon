import { deterministicMath as M, statelessRandom } from '../../vendor/gamekit/deterministic.js';
import { scores } from './boss-policy-weights.js';

// Each arm is a single committed approach and strike. Lateral signs are
// mirrored in the local frame so the same move also works at the other wall.
export const strikes = ['cleave', 'rush', 'smash', 'wave', 'cross'];
export const steps = [
    [1, 0],
    [0.32, 0.95],
    [-0.7, 0.7],
];
export function actionPlan(index, direction) {
    const [forward, side] = steps[index % steps.length];
    // The checkpoint codec stores both signed zeros as 0. Mirror lateral
    // steps only, so a straight approach also replays bit-for-bit.
    return { pattern: strikes[Math.floor(index / steps.length)], forward, side: side ? side * direction : 0 };
}

export function observe(boss, hero) {
    const dx = hero.x - boss.x;
    const dy = hero.y - boss.y;
    const gap = M.hypot(dx, dy);
    const across = (dx * boss.trackY - dy * boss.trackX) / M.max(1, gap);
    // The learned distance bins measure the approach to the body, not
    // the distance from a hero to the centre of a much larger opponent.
    const clearance = gap - boss.radius;
    return { row: (clearance < 82 ? 0 : clearance < 197 ? 2 : 4) + Number(M.abs(across) > 2), across, gap };
}

export function choosePlan(boss, hero) {
    const { row, across, gap } = observe(boss, hero);
    const weights = scores[row];
    const side = M.abs(across) > 2 ? M.sign(across) : boss.turn % 2 ? 1 : -1;
    // Before the opening strike there is little motion history. Broaden
    // that first draw so one high-scoring opener does not dominate.
    const temperature = boss.turn === 0 ? 14 : 8;
    const options = [];
    let total = 0;
    // A short history avoids cycling the same counter. Vary near-ties from
    // checkpointed match state, never from wall time or another random stream.
    for (let i = 0; i < weights.length; i++) {
        const candidate = actionPlan(i, side);
        if (
            candidate.pattern === boss.lastStrike ||
            (gap > boss.radius + 120 && candidate.pattern === 'cleave') ||
            (gap > boss.radius + 197 && candidate.forward < 0)
        ) {
            continue;
        }
        const novelty = candidate.pattern === boss.penultimateStrike ? 0.2 : 1;
        total += novelty * M.exp(weights[i] / temperature);
        options.push({ candidate, total });
    }
    const draw = (statelessRandom(hero.critSeed, 0x10000000 + boss.turn) / 2 ** 32) * total;
    return options.find((entry) => draw < entry.total).candidate;
}

// Observe positions before either combatant consumes this tick's input.
export function readOpponent(boss, hero, idleMs) {
    boss.trackX = boss.trackX * 0.65 + (hero.x - boss.seenX) * 0.35;
    boss.trackY = boss.trackY * 0.65 + (hero.y - boss.seenY) * 0.35;
    boss.seenX = hero.x;
    boss.seenY = hero.y;
    if (boss.state === 'idle' && !boss.plan && boss.timerMs <= idleMs) {
        boss.plan = choosePlan(boss, hero);
    }
}

export function approach(boss, hero, motor, arena) {
    const { forward, side } = boss.plan ?? { forward: 1, side: 0 };
    const dx = hero.x - boss.x,
        dy = hero.y - boss.y;
    const distance = M.max(1, M.hypot(dx, dy));
    const speed = [94, 108, 123][boss.phase - 1] * (boss.shieldMs ? 0.5 : 1);
    const close = forward > 0 ? M.min(forward, M.max(0, (distance - boss.radius - 25) / 40)) : forward;
    const x = boss.x - arena.x,
        y = boss.y - arena.y;
    const edge = M.max(0, 1 - (arena.radius - boss.radius - M.hypot(x, y)) / 62);
    const ax = (close * dx) / distance - (side * dy) / distance - (edge * x) / 165;
    const ay = (close * dy) / distance + (side * dx) / distance - (edge * y) / 165;
    const scale = speed / M.max(1, M.hypot(ax, ay));
    const ease = M.min(1, (boss.durationMs - boss.timerMs) / 180, boss.timerMs / 130);
    motor.x = ax * scale * ease;
    motor.y = ay * scale * ease;
}

// Cross and wave are finishers. Early in a fight, leave every other
// exchange open for a punish. Later phases can spend up to two links.
export function followBudget(boss) {
    if (boss.pattern === 'cross' || boss.pattern === 'wave') {
        return 0;
    }
    return boss.phase === 1 ? Number(boss.turn % 2 === 0) : boss.phase - 1;
}

// Choose again only at the end of the active frames. A dodge can change
// the follow-up, never the line or marker that the player was already shown.
export function nextStrike(boss, hero, attacks) {
    if (!boss.combo || !hero.hp || hero.reaction || boss.attackHit) {
        return null;
    }
    const { gap, across } = observe(boss, hero);
    const close = gap <= attacks.cleave.radius;
    if (boss.pattern === 'rush') {
        // A clean pass leaves the challenger behind the blade. Don't snap
        // back into another charge across the arena.
        if (gap > attacks.cross.length) {
            return null;
        }
        return close ? 'cleave' : 'wave';
    }
    if (boss.pattern === 'smash') {
        return close ? 'cleave' : 'rush';
    }
    if (boss.pattern === 'cleave') {
        if (M.abs(across) > 2) {
            return 'wave';
        }
        if (!close) {
            return boss.penultimateStrike === 'rush' ? 'smash' : 'rush';
        }
        return boss.penultimateStrike === 'smash' ? 'cross' : 'smash';
    }
    return null;
}
