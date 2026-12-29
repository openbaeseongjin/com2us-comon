import { deterministicMath } from '../../vendor/gamekit/deterministic.js';
import { createMatch } from '../sim/match.js';

// Provisional village patrol. Replace this decision function when hunting arrives.
// Only emits movement and action requests, including after a disconnect.
export function defaultDecisions(tick, seat, read, state) {
    if (state === 'dead') {
        return { type: 'respawn' };
    }
    if (state === 'playing') {
        const { hero, boss } = read().battle;
        const dx = boss.x - hero.x,
            dy = boss.y - hero.y;
        const d = deterministicMath.hypot(dx, dy);
        return {
            type: 'input',
            value: {
                aimBoss: true,
                moveX: d > 72 ? dx / d : 0,
                moveY: d > 72 ? dy / d : 0,
                attackPressed: d <= 82 && !hero.attack,
            },
        };
    }
    if (state !== 'title') {
        return null;
    }
    const phase = (Math.floor(tick / 30) + seat) % 4;
    return { type: 'move', x: [1, 0, -1, 0][phase], y: [0, 1, 0, -1][phase] };
}

// Only this adapter knows who owns an input stream. A transport must bind the
// caller's seat to its authenticated connection before forwarding a packet.
export function createSessionHost({ matchId, seats, decide = defaultDecisions, ...options }) {
    if (!seats.every((s) => ['local', 'remote', 'ai', 'replay'].includes(s.source))) {
        throw new TypeError('Unknown input source');
    }
    const ids = seats.map((seat) => seat.id);
    const world = createMatch({ ...options, matchId, ids });
    const streams = new Map(seats.map(({ id, source }) => [id, { source, seq: 0, generation: 0 }]));
    function receive(source, id, packet) {
        const stream = streams.get(id);
        if (
            !stream ||
            source === 'offline' ||
            stream.source !== source ||
            stream.generation !== packet?.generation ||
            !world.receive(id, packet)
        ) {
            return false;
        }
        stream.seq = packet.seq;
        return true;
    }
    function send(source, id, action) {
        const stream = streams.get(id);
        if (!stream) {
            return false;
        }
        return receive(source, id, {
            matchId,
            lifeId: world.life(id),
            generation: stream.generation,
            seq: stream.seq + 1,
            action,
        });
    }
    function transfer(id, source) {
        const stream = streams.get(id);
        if (!stream || !['local', 'remote', 'ai', 'replay', 'offline'].includes(source)) {
            return false;
        }
        if (stream.source !== source) {
            stream.source = source;
            stream.generation++;
            world.neutral(id);
        }
        return true;
    }
    return {
        get ended() {
            return world.ended;
        },
        get tick() {
            return world.tick;
        },
        summary: world.summary,
        snapshot: world.snapshot,
        receive,
        send,
        transfer,
        // Bind a running lobby roster without replacing a character or resetting the clock.
        syncRoster(room) {
            if (
                room.matchId !== matchId ||
                room.seats.length !== ids.length ||
                room.seats.some((s, i) => s.id !== ids[i] || !['ai', 'remote'].includes(s.source))
            ) {
                return false;
            }
            for (const s of room.seats) {
                transfer(s.id, s.source === 'remote' && s.connected === false ? 'offline' : s.source);
            }
            return true;
        },
        cursor(id) {
            const stream = streams.get(id);
            return stream ? { generation: stream.generation, seq: stream.seq, lifeId: world.life(id), matchId } : null;
        },
        step(now) {
            if (world.ended) {
                return;
            }
            ids.forEach((id, index) => {
                if (streams.get(id).source === 'ai') {
                    const action = decide(world.tick, index, () => world.snapshot(id).snapshot, world.state(id));
                    if (action) {
                        send('ai', id, action);
                    }
                }
            });
            world.step(now);
        },
        control: world.host,
        present: world.present,
        close: world.close,
    };
}
