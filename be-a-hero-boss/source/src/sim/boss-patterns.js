import { deterministicMath as M, statelessRandom } from '../../vendor/gamekit/deterministic.js';
import { ARENA, WARDEN_RADIUS } from './arena.js';
import { diskHits, sectorHits, sweptHits, waveHits } from './attack-shapes.js';

// Geometry and timing shared by the authority and both duel/observer renderers.
// Approved shape laboratory v6: legacy cross remains in the repertoire as well.
export const EXTRA_ATTACKS = Object.freeze({
    jab: { windupMs: 720, activeMs: 100, recoveryMs: 440, radius: 210, halfAngle: 0.65, damage: 100, parryable: true },
    slam: { windupMs: 1050, activeMs: 150, recoveryMs: 800, radius: 282, damage: 150, parryable: false },
    volley: { windupMs: 880, activeMs: 100, recoveryMs: 350, radius: 18, speed: 460, damage: 50, parryable: true },
    wall: {
        windupMs: 1050,
        activeMs: 100,
        recoveryMs: 480,
        radius: 20,
        speed: 500,
        gap: 220,
        damage: 50,
        parryable: false,
    },
    donut: { windupMs: 1100, activeMs: 160, recoveryMs: 750, radius: 430, inner: 170, damage: 100, parryable: false },
    double: {
        windupMs: 950,
        activeMs: 1150,
        recoveryMs: 700,
        radius: 300,
        halfAngle: 1.12,
        damage: 100,
        parryable: false,
    },
    beam: { windupMs: 1120, activeMs: 1300, recoveryMs: 650, radius: 24, length: 420, damage: 100, parryable: false },
    marks: {
        windupMs: 1120,
        activeMs: 1400,
        recoveryMs: 720,
        radius: 118,
        separation: 205,
        damage: 100,
        parryable: false,
    },
});
export const BOSS_ATTACKS = Object.freeze({
    ...EXTRA_ATTACKS,
    cleave: Object.freeze({
        windupMs: 850,
        activeMs: 200,
        radius: 340,
        halfAngle: 1.22,
        damage: 100,
        recoveryMs: 550,
        parryable: true,
    }),
    rush: Object.freeze({
        windupMs: 1050,
        radius: WARDEN_RADIUS,
        range: 650,
        speed: 820,
        damage: 100,
        recoveryMs: 550,
        parryable: true,
    }),
    wave: Object.freeze({
        windupMs: 900,
        activeMs: 100,
        speed: 520,
        radius: 14,
        damage: 50,
        recoveryMs: 450,
        parryable: false,
    }),
    smash: Object.freeze({
        windupMs: 1150,
        activeMs: 200,
        radius: 145,
        damage: 150,
        recoveryMs: 850,
        parryable: false,
    }),
    cross: Object.freeze({
        windupMs: 1000,
        activeMs: 180,
        length: 440,
        radius: 29,
        damage: 100,
        recoveryMs: 1000,
        parryable: false,
    }),
});
export const NORMAL_PATTERNS = ['jab', 'cleave'];
export const SPECIAL_PATTERNS = [
    'rush',
    'slam',
    'volley',
    'wave',
    'wall',
    'donut',
    'smash',
    'double',
    'beam',
    'marks',
    'cross',
];
export const NORMAL_COOLDOWN_MS = 1350;
export const BURST_MS = 2100;
export const ROLL_LINK_MS = 850;
export const HAZARD_LIMIT = 12;
export const HAZARD_TYPES = ['orb', 'ring', 'wall'];
export const HAZARD_VIEW_FIELDS = [
    'x',
    'y',
    'vx',
    'vy',
    'radius',
    'direction',
    'axis',
    'gap',
    'width',
    'friendly',
    'prevX',
    'prevY',
    'prevRadius',
];
const maskAll = (1 << SPECIAL_PATTERNS.length) - 1;

export class BossPatterns {
    static choose(boss, hero, attacks) {
        if (boss.plan) {
            return boss.plan.pattern;
        }
        if (!boss.specialCooldownMs) {
            let mask = boss.specialMask || maskAll;
            const choices = SPECIAL_PATTERNS.filter((_, i) => mask & (1 << i));
            const draw = statelessRandom(hero.critSeed, 0x73100000 + boss.turn) / 2 ** 32;
            const key = choices[M.floor(draw * choices.length)];
            mask &= ~(1 << SPECIAL_PATTERNS.indexOf(key));
            boss.specialMask = mask;
            return key;
        }
        if (!boss.normalCooldownMs) {
            const d = M.hypot(hero.x - boss.x, hero.y - boss.y);
            const key = boss.lastNormal === 'jab' || d > attacks.jab.radius ? 'cleave' : 'jab';
            if (d <= M.min(attacks[key].radius + hero.radius - 16, boss.radius + hero.radius + 110)) {
                return key;
            }
        }
        return null;
    }

    static cooldown(boss, hero, pattern) {
        if (NORMAL_PATTERNS.includes(pattern)) {
            boss.normalCooldownMs = NORMAL_COOLDOWN_MS;
            boss.lastNormal = pattern;
        } else {
            boss.specialCooldownMs = 3150 + 950 * (statelessRandom(hero.critSeed, 0x73200000 + boss.turn) / 2 ** 32);
        }
    }

    static wallPlan(boss, hero) {
        const draw = statelessRandom(hero.critSeed, 0x73300000 + boss.turn);
        boss.patternAxis = draw & 1;
        boss.patternDirection = draw & 2 ? 1 : -1;
        const offset = (draw & 4 ? 1 : -1) * 125;
        boss.patternGap = M.max(
            -ARENA.radius + 150,
            M.min(ARENA.radius - 150, (boss.patternAxis ? hero.x - ARENA.x : hero.y - ARENA.y) + offset),
        );
    }

    static wallSegments(axis, position, gap, width) {
        const half = M.sqrt(M.max(0, ARENA.radius ** 2 - position ** 2));
        const lo = -half,
            hi = half,
            a = M.max(lo, gap - width / 2),
            b = M.min(hi, gap + width / 2);
        const point = (along) =>
            axis ? { x: ARENA.x + along, y: ARENA.y + position } : { x: ARENA.x + position, y: ARENA.y + along };
        const rows = [];
        if (a > lo) {
            rows.push([point(lo), point(M.min(a, hi))]);
        }
        if (hi > b) {
            rows.push([point(M.max(lo, b)), point(hi)]);
        }
        return rows;
    }

    static marks(boss, spec) {
        const dx = M.cos(boss.angle + M.PI / 2) * spec.separation;
        const dy = M.sin(boss.angle + M.PI / 2) * spec.separation;
        return [
            [0, 0],
            [-dx, -dy],
            [dx, dy],
        ].map(([x, y]) => {
            const px = boss.targetX + x - ARENA.x,
                py = boss.targetY + y - ARENA.y;
            const scale = M.min(1, (ARENA.radius - 12) / M.max(1, M.hypot(px, py)));
            return { x: ARENA.x + px * scale, y: ARENA.y + py * scale };
        });
    }

    static beamAngle(boss, spec, elapsed) {
        return boss.angle + boss.patternDirection * M.min(1, M.max(0, elapsed / spec.activeMs)) * M.PI * 1.45;
    }

    static group(boss) {
        const elapsed = boss.durationMs - boss.timerMs;
        if (boss.pattern === 'double') {
            return elapsed <= 150 ? 0 : elapsed >= 850 && elapsed <= 1100 ? 1 : -1;
        }
        if (boss.pattern === 'marks') {
            for (let i = 0; i < 3; i++) {
                if (elapsed >= i * 580 && elapsed <= i * 580 + 150) {
                    return i;
                }
            }
            return -1;
        }
        return 0;
    }

    static strikes(boss, hero, spec, previous) {
        const origin = { x: boss.originX, y: boss.originY };
        const group = this.group(boss);
        if (group < 0) {
            return false;
        }
        switch (boss.pattern) {
            case 'jab':
                return sectorHits(origin, hero, spec.radius, spec.halfAngle, boss.angle);
            case 'slam':
                return diskHits(origin.x, origin.y, spec.radius, hero);
            case 'donut':
                return (
                    diskHits(origin.x, origin.y, spec.radius, hero) &&
                    M.hypot(hero.x - origin.x, hero.y - origin.y) + hero.radius >= spec.inner
                );
            case 'double':
                return sectorHits(origin, hero, spec.radius, spec.halfAngle, boss.angle + group * M.PI);
            case 'beam': {
                const elapsed = boss.durationMs - boss.timerMs;
                const angle = this.beamAngle(boss, spec, elapsed);
                const old = this.beamAngle(boss, spec, previous.elapsed);
                const endpoint = (a) => ({
                    x: origin.x + M.cos(a) * spec.length,
                    y: origin.y + M.sin(a) * spec.length,
                });
                // Swept arc between tick endpoints, not a teleporting line.
                return (
                    sweptHits(origin, endpoint(angle), spec.radius, hero) ||
                    sweptHits(origin, endpoint(old), spec.radius, hero) ||
                    sectorHits(origin, hero, spec.length + spec.radius, M.abs(angle - old) / 2, (angle + old) / 2)
                );
            }
            case 'marks': {
                const p = this.marks(boss, spec)[group];
                return diskHits(p.x, p.y, spec.radius, hero);
            }
            default:
                return false;
        }
    }

    static spawn(battle, spec) {
        const b = battle.boss;
        if (b.pattern === 'volley') {
            for (const offset of [-0.25, 0, 0.25]) {
                const a = b.angle + offset,
                    dx = M.cos(a),
                    dy = M.sin(a);
                battle.hazards.push({
                    type: 'orb',
                    x: b.x + dx * (WARDEN_RADIUS + spec.radius + 3),
                    y: b.y + dy * (WARDEN_RADIUS + spec.radius + 3),
                    vx: dx * spec.speed,
                    vy: dy * spec.speed,
                    radius: spec.radius,
                    friendly: 0,
                    lifeMs: 4000,
                });
            }
        } else if (b.pattern === 'wave' && !b.variantId) {
            battle.hazards.push({
                type: 'ring',
                x: b.originX,
                y: b.originY,
                radius: 0,
                vx: spec.speed,
                width: spec.radius,
                lifeMs: 2600,
                hit: false,
            });
        } else if (b.pattern === 'wall') {
            battle.hazards.push({
                type: 'wall',
                x: -b.patternDirection * ARENA.radius,
                y: 0,
                radius: spec.radius,
                axis: b.patternAxis,
                direction: b.patternDirection,
                gap: b.patternGap,
                width: spec.gap,
                vx: spec.speed,
                lifeMs: 2600,
                hit: false,
            });
        }
        // Bound by timing and lifetime; this cap is also the exact frame capacity.
        if (battle.hazards.length > HAZARD_LIMIT) {
            throw new Error('guardian hazard capacity exceeded');
        }
    }

    static stepHazard(hazard, hero, boss, dtMs) {
        const old = { x: hazard.x, y: hazard.y },
            dt = dtMs / 1000;
        hazard.prevX = hazard.x;
        hazard.prevY = hazard.y;
        hazard.prevRadius = hazard.radius;
        hazard.lifeMs -= dtMs;
        if (hazard.type === 'orb') {
            hazard.x += hazard.vx * dt;
            hazard.y += hazard.vy * dt;
            if (M.hypot(hazard.x - ARENA.x, hazard.y - ARENA.y) > ARENA.radius + hazard.radius) {
                hazard.lifeMs = 0;
                return null;
            }
            const target = hazard.friendly ? boss : hero;
            if (sweptHits(old, hazard, hazard.radius, target) && target.z < 1.5) {
                return hazard.friendly ? 'boss' : 'hero';
            }
        } else if (hazard.type === 'ring') {
            const prior = hazard.radius;
            hazard.radius += hazard.vx * dt;
            if (!hazard.hit && waveHits(hazard, prior, hazard.radius, hazard.width, hero)) {
                return 'hero';
            }
        } else {
            const prior = hazard.x;
            hazard.x += hazard.direction * hazard.vx * dt;
            if (M.abs(hazard.x) > ARENA.radius + hazard.radius) {
                hazard.lifeMs = 0;
            }
            const axis = hazard.axis ? hero.y - ARENA.y : hero.x - ARENA.x;
            const along = hazard.axis ? hero.x - ARENA.x : hero.y - ARENA.y;
            if (
                !hazard.hit &&
                axis >= M.min(prior, hazard.x) - hero.radius - hazard.radius &&
                axis <= M.max(prior, hazard.x) + hero.radius + hazard.radius &&
                M.abs(along - hazard.gap) > hazard.width / 2 - hero.radius
            ) {
                return 'hero';
            }
        }
        return null;
    }

    static reflect(hazard, hero, guard = false) {
        if (guard) {
            hazard.vx *= -1.8;
            hazard.vy *= -1.8;
        } else {
            hazard.vx = M.cos(hero.attack.angle) * 900;
            hazard.vy = M.sin(hero.attack.angle) * 900;
        }
        hazard.friendly = 1;
        hazard.lifeMs = 2400;
    }

    static canStrikeOrb(hazard, hero) {
        const a = hero.attack;
        return (
            !hazard.friendly &&
            a &&
            a.timeMs >= a.weapon.startMs &&
            a.timeMs <= a.weapon.endMs &&
            hero.z < 1.5 &&
            sectorHits(hero, hazard, a.weapon.radius, a.weapon.halfAngle, a.angle)
        );
    }
}
