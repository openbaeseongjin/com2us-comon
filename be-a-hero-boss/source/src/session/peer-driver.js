import { createPeerSync } from '../net/rollback.js';
import { createReplicaWorld } from './replica.js';
import { createValueCodec, hashBytes } from '../../vendor/gamekit/deterministic.js';
import { STEP_MS } from '../sim/frame.js';
import { ResearchFork } from '../research/research-fork.js';

// Worker boundary: collect local controls, forward opaque packets, and publish
// predicted poses. Only the confirmed timeline may produce persistent results.
export function createSessionDriver(io, peer) {
    const { id, ids, local = false, reportMatch = true, manual = false } = peer;
    const actions = [];
    const held = (action) =>
        (action?.type === 'input' || (action?.type === 'shadow' && action.intent === 'control')) &&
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
        lastPlayableSummary = null,
        joining = false,
        previous = null;
    const emit = (type, value) => io.emit({ type, value });
    const world = createReplicaWorld({
        ...peer,
        publish: (write) => io.publish(write),
        emitFrameBoundary: (event) => io.emitFrameBoundary(event),
        onConfirm(_tick, summary) {
            confirmed = summary;
            if (local) {
                return;
            }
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
        roomCommand: peer.roomMeta ? (value) => io.emit({ type: 'peer-room-control', value }) : undefined,
        onStatus: (text) => {
            lastStatus = text;
        },
        onInvalid: (reason) => {
            if (local) {
                throw new Error(reason);
            }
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
        // Only out-of-band controls (offline menus and deterministic test fixtures)
        // bypass the command stream. Never forward those over the mesh.
        if (
            local &&
            (['pause', 'confirm', 'clear'].includes(m.type) ||
                (manual && ['arrange', 'start', 'leave'].includes(m.type)) ||
                (world.ended && m.type === 'leave'))
        ) {
            if (m.type !== 'arrange') {
                actions.length = 0;
                previousHold = '';
            }
            world.control(m);
            return;
        }
        switch (m.type) {
            case 'action':
                if (
                    m.action.type === 'shadow' &&
                    m.action.intent === 'control' &&
                    actions.at(-1)?.type === 'shadow' &&
                    held(actions.at(-1))
                ) {
                    actions.pop();
                }
                enqueue(m.action);
                break;
            case 'leave':
                break;
            case 'peer-data':
                sync.receive(m.from, m.bytes);
                break;
            case 'peer-room-event':
                sync.roomEvent(m.value);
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
                        move = {
                            type: 'move',
                            x: m.move.x,
                            y: m.move.y,
                            blockTravel: !!m.move.blockTravel,
                            lockBoss: !!m.move.lockBoss,
                        };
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
                if (
                    !actions.at(-1)?.trace &&
                    held(actions.at(-1)) &&
                    actions.at(-1).value.heavyHeld === m.value.heavyHeld
                ) {
                    actions.pop();
                }
                enqueue(
                    m.trace ? { type: 'input', value: m.value, trace: m.trace } : { type: 'input', value: m.value },
                );
                break;
            case 'variant':
                enqueue(m);
                break;
            case 'pause':
                enqueue({ type: 'input', value: {} });
                break;
        }
    }
    function run(now, presentationMs = now) {
        if (invalid) {
            return;
        }
        age++;
        if (move) {
            hold(move);
        }
        const last = actions.at(-1);
        if (last?.type === 'input' || (last?.type === 'shadow' && last.intent === 'control')) {
            if (!last.trace && held(last)) {
                hold(actions.pop());
            } else {
                previousHold = '';
            }
        }
        const status = sync.advance(now, actions.splice(0));
        publishStatus(status, presentationMs);
    }
    function publishStatus(status, presentationMs) {
        if (invalid) {
            return;
        }
        if (status.paused) {
            previousHold = '';
        } else {
            world.present(presentationMs);
        }
        if (!reportMatch) {
            return;
        }
        // Recovery may load a candidate checkpoint before the original devices
        // agree. Publish only the last playable projection until the gate reopens.
        if (!status.paused || !lastPlayableSummary) {
            lastPlayableSummary = world.summary();
        }
        const summary = lastPlayableSummary;
        const players = [];
        for (const peer of summary.players) {
            if (peer.id === id) {
                if (walkId !== null && !status.paused) {
                    io.emit({ type: 'walk', id: walkId, value: peer });
                }
            } else {
                players.push(peer);
            }
        }
        emit('match', {
            ...summary,
            winner: confirmed?.winner ?? null,
            localId: id,
            seat: ids.indexOf(id) + 1,
            players,
            net: local ? null : { ...status, message: lastStatus },
        });
    }
    function replayResearchPrefix(proof, now, presentationMs = now) {
        ResearchFork.validate(proof);
        if (!local || !peer.humanDemo || manual || peer.latency || actions.length || move || sync.status().tick !== 0) {
            throw new Error('Research replay requires a fresh local recorded round');
        }
        world.setResearchPrefix(proof);
        let status;
        for (const [i, frame] of proof.prefixInputs.entries()) {
            // Replay exact accepted assistant input and allow the same default
            // rivals to make their own decisions. Never enqueue a future action.
            status = sync.advance(now + (i + 1) * STEP_MS, frame);
            if (status.tick !== i + 1 || world.ended || invalid) {
                throw new Error('Research replay diverged at tick ' + (i + 1));
            }
        }
        const pre = JSON.parse(JSON.stringify(world.snapshot(id)));
        const actual = hashBytes(createValueCodec({ omitUndefined: true }).encode(pre));
        if (actual !== proof.nextPreStateHash) {
            throw new Error('Research fork boundary hash mismatch');
        }
        previousHold = '';
        age = 0;
        publishStatus(status, presentationMs);
        io.emit({ type: 'research-human-demo-fork', restored: true, tick: proof.cutTick, hash: actual });
        return now + proof.cutTick * STEP_MS;
    }
    return {
        command,
        run,
        replayResearchPrefix,
        get ended() {
            return world.ended;
        },
        paint: world.present,
        close() {
            sync.close();
            world.close();
        },
    };
}
