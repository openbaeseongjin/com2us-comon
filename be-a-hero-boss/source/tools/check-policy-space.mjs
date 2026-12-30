import assert from 'node:assert/strict';
import { PolicySpace } from '../src/sim/policy/space.js';
import { PolicyTeacher } from '../src/sim/policy/teacher.js';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { createMatch } from '../src/sim/match.js';
import { soloSeats } from '../src/session/roster.js';

const seats = soloSeats('policy');
const ids = seats.map((s) => s.id);
const validator = createMatch({ matchId: 'policy-space-schema', ids });
const game = createSessionHost({
    matchId: 'policy-space',
    seats: seats.map((s) => ({ ...s, source: 'local' })),
});
const check = (v) => {
    const row = PolicySpace.observe(v, v.state);
    const actions = PolicySpace.choices(v, v.state);
    assert.equal(row.length, PolicySpace.featureCount);
    assert.ok(row.every(Number.isFinite));
    assert.ok(actions.length > 0);
    assert.equal(new Set(actions.map((a) => a.id)).size, actions.length);
    assert.ok(actions.every((a) => a.id >= 0 && a.id < PolicySpace.actionCount));
    for (const a of actions) {
        if (a.command) {
            assert.ok(a.command.type !== 'challenge', 'must enter castle through ordinary gate');
            assert.ok(validator.accepts(a.command), JSON.stringify(a.command));
        }
    }
    assert.deepEqual(PolicySpace.observe(v, v.state), row);
    assert.deepEqual(PolicySpace.choices(v, v.state), actions);
    return actions;
};
try {
    let matched = 0;
    let labels = 0;
    const places = new Set();
    for (let t = 0; t < 1000 && !game.ended; t++) {
        for (const [seat, id] of ids.entries()) {
            const v = game.snapshot(id).snapshot;
            const actions = check(v);
            const p = v.content.world.players.find((p) => p.id === id);
            places.add(p.place);
            const a = defaultDecisions(game.tick, seat, () => v, v.state);
            if (a) {
                labels++;
                const index = PolicySpace.teacherIndex(v, v.state, a, actions);
                matched += Number(actions.some((o) => o.id === index));
                assert.ok(game.send('local', id, a));
            }
        }
        game.step();
    }
    assert.ok(places.has('village') && places.has('field') && places.has('castle'));
    assert.ok(matched >= 0.95 * labels);
    // Own inputs/observations exclude seat identity; equivalent snapshots with
    // swapped identity and unchanged gameplay features produce identical rows.
    const v = game.snapshot(ids[0]).snapshot;
    const swapped = structuredClone(v);
    const otherId = 'different-player-name';
    swapped.id = otherId;
    swapped.content.world.players.find((p) => p.id === v.id).id = otherId;
    if (swapped.challenge?.playerId === v.id) {
        swapped.challenge.playerId = otherId;
    }
    assert.deepEqual(PolicySpace.observe(v, v.state), PolicySpace.observe(swapped, swapped.state));
    console.log('Policy space: legal input schemas, stateless observation, teacher coverage', {
        matched,
        labels,
        places: [...places],
    });
} finally {
    game.close();
    validator.close();
}

const shadowGame = createSessionHost({
    matchId: 'policy-space-shadow',
    seats: seats.map((s) => ({ ...s, source: 'local' })),
});
try {
    // Enter the encounter over the same ordinary gate input as a player.
    for (let t = 0; t < 250 && !shadowGame.summary().challenge; t++) {
        const v = shadowGame.snapshot(ids[0]).snapshot;
        const goal = PolicySpace.choices(v, v.state).find((o) => o.id === 5);
        assert.ok(goal);
        assert.ok(shadowGame.send('local', v.id, goal.command));
        shadowGame.step();
    }
    assert.equal(shadowGame.summary().challenge.playerId, ids[0]);
    let v = shadowGame.snapshot(ids[1]).snapshot;
    const join = PolicySpace.choices(v, v.state).find((o) => o.id === 14);
    assert.ok(join);
    shadowGame.send('local', v.id, join.command);
    shadowGame.step();
    v = shadowGame.snapshot(ids[1]).snapshot;
    assert.ok(v.arena.shadows.some((s) => s.id === v.id));
    const actions = PolicySpace.choices(v, v.state);
    assert.ok(actions.some((o) => o.id === 15));
    assert.ok(actions.every((o) => o.command?.type === 'shadow'));
    assert.ok(actions.some((o) => o.command?.value?.attackPressed));
    const observation = PolicySpace.observe(v);
    assert.ok(observation.every(Number.isFinite));
    console.log('Policy space: physical north gate and shadow control candidates passed');
} finally {
    shadowGame.close();
}

// V2 labels must preserve the high-level destination when primitive steering
// inputs coincide on the same street or along the same ray in the field.
const labelGame = createSessionHost({
    matchId: 'policy-label-intent',
    seats: seats.map((s) => ({ ...s, source: 'local' })),
});
try {
    for (const [seat, expected] of [
        [0, 1],
        [1, 2],
    ]) {
        const v = labelGame.snapshot(ids[seat]).snapshot;
        v.walk = { ...v.walk, x: 300, y: 268, nearby: null };
        const opts = PolicySpace.choices(v, v.state);
        const forest = opts.find((row) => row.id === 1).command;
        const ruins = opts.find((row) => row.id === 2).command;
        assert.equal(forest.x, ruins.x);
        assert.equal(forest.y, ruins.y);
        const cmd = defaultDecisions(v.content.world.tick, seat, () => v, v.state);
        assert.equal(PolicyTeacher.label(v, v.state, cmd, opts), expected);
    }
    const v = labelGame.snapshot(ids[0]).snapshot;
    v.walk = { ...v.walk, x: 300, y: 268, nearby: null };
    v.content.world.tick = 1000;
    const p = v.content.world.players[0];
    p.weapon = 0;
    p.gear.levels.sword = 0;
    const cmd = defaultDecisions(1000, 0, () => v, v.state);
    assert.equal(PolicyTeacher.label(v, v.state, cmd), 5, 'shared street is leading to boss');

    for (let t = 0; t < 200; t++) {
        const current = labelGame.snapshot(ids[0]).snapshot;
        if (current.content.world.players[0].place === 'field') {
            break;
        }
        const entry = PolicySpace.choices(current, current.state).find((o) => o.id === 1);
        assert.ok(labelGame.send('local', current.id, entry.command));
        labelGame.step();
    }
    const field = labelGame.snapshot(ids[0]).snapshot;
    const hunter = field.content.world.players[0];
    assert.equal(hunter.place, 'field');
    const h = hunter.battle.hero;
    h.x = 560;
    h.y = 1350;
    const wolf = field.content.world.hunt.monsters.find((m) => m.kind === 'wolf');
    field.content.world.hunt.monsters = [{ ...wolf, x: h.x, y: h.y - 170, hp: 200 }];
    field.content.world.hunt.drops = [{ id: 1, item: 'shard', x: h.x, y: h.y - 100 }];
    const opts = PolicySpace.choices(field, field.state);
    const hunt = opts.find((row) => row.id === 8).command;
    const pickup = opts.find((row) => row.id === 12).command;
    assert.deepEqual(hunt, pickup);
    const fieldCmd = defaultDecisions(field.content.world.tick, 0, () => field, field.state);
    assert.equal(PolicyTeacher.label(field, field.state, fieldCmd, opts), 12, 'same ray: choose actual shard pickup');
    console.log('Policy teacher V2: exact village goals and same-ray field pickup labels passed');

    // V2 minimap does not reveal material type or telegraph of distant/hidden
    // markers. The identical visible marker must produce identical observation
    // and commands despite hidden species/type and HP/attack-state changes.
    field.content.world.hunt.monsters[0].y = h.y - 300;
    field.content.world.hunt.drops[0].y = h.y - 280;
    const unseen = structuredClone(field);
    const hidden = unseen.content.world.hunt.monsters[0];
    Object.assign(hidden, { kind: 'ember', hp: 5, maxHp: 400, pattern: 'smash', timerMs: 99, state: 'windup' });
    unseen.content.world.hunt.drops[0].item = 'heart';
    assert.notDeepEqual(PolicySpace.observe(field), PolicySpace.observe(unseen), 'V1 experiment detects oracle type');
    assert.deepEqual(PolicySpace.observeV2(field), PolicySpace.observeV2(unseen));
    assert.deepEqual(PolicySpace.minimapV2(field), PolicySpace.minimapV2(unseen));
    const generic = PolicySpace.choicesV2(field, field.state);
    assert.deepEqual(generic, PolicySpace.choicesV2(unseen, unseen.state));
    assert.ok(generic.some((row) => row.id === 1));
    assert.ok(generic.some((row) => row.id === 2));
    assert.ok(generic.every((row) => row.id < 8 || row.id > 13));
    const distantTeacher = defaultDecisions(field.content.world.tick, 0, () => field, field.state);
    assert.equal(PolicyTeacher.label(field, field.state, distantTeacher, generic), 1);

    h.x = 470;
    h.y = 550;
    Object.assign(field.content.world.hunt.monsters[0], { x: 670, y: 550 });
    Object.assign(field.content.world.hunt.drops[0], { x: 670, y: 550 });
    assert.ok(
        PolicySpace.choicesV2(field, field.state).every((row) => row.id < 8 || row.id > 13),
        'a wall conceals material identity even within local view radius',
    );
    console.log('Policy space V2: hidden types do not change minimap input; wall occlusion passed');
} finally {
    labelGame.close();
}
