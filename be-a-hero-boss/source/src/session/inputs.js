import { fieldDecision } from '../sim/hunt-ai.js';
import { deterministicMath } from '../../vendor/gamekit/deterministic.js';
import { createMatch } from '../sim/match.js';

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
    return fieldDecision(tick, seat, read());
}

// Only this adapter knows who owns an input stream. A transport must bind the
// caller's seat to its authenticated connection before forwarding a packet.
export const INPUT_DELAY_TICKS = 0;
export function createSessionHost({
    matchId,
    seats,
    decide = defaultDecisions,
    inputDelayTicks = INPUT_DELAY_TICKS,
    onInputs,
    ...options
}) {
    if (!Number.isSafeInteger(inputDelayTicks) || inputDelayTicks < 0 || inputDelayTicks > 12) {
        throw new RangeError('Invalid input delay');
    }
    if (!seats.every((s) => ['local', 'remote', 'ai', 'replay'].includes(s.source))) {
        throw new TypeError('Unknown input source');
    }
    const ids = seats.map((seat) => seat.id);
    const world = createMatch({ ...options, matchId, ids });
    const streams = new Map(seats.map(({ id, source }) => [id, { source, seq: 0, generation: 0 }]));
    // Only commands, ownership and the target tick enter this queue. Its contents
    // must be restored with the world before replaying a corrected frame.
    let queue = [];
    function receive(source, id, packet) {
        const stream = streams.get(id);
        if (
            !stream ||
            source === 'offline' ||
            stream.source !== source ||
            stream.generation !== packet?.generation ||
            world.ended ||
            packet.matchId !== matchId ||
            packet.lifeId !== world.life(id) ||
            !Number.isSafeInteger(packet.seq) ||
            packet.seq <= stream.seq ||
            !world.accepts(packet.action) ||
            queue.filter((e) => e.id === id && e.at === world.tick + inputDelayTicks).length >= 64
        ) {
            return false;
        }
        queue.push({ at: world.tick + inputDelayTicks, id, packet: structuredClone(packet) });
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
            queue = queue.filter((entry) => entry.id !== id);
            stream.source = source;
            stream.generation++;
            world.neutral(id);
        }
        return true;
    }
    function step(now, frames) {
        if (world.ended) {
            return;
        }
        for (const [seat, id] of ids.entries()) {
            const source = streams.get(id).source;
            if (source === 'ai') {
                const action = decide(world.tick, seat, () => world.snapshot(id).snapshot, world.state(id));
                if (action) {
                    send(source, id, action);
                }
            } else if (frames) {
                for (const action of frames.get(id) ?? []) {
                    send(source, id, action);
                }
            }
        }
        const applied = onInputs && new Map(ids.map((id) => [id, []]));
        let used = 0;
        for (const item of queue) {
            if (item.at > world.tick) {
                break;
            }
            if (world.receive(item.id, item.packet)) {
                applied?.get(item.id).push(structuredClone(item.packet.action));
            }
            used++;
        }
        if (used) {
            queue.splice(0, used);
        }
        world.step(now);
        onInputs?.(world.tick, applied);
    }
    function save() {
        return {
            match: world.save(),
            delay: inputDelayTicks,
            queue: structuredClone(queue),
            streams: ids.map((id) => ({ ...streams.get(id) })),
        };
    }
    function validate(data) {
        return (
            data?.delay === inputDelayTicks &&
            world.validate(data.match) &&
            Array.isArray(data.streams) &&
            data.streams.length === ids.length &&
            data.streams.every(
                (s) =>
                    ['local', 'ai', 'remote', 'replay', 'offline'].includes(s?.source) &&
                    Number.isSafeInteger(s.seq) &&
                    Number.isSafeInteger(s.generation),
            ) &&
            Array.isArray(data.queue) &&
            data.queue.length <= ids.length * 64 * (inputDelayTicks + 1) &&
            data.queue.every(
                (e, i) =>
                    ids.includes(e?.id) &&
                    Number.isSafeInteger(e.at) &&
                    e.at >= data.match.tick &&
                    e.at <= data.match.tick + inputDelayTicks &&
                    (!i || data.queue[i - 1].at <= e.at) &&
                    e.packet?.matchId === matchId &&
                    Number.isSafeInteger(e.packet.seq) &&
                    e.packet.generation === data.streams[ids.indexOf(e.id)].generation &&
                    e.packet.seq <= data.streams[ids.indexOf(e.id)].seq &&
                    world.accepts(e.packet.action),
            )
        );
    }
    function load(data) {
        if (!validate(data)) {
            throw new Error('Invalid seat input timeline');
        }
        world.load(data.match);
        ids.forEach((id, i) => streams.set(id, { ...data.streams[i] }));
        queue = structuredClone(data.queue);
    }
    return {
        save,
        load,
        validate,
        presentPeer: world.presentPeer,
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
        step,
        stepFrame(frames, activeIds, now) {
            for (const id of ids) {
                transfer(id, activeIds.includes(id) ? 'remote' : 'ai');
            }
            step(now, frames);
        },
        control(id, message) {
            if (['pause', 'leave', 'start'].includes(message.type)) {
                queue = queue.filter((e) => e.id !== id);
            }
            world.host(id, message);
        },
        present: world.present,
        close: world.close,
    };
}
