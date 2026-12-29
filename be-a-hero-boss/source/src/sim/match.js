import { createAuthoritativeSession } from '../../vendor/gamekit/game-server.js';
import { STEP_MS } from './frame.js';
import { createParticipant } from './participant.js';

const noop = () => {};
const silent = { emit: noop, publish: noop, emitFrameBoundary: noop };
const number = (v) => Number.isFinite(v) && Math.abs(v) <= 1.001;
const flags = ['attackPressed', 'heavyPressed', 'heavyHeld', 'parryPressed', 'dodge', 'jump', 'aimBoss'];
function valid(action) {
    if (!action || typeof action !== 'object') {
        return false;
    }
    switch (action.type) {
        case 'move':
            return number(action.x) && number(action.y);
        case 'challenge':
        case 'respawn':
            return true;
        case 'weapon':
            return Number.isInteger(action.weapon) && action.weapon >= 0 && action.weapon < 5;
        case 'variant':
            return Number.isInteger(action.n) && action.n >= 1 && action.n <= 3;
        case 'input': {
            const v = action.value;
            return (
                !!v &&
                typeof v === 'object' &&
                !Array.isArray(v) &&
                Object.keys(v).every((k) => {
                    if (k === 'heading') {
                        return Number.isFinite(v[k]);
                    }
                    if (k === 'moveX' || k === 'moveY') {
                        return number(v[k]);
                    }
                    return flags.includes(k) && typeof v[k] === 'boolean';
                })
            );
        }
        default:
            return false;
    }
}

// The only world clock. Participants have no timers or knowledge of who drives a seat.
export function createMatch({ matchId, ids, output = () => silent, clockMs = 0, latency = false }) {
    if (
        !matchId ||
        ids.length !== 4 ||
        new Set(ids).size !== 4 ||
        ids.some((id) => typeof id !== 'string' || !id.trim())
    ) {
        throw new Error('Four unique seats required');
    }
    const slots = new Map();
    let final, finalSummary;
    let tick = 0,
        winner = null,
        challenge = null,
        serial = 0,
        closed = false;
    const summary = () => ({
        matchId,
        tick,
        winner: winner && { ...winner },
        challenge: challenge && { ...challenge },
        seats: Array.from(slots.values(), ({ id, lifeId, actor }) => ({
            id,
            lifeId,
            state: actor.state === 'title' ? 'village' : actor.state,
        })),
    });
    function begin(slot) {
        if (challenge || slot.actor.state !== 'title' || winner) {
            return false;
        }
        challenge = { id: ++serial, playerId: slot.id };
        slot.actor.command({ type: 'walk', id: slot.walkId });
        slot.actor.command({ type: 'start' });
        return true;
    }
    function leaveBattle(slot) {
        slot.epoch++;
        if (challenge?.playerId === slot.id) {
            challenge = null;
        }
        if (slot.actor.state === 'dead') {
            slot.lifeId++;
        }
        slot.actor.command({ type: 'leave' });
    }
    function village(slot) {
        if (slot.actor.state === 'dead') {
            leaveBattle(slot);
        }
        slot.actor.command({ type: 'walk', scene: 'village', id: slot.walkId, graves: slot.graves });
    }
    function apply(slot, action) {
        const actor = slot.actor;
        switch (action.type) {
            case 'challenge':
                begin(slot);
                break;
            case 'respawn':
                if (actor.state === 'dead') {
                    village(slot);
                }
                break;
            case 'move':
                if (actor.state === 'title') {
                    actor.command({ type: 'walk', id: slot.walkId, move: { x: action.x, y: action.y } });
                }
                break;
            case 'variant':
            case 'weapon':
            case 'input':
                if (actor.state === 'playing') {
                    actor.command(action);
                }
                break;
        }
    }
    function resolve(slot) {
        if (slot.actor.state === 'won' && !winner) {
            winner = { playerId: slot.id, lifeId: slot.lifeId, tick };
        }
        if (challenge?.playerId === slot.id && (slot.actor.state === 'dead' || slot.actor.state === 'won')) {
            challenge = null;
        }
    }
    const world = {
        join(id) {
            const sink = output(id) ?? silent;
            const slot = { id, lifeId: 1, walkId: 0, graves: 0, events: [], pending: 0, epoch: 0 };
            slot.actor = createParticipant(
                {
                    publish: (write) => sink.publish(write),
                    emitFrameBoundary: (event) => sink.emitFrameBoundary(event),
                    emit(event) {
                        if (event.type === 'battle') {
                            slot.events.push(...structuredClone(event.events));
                        }
                        if (event.type !== 'walk' || slot.walkId !== 0) {
                            sink.emit(event);
                        }
                    },
                },
                { latency, clockMs },
            );
            slots.set(id, slot);
            village(slot);
        },
        tick(inputs) {
            tick++;
            for (const [id, slot] of slots) {
                slot.events = [];
                const inbox = inputs.get(id);
                if (inbox.expired) {
                    slot.actor.neutral();
                }
                for (const { lifeId, action, epoch } of inbox.queue) {
                    if (epoch === slot.epoch && lifeId === slot.lifeId) {
                        apply(slot, action);
                    }
                }
                slot.pending = 0;
            }
            for (const slot of slots.values()) {
                slot.actor.tick(STEP_MS, clockMs);
                resolve(slot);
            }
        },
        snapshot(id) {
            const slot = slots.get(id);
            return {
                ...summary(),
                id,
                lifeId: slot.lifeId,
                ...slot.actor.snapshot(),
                events: structuredClone(slot.events),
            };
        },
        dispose() {
            for (const slot of slots.values()) {
                slot.actor.dispose();
            }
            slots.clear();
        },
    };
    function seal() {
        if (winner && !final) {
            finalSummary = summary();
            final = new Map(ids.map((id) => [id, session.snapshot(id)]));
        }
    }
    const session = createAuthoritativeSession({
        world,
        createInput: () => ({ queue: [], expired: false }),
        mergeInput(inbox, packet) {
            inbox.queue.push(packet);
            inbox.expired = false;
        },
        consumeInput(inbox) {
            inbox.queue.length = 0;
            inbox.expired = false;
        },
        resetInput(inbox) {
            inbox.queue.length = 0;
            inbox.expired = true;
        },
    });
    for (const id of ids) {
        session.join(id, 0);
    }
    return {
        get tick() {
            return tick;
        },
        get ended() {
            return !!winner;
        },
        state(id) {
            return slots.get(id)?.actor.state;
        },
        life(id) {
            return slots.get(id)?.lifeId;
        },
        receive(id, packet) {
            const slot = slots.get(id);
            if (
                closed ||
                winner ||
                !slot ||
                slot.pending >= 64 ||
                packet?.matchId !== matchId ||
                packet.lifeId !== slot.lifeId ||
                !valid(packet.action)
            ) {
                return false;
            }
            if (!session.receive(id, packet.seq, { ...structuredClone(packet), epoch: slot.epoch }, tick * STEP_MS)) {
                return false;
            }
            slot.pending++;
            return true;
        },
        neutral(id) {
            const slot = slots.get(id);
            slot.epoch++;
            slot.actor.neutral();
        },
        step(sampleTimeMs = clockMs + STEP_MS) {
            if (closed || winner) {
                return;
            }
            clockMs = sampleTimeMs;
            session.step((tick + 1) * STEP_MS);
            seal();
        },
        summary: () => (final ? structuredClone(finalSummary) : summary()),
        snapshot: (id) => (closed ? null : final ? structuredClone(final.get(id) ?? null) : session.snapshot(id)),
        // Only the trusted host may drive scene transitions, presentation or test fixtures.
        // These operations never enter the participant packet decoder.
        host(id, message) {
            const slot = slots.get(id);
            const actor = slot.actor;
            switch (message.type) {
                case 'walk':
                    if (message.scene === 'village') {
                        slot.walkId = message.id;
                        slot.graves = message.graves;
                        village(slot);
                    } else {
                        actor.command(message);
                    }
                    break;
                case 'start':
                    if (!challenge) {
                        begin(slot);
                    }
                    break;
                case 'confirm':
                    if (actor.state === 'title') {
                        begin(slot);
                    } else {
                        actor.command(message);
                    }
                    break;
                case 'leave':
                    leaveBattle(slot);
                    break;
                case 'pause':
                    slot.epoch++;
                    actor.neutral();
                    actor.command(message);
                    break;
                case 'arrange':
                case 'clear':
                    actor.command(message);
                    resolve(slot);
                    seal();
                    break;
                default:
                    throw new Error('Unknown host control ' + message.type);
            }
        },
        present(id, now, reset = false) {
            const actor = slots.get(id).actor;
            if (winner && winner.playerId === id) {
                actor.tick(STEP_MS, now);
            }
            if (reset) {
                actor.syncClock(now);
            }
            actor.publish();
        },
        close() {
            if (!closed) {
                closed = true;
                session.dispose();
            }
        },
    };
}
