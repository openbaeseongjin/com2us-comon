import assert from 'node:assert/strict';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { WorldPolicySpace, INTENT } from '../src/sim/policy/world-space.js';
import { PolicyTeacher } from '../src/sim/policy/teacher.js';
import { PolicySpace } from '../src/sim/policy/space.js';
import { deterministicMath as M } from '../vendor/gamekit/deterministic.js';

const FLAGS = ['attackPressed', 'heavyPressed', 'heavyHeld', 'parryPressed', 'jump', 'dodge'];
const ids = ['a', 'b', 'c', 'd'];
const seats = ids.map((id) => ({ id, source: 'ai' }));
const targetKeys = ['forest', 'ruins', 'smith', 'altar', 'boss'];
const dist = (a, b) => ((a || 0) - (b || 0)) ** 2;
function score(row, teacher, view, state) {
    const command = row.command;
    if (!teacher) {
        return command === null || row.factors[0] === INTENT.idle ? 0 : Infinity;
    }
    if (!command || teacher.type !== command.type || teacher.intent !== command.intent) {
        return Infinity;
    }
    if (teacher.type === 'move') {
        const base = PolicyTeacher.label(view, state, teacher, PolicySpace.choicesV2(view, state));
        const intended = targetKeys[base - 1];
        const preference = intended && row.targetKey !== 'village:' + intended?.toString() ? 0.001 : 0;
        return dist(teacher.x, command.x) + dist(teacher.y, command.y) + preference;
    }
    if (teacher.type === 'input' || (teacher.type === 'shadow' && teacher.intent === 'control')) {
        const a = teacher.value,
            b = command.value;
        let cost =
            FLAGS.reduce((sum, f) => sum + (!!a[f] !== !!b[f] ? 4 : 0), 0) +
            dist(a.moveX, b.moveX) +
            dist(a.moveY, b.moveY);
        if (Number.isFinite(a.heading)) {
            cost += Number.isFinite(b.heading) ? 0.2 * (1 - M.cos(a.heading - b.heading)) : 0.3;
        }
        if (a.aimBoss) {
            const goal = teacher.type === 'shadow' ? 'hero:' : 'boss:';
            if (!row.targetKey.startsWith(goal)) {
                cost += 0.2;
            }
        }
        return cost;
    }
    return ['item', 'level', 'option', 'challengeId', 'n'].every((k) => teacher[k] === command[k]) ? 0 : Infinity;
}
const events = [],
    stats = {
        decisions: 0,
        projected: 0,
        missing: 0,
        exact: 0,
        forges: 0,
        offers: 0,
        pickups: 0,
        entries: 0,
        shadows: 0,
    };
const game = createSessionHost({
    matchId: 'v3-expression-ceiling',
    seats,
    decide(tick, seat, read, state) {
        const view = read(),
            teacher = defaultDecisions(tick, seat, () => view, state);
        const rows = WorldPolicySpace.choices(view, state);
        let best = null,
            cost = Infinity;
        for (const row of rows) {
            if (row.durationTicks !== 1) {
                continue;
            }
            const c = score(row, teacher, view, state);
            if (c < cost) {
                cost = c;
                best = row;
            }
        }
        stats.decisions++;
        if (!best) {
            stats.missing++;
            return null;
        }
        stats.projected++;
        if (cost === 0) {
            stats.exact++;
        }
        if (best.command?.type === 'shadow' && best.command.intent === 'join') {
            stats.shadows++;
        }
        return best.command;
    },
    output: (id) =>
        id === ids[0]
            ? {
                  emit: (e) => {
                      if (e.type === 'content') {
                          events.push(...e.events);
                      }
                  },
                  publish() {},
                  emitFrameBoundary() {},
              }
            : null,
});
try {
    while (!game.ended && game.tick < 7200) {
        events.length = 0;
        game.step();
        for (const e of events) {
            if (e.type === 'world-gear' && e.intent === 'forge') {
                stats.forges++;
            }
            if (e.type === 'world-offer') {
                stats.offers++;
            }
            if (e.type === 'hunt-pickup') {
                stats.pickups++;
            }
            if (e.type === 'world-enter') {
                stats.entries++;
            }
        }
    }
    const result = { winner: game.summary(false).winner, ticks: game.tick, ...stats };
    console.log(JSON.stringify(result));
    assert.ok(result.winner, 'Projected commands did not complete a match');
    assert.ok(stats.forges && stats.pickups && stats.entries, 'Expected actual hunt/forge route');
    assert.equal(stats.missing, 0, 'Plan vocabulary lacked teacher action');
} finally {
    game.close();
}
