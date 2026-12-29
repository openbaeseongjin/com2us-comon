import { createPeerSync } from '../net/rollback.js';
import { createReplicaWorld } from './replica.js';

// Worker boundary: collect local controls, forward opaque packets, and publish
// predicted poses. Only the confirmed timeline may produce persistent results.
export function createPeerDriver(io, peer) {
    const { id, ids } = peer;
    const actions = [];
    const held = (action) =>
        action?.type === 'input' &&
        Object.keys(action.value).every((key) => ['heading', 'moveX', 'moveY', 'aimBoss', 'heavyHeld'].includes(key));
    let previousHold = '',
        age = 0;
    // Refresh held controls before the common simulation's input timeout.
    function hold(action) {
        const signature = JSON.stringify(action);
        if (previousHold !== signature || age >= 5) {
            previousHold = signature;
            age = 0;
            enqueue(action);
        }
    }
    let walkId = null,
        move = null,
        lastStatus = '',
        invalid = false,
        confirmed = null;
    let finished = false,
        joining = false,
        previous = null;
    const emit = (type, value) => io.emit({ type, value });
    const world = createReplicaWorld({
        ...peer,
        publish: (write) => io.publish(write),
        onConfirm(_tick, summary) {
            confirmed = summary;
            if (summary.challenge?.playerId === id && previous !== summary.challenge.id) {
                previous = summary.challenge.id;
                joining = false;
                emit('peer-enter', summary.challenge.id);
            } else if (joining && summary.challenge && summary.challenge.playerId !== id) {
                joining = false;
                emit('peer-busy', true);
            }
            if (summary.winner && !finished) {
                finished = true;
                emit('peer-result', summary.winner);
            }
        },
        onEvent: (event) => io.emit(event),
    });
    const sync = createPeerSync({
        ...peer,
        world,
        send: (to, bytes) => io.emit({ type: 'peer-data', to, bytes }),
        onStatus: (text) => {
            lastStatus = text;
        },
        onInvalid: (reason) => {
            invalid = true;
            emit('peer-failed', reason);
        },
    });
    function enqueue(action) {
        if (actions.length >= 48) {
            return;
        }
        actions.push(action);
    }
    function command(m) {
        if (invalid) {
            return;
        }
        switch (m.type) {
            case 'action':
                enqueue(m.action);
                break;
            case 'peer-data':
                sync.receive(m.from, m.bytes);
                break;
            case 'peer-lost':
                sync.disconnect(m.from);
                break;
            case 'walk':
                if (m.scene === 'village') {
                    previousHold = '';
                    walkId = m.id;
                    move = null;
                    if (world.snapshot(id).state === 'dead') {
                        enqueue({ type: 'respawn' });
                    }
                } else if (m.id === walkId) {
                    if (m.move) {
                        move = { type: 'move', x: m.move.x, y: m.move.y };
                    } else {
                        walkId = null;
                        move = null;
                    }
                }
                break;
            case 'start':
                previousHold = '';
                joining = true;
                enqueue({ type: 'challenge' });
                break;
            case 'input':
                // Keep button edges in order; the newest aiming sample replaces a held sample.
                if (held(actions.at(-1)) && actions.at(-1).value.heavyHeld === m.value.heavyHeld) {
                    actions.pop();
                }
                enqueue({ type: 'input', value: m.value });
                break;
            case 'weapon':
            case 'variant':
                enqueue(m);
                break;
            case 'pause':
                enqueue({ type: 'input', value: {} });
                break;
        }
    }
    function run(now) {
        if (invalid) {
            return;
        }
        age++;
        if (move) {
            hold(move);
        }
        const last = actions.at(-1);
        if (last?.type === 'input') {
            if (held(last)) {
                hold(actions.pop());
            } else {
                previousHold = '';
            }
        }
        const status = sync.advance(now, actions.splice(0));
        if (invalid) {
            return;
        }
        if (status.paused) {
            previousHold = '';
        }
        world.present(now);
        const players = [];
        for (const [index, key] of ids.entries()) {
            const walk = world.snapshot(key).walk;
            if (!walk) {
                continue;
            }
            if (key === id) {
                if (walkId !== null) {
                    io.emit({ type: 'walk', id: walkId, value: walk });
                }
            } else {
                players.push({ ...walk, id: key, seat: index + 1 });
            }
        }
        const summary = world.summary();
        emit('match', {
            ...summary,
            winner: confirmed?.winner ?? null,
            localId: id,
            seat: ids.indexOf(id) + 1,
            players,
            net: { ...status, message: lastStatus },
        });
    }
    return {
        command,
        run,
        close() {
            sync.close();
            world.close();
        },
    };
}
