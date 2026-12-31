import { createValueCodec, hashBytes } from '../../vendor/gamekit/deterministic.js';
import { humanSeats } from './roster.js';
import { createSessionHost } from './inputs.js';
import { TICK_RATE } from '../sim/frame.js';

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
    onInputs,
    humanDemo = false,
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
    const recording = humanDemo && local;
    const identity = recording && {
        matchId,
        seed: hashBytes(new TextEncoder().encode(matchId)),
        localId: id,
        seat: ids.indexOf(id),
        ids: [...ids],
        tickRate: TICK_RATE,
        source: 'manual-local-ui',
    };
    let appliedFrame = null;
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
        onInputs: recording
            ? (next, applied) => {
                  appliedFrame = { tick: next, accepted: Object.fromEntries(applied) };
                  onInputs?.(next, applied);
              }
            : onInputs,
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
        const observation = recording && !match.ended ? snapshot(id) : null;
        appliedFrame = null;
        match.stepFrame(inputs, activeIds);
        tick = next;
        if (tick > committed) {
            const summary = match.summary(false);
            const row = observation &&
                appliedFrame && {
                    type: 'tick',
                    matchId,
                    identity,
                    preTick: observation.tick,
                    tick: appliedFrame.tick,
                    observation,
                    accepted: appliedFrame.accepted,
                    humanActions: appliedFrame.accepted[id],
                    rawEvents: events,
                    winner: summary.winner,
                };
            pending.set(tick, { events, summary, row });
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
            if (entry.row) {
                onEvent({ type: 'research-human-demo', row: entry.row });
            }
        }
    }
    return {
        step,
        setResearchPrefix(proof) {
            if (!recording || tick !== 0 || committed !== 0 || pending.size || identity.replayPrefix) {
                throw new Error('Research prefix requires a fresh local recorder');
            }
            if (
                proof.matchId !== identity.matchId ||
                proof.localId !== id ||
                proof.seed !== identity.seed ||
                JSON.stringify(proof.ids) !== JSON.stringify(ids)
            ) {
                throw new Error('Research prefix identity mismatch');
            }
            identity.replayPrefix = {
                sourceRawSha256: proof.sourceRawSha256,
                cutTick: proof.cutTick,
                nextPreStateHash: proof.nextPreStateHash,
                nextPreStateSha256: proof.nextPreStateSha256,
            };
        },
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
