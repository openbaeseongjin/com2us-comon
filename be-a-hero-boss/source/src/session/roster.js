import { createReadyRoom } from '../../vendor/gamekit/game-server.js';

const SIZE = 4;
// Fresh worlds generate terrain before the first simulation tick.
export const WORLD_STARTUP_MS = 60000;
const validId = (id) => typeof id === 'string' && id.trim().length > 0;

// The matching service puts real participants first. Only they can supply
// network inputs or vote. Local test runs may control any one of the seats.
export function humanSeats({ id, ids, local = false, humanCount = SIZE }) {
    if (
        !Array.isArray(ids) ||
        ids.length !== SIZE ||
        !ids.every(validId) ||
        new Set(ids).size !== SIZE ||
        !ids.includes(id) ||
        !Number.isInteger(humanCount) ||
        humanCount < 1 ||
        humanCount > SIZE
    ) {
        throw new Error('Invalid four-seat roster');
    }
    const humans = local ? [id] : ids.slice(0, humanCount);
    if (!humans.includes(id)) {
        throw new Error('A bot cannot join as a peer');
    }
    return humans;
}

export function soloSeats(playerId) {
    if (!validId(playerId)) {
        throw new TypeError('A player ID is required');
    }
    return Array.from({ length: SIZE }, (_, i) =>
        i ? { id: playerId + '/ai/' + i, source: 'ai' } : { id: playerId, source: 'local' },
    );
}

// The adapter supplies elapsed time and authenticated IDs. Only the ordered seats
// cross into the match host. No wall clock, transport or gameplay lives here.
export function createLobby({ loadTimeoutMs, reconnectMs }) {
    if (![loadTimeoutMs, reconnectMs].every((v) => Number.isSafeInteger(v) && v > 0)) {
        throw new RangeError('Expected positive loading and reconnect limits in milliseconds');
    }
    let now = 0,
        serial = 0;
    const queue = new Map(),
        matches = new Map(),
        occupied = new Map();
    let rooms = [];
    // Preserve a full group's countdown when someone from another group leaves.
    // Everyone else retains their original FIFO position, including replacements.
    function pack() {
        const locked = rooms.filter(({ ids, clock }) => clock && ids.every((id) => queue.has(id)));
        const reserved = new Set(locked.flatMap((room) => room.ids));
        const free = [...queue.keys()].filter((id) => !reserved.has(id));
        rooms = locked;
        for (let i = 0; i < free.length; i += SIZE) {
            const ids = free.slice(i, i + SIZE);
            let clock = null;
            if (ids.length === SIZE && ids.every((id) => queue.get(id).ready)) {
                clock = createReadyRoom({ members: ids, countdownMs: 5000, now: () => now });
                for (const id of ids) {
                    clock.toggle(id);
                }
            }
            rooms.push({ ids, clock });
        }
    }
    function finish(matchId) {
        const seats = matches.get(matchId);
        if (!seats) {
            return false;
        }
        for (const seat of seats) {
            if (occupied.get(seat.id) === seat) {
                occupied.delete(seat.id);
            }
        }
        return matches.delete(matchId);
    }
    function replace(seat) {
        occupied.delete(seat.id);
        seat.source = 'ai';
        seat.until = null;
        if (matches.get(seat.matchId).every((s) => s.source === 'ai')) {
            finish(seat.matchId);
        }
    }
    function leave(id) {
        if (queue.delete(id)) {
            pack();
            return true;
        }
        const seat = occupied.get(id);
        if (!seat) {
            return false;
        }
        replace(seat);
        return true;
    }
    function advance(elapsedMs) {
        if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0 || !Number.isSafeInteger(now + elapsedMs)) {
            throw new RangeError('Expected non-negative elapsed milliseconds');
        }
        const end = now + elapsedMs,
            started = [];
        // Process loading deadlines in order: a large clock jump must match many small steps.
        for (const [id, ticket] of queue) {
            if (!ticket.ready && ticket.deadline <= end) {
                now = ticket.deadline;
                leave(id);
            }
        }
        now = end;
        for (const seat of occupied.values()) {
            if (seat.until !== null && seat.until <= now) {
                replace(seat);
            }
        }
        for (const { ids, clock } of rooms) {
            if (!clock?.start()) {
                continue;
            }
            const matchId = 'match-' + ++serial;
            const seats = ids.map((id) => ({ id, source: 'remote', matchId, until: null }));
            matches.set(matchId, seats);
            for (const seat of seats) {
                queue.delete(seat.id);
                occupied.set(seat.id, seat);
            }
            started.push({ matchId, seats: seats.map(({ id, source }) => ({ id, source })) });
        }
        if (started.length) {
            pack();
        }
        return started;
    }
    return {
        join(id) {
            if (!validId(id) || queue.has(id) || occupied.has(id)) {
                return false;
            }
            queue.set(id, { ready: false, deadline: now + loadTimeoutMs });
            pack();
            return true;
        },
        ready(id) {
            const ticket = queue.get(id);
            if (!ticket || ticket.ready) {
                return false;
            }
            ticket.ready = true;
            pack();
            return true;
        },
        leave,
        disconnect(id) {
            if (queue.has(id)) {
                return leave(id);
            }
            const seat = occupied.get(id);
            if (!seat || seat.until !== null) {
                return false;
            }
            seat.until = now + reconnectMs;
            return true;
        },
        reconnect(id) {
            const seat = occupied.get(id);
            if (!seat || seat.until === null) {
                return false;
            }
            seat.until = null;
            return true;
        },
        finish,
        advance,
        snapshot() {
            return {
                waiting: rooms.map(({ ids, clock }) => ({
                    ids: [...ids],
                    ready: ids.filter((id) => queue.get(id).ready),
                    remainingMs: clock?.snapshot().remainingMs ?? null,
                })),
                matches: [...matches].map(([matchId, seats]) => ({
                    matchId,
                    seats: seats.map(({ id, source, until }) => ({
                        id,
                        source,
                        connected: source === 'remote' && until === null,
                    })),
                })),
            };
        },
    };
}
