import { createValueCodec, hashBytes } from '../../vendor/gamekit/deterministic.js';
import { humanSeats } from './roster.js';
import { createSessionHost } from './inputs.js';

const codec = createValueCodec({ omitUndefined: true });
// This bridge knows the seat order, never damage, movement or attack rules.
// Only a committed tick may publish irreversible events to presentation.
export function createReplicaWorld({
    id,
    ids,
    matchId,
    local = false,
    humanCount,
    decide,
    policyController,
    onInputs,
    inputDelayTicks,
    latency = false,
    emitFrameBoundary = () => {},
    publish = () => {},
    onConfirm = () => {},
    onEvent = () => {},
}) {
    const humans = humanSeats({ id, ids, local, humanCount });
    let tick = 0,
        committed = 0,
        events = [],
        active = new Set(humans),
        painting = false;
    const pending = new Map();
    const sink = {
        publish(write) {
            if (painting) {
                publish(write);
            }
        },
        emit(event) {
            if (painting) {
                onEvent(event);
                return;
            }
            if (event.type === 'battle' || event.type === 'content') {
                events.push(structuredClone(event));
            }
        },
        emitFrameBoundary(event) {
            if (local) {
                emitFrameBoundary(event);
            }
        },
    };
    const match = createSessionHost({
        matchId,
        seats: ids.map((key) => ({ id: key, source: active.has(key) ? 'remote' : 'ai' })),
        latency,
        decide,
        policyController,
        onInputs,
        inputDelayTicks,
        output: (key) => (key === id ? sink : null),
    });
    const snapshot = (key) => match.snapshot(key).snapshot;
    const save = () => ({ tick, active: ids.filter((key) => active.has(key)), ...match.save() });
    function load(state) {
        match.load(state);
        tick = state.tick;
        active = new Set(state.active);
        events = [];
    }
    function step(inputs, next, activeIds = humans) {
        if (next !== tick + 1) {
            throw new Error('Unexpected input tick ' + next + ' after ' + tick);
        }
        events = [];
        active = new Set(activeIds);
        match.stepFrame(inputs, activeIds);
        tick = next;
        if (tick > committed) {
            pending.set(tick, { events, summary: match.summary(false) });
        }
    }
    function confirm(through) {
        while (committed < Math.min(tick, through)) {
            const entry = pending.get(++committed);
            pending.delete(committed);
            if (!entry) {
                continue;
            }
            for (const event of entry.events) {
                onEvent(event);
            }
            onConfirm(committed, entry.summary);
        }
    }
    return {
        step,
        control(message) {
            painting = true;
            try {
                match.control(id, message);
            } finally {
                painting = false;
            }
        },
        get ended() {
            return match.ended;
        },
        save,
        load,
        confirm,
        snapshot,
        summary: match.summary,
        validate(state) {
            return (
                !!state &&
                Number.isSafeInteger(state.tick) &&
                match.validate(state) &&
                (state.tick === state.match.tick || (state.match.winner && state.tick >= state.match.tick)) &&
                Array.isArray(state.active) &&
                new Set(state.active).size === state.active.length &&
                state.active.every((k) => humans.includes(k))
            );
        },
        hash() {
            return hashBytes(codec.encode(save()));
        },
        present(now) {
            painting = true;
            try {
                if (match.ended && local) {
                    match.present(id, now);
                } else {
                    match.presentPeer(id, now);
                }
            } finally {
                painting = false;
            }
        },
        close() {
            pending.clear();
            match.close();
        },
    };
}
