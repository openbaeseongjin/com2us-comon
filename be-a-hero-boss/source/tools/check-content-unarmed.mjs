import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { STEP_MS } from '../src/sim/frame.js';
import { UNARMED } from '../src/sim/gear.js';
import { ContentSpace } from '../src/sim/policy/content-space.js';
import { GATE_WAIT_MS } from '../src/sim/world-map.js';

// Action-space reachability test only. This deliberately selects one legal
// destination and does not score the policy or supply commands to training.
const ids = ['a', 'b', 'c', 'd'];
function action(view, state, targetKey) {
    const { rows } = ContentSpace.prepare(view, state);
    const row = rows.find((r) => r.targetKey === targetKey && r.durationTicks === 1);
    assert.ok(row, 'Missing legal V4 choice ' + targetKey);
    assert.equal(row.command.type, 'move');
    return row.command;
}

function checkAdmission(id) {
    const matchId = 'v4-unarmed';
    const seats = (source) => ids.map((name) => ({ id: name, source: id === name ? source : 'replay' }));
    let command;
    const ai = createSessionHost({
        matchId,
        seats: seats('ai'),
        decide(_tick, _seat, read, state) {
            command = action(read(), state, 'village:boss');
            return command;
        },
        onInputs(tick, inputs) {
            assert.deepEqual(inputs.get(id), [command], 'Unconsumed movement at tick ' + tick);
        },
    });
    const peers = ['local', 'remote'].map((source) => createSessionHost({ matchId, seats: seats(source) }));
    try {
        const local = peers[0];
        let mark;
        let stopped = 0;
        while (!ai.summary(false).challenge && ai.tick < 150) {
            mark = local.save();
            ai.step();
            stopped = command.x === 0 && command.y === 0 ? stopped + 1 : 0;
            const expected = ai.save().match;
            for (const peer of peers) {
                peer.step(undefined, new Map([[id, [command]]]));
                assert.deepEqual(peer.save().match, expected, 'Input divergence at tick ' + ai.tick);
            }
        }
        assert.equal(ai.summary(false).challenge?.playerId, id);
        assert.equal(ai.snapshot(id).snapshot.battle.hero.weapon, UNARMED);
        assert.equal(stopped * STEP_MS, GATE_WAIT_MS);

        // At exactly the same gate position, explicitly choosing idle must not
        // admit the player. Restore again to verify rollback through admission.
        const entry = local.save();
        local.load(mark);
        const view = local.snapshot(id).snapshot;
        assert.equal(view.walk.nearby, 'boss');
        assert.ok(local.send('local', id, action(view, view.state, 'none')));
        local.step();
        assert.equal(local.summary(false).challenge, null);
        local.load(mark);
        assert.ok(local.send('local', id, command));
        local.step();
        assert.deepEqual(local.save(), entry);
        return ai.tick;
    } finally {
        ai.close();
        peers.forEach((peer) => peer.close());
    }
}

console.log(
    'V4 unarmed admission ticks by seat (AI/local/remote, idle control and rollback):',
    ids.map(checkAdmission),
);
