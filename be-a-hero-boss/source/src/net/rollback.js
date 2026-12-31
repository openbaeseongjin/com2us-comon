import { humanSeats } from '../session/roster.js';
import { STEP_MS } from '../sim/frame.js';
import { createRoomSession, profiles } from '../../vendor/gamekit/rollback.js';
import { createValueCodec } from '../../vendor/gamekit/deterministic.js';

// GameKit's internal tick is the index of the next input. Game ticks are
// completed steps: checkpoint 0 is the initial state, the first step is 1.

const quiet = new Uint8Array(1);
const codec = createValueCodec();
const messages = createValueCodec({ maxBytes: 8192, maxDepth: 16, maxEntries: 1024 });
// A majority is always measured against the original devices. Bots never
// vote, and a disconnect must not let both halves of a split elect a winner.
const VOTE = 0x31435142,
    DEPTH = 16;
function checkpoints(session, peers, quorum) {
    const remote = new Map();
    let epoch = -1,
        first = 0,
        hashes = [];
    function update() {
        if (session.resimulating || session.failure) {
            return;
        }
        if (epoch !== session.epoch) {
            epoch = session.epoch;
            first = session.baseTick;
            hashes = [];
        }
        const through = session.confirmedTick + 1;
        if (through - first > DEPTH) {
            const drop = through - first - DEPTH;
            first += drop;
            hashes.splice(0, drop);
        }
        for (let i = first + hashes.length; i <= through; i++) {
            const hash = session.getStateHash(i);
            if (hash === undefined) {
                break;
            }
            hashes.push(hash >>> 0);
        }
    }
    function packet() {
        const data = new Uint8Array(12 + 4 * hashes.length);
        const view = new DataView(data.buffer);
        view.setUint32(0, VOTE);
        view.setUint32(4, epoch);
        view.setUint32(8, first);
        hashes.forEach((hash, i) => view.setUint32(12 + i * 4, hash));
        return data;
    }
    function read(peer, bytes) {
        if (bytes.length < 12 || bytes.length > 12 + (DEPTH + 1) * 4 || bytes.length % 4) {
            return false;
        }
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (view.getUint32(0) !== VOTE) {
            return false;
        }
        remote.set(peer, {
            epoch: view.getUint32(4),
            first: view.getUint32(8),
            hashes: Array.from({ length: (bytes.length - 12) / 4 }, (_, i) => view.getUint32(12 + i * 4)),
        });
        return true;
    }
    function agreement(live) {
        for (let i = hashes.length - 1; i >= 0; i--) {
            const tick = first + i;
            let votes = 1;
            for (const peer of peers) {
                const v = remote.get(peer);
                if (live(peer) && v?.epoch === epoch && v.hashes[tick - v.first] === hashes[i]) {
                    votes++;
                }
            }
            if (votes >= quorum) {
                return tick;
            }
        }
        return -1;
    }
    update();
    function newerMajority(live) {
        if (!peers.every(live)) {
            return false;
        }
        const roster = peers.map((peer) => remote.get(peer));
        if (!roster.every((v) => v && v.epoch > epoch && v.epoch === roster[0].epoch)) {
            return false;
        }
        const t = Math.min(...roster.map((v) => v.first + v.hashes.length - 1));
        const value = roster[0].hashes[t - roster[0].first];
        return value !== undefined && roster.every((v) => v.hashes[t - v.first] === value);
    }
    return { packet, read, update, agreement, newerMajority };
}

function wire(peer, send) {
    let accept;
    return {
        subscribe(fn) {
            accept = fn;
            return () => {
                accept = null;
            };
        },
        deliver(bytes) {
            accept?.(bytes);
        },
        send(bytes) {
            send(peer, bytes.slice());
            return true;
        },
    };
}

export function createPeerSync({
    local: offline = false,
    humanCount,
    id,
    ids,
    send,
    world,
    onStatus = () => {},
    onInvalid = () => {},
    matchId = 'comon',
    version = '1',
    silenceMs = 1500,
    splitTimeoutMs = 15000,
    resumedRoom = null,
}) {
    const humans = humanSeats({ id, ids, local: offline, humanCount });
    const peers = humans.filter((p) => p !== id);
    const local = peers.length === 0;
    const quorum = Math.floor(humans.length / 2) + 1;
    if (
        resumedRoom &&
        (local ||
            resumedRoom.localPlayerId !== id ||
            resumedRoom.sessionId !== String(matchId) ||
            !Number.isInteger(resumedRoom.epoch) ||
            resumedRoom.epoch < 0 ||
            !humans.includes(resumedRoom.coordinatorId) ||
            !Array.isArray(resumedRoom.players) ||
            resumedRoom.players.length !== humans.length ||
            !humans.every((peer) => resumedRoom.players.includes(peer)))
    ) {
        throw new Error('Resume must belong to the existing match and original roster');
    }
    const links = new Map(peers.map((p) => [p, wire(p, send)]));
    const last = new Map();
    const room = {
        localPlayerId: id,
        sessionId: String(matchId),
        players: [...humans],
        coordinatorId: resumedRoom?.coordinatorId ?? humans[0],
        epoch: resumedRoom?.epoch ?? 0,
        resumed: !!resumedRoom,
        transports: links,
        subscribe() {
            return () => {};
        },
        close() {},
        connectMesh() {
            return Promise.resolve();
        },
        setRoster(value) {
            Object.assign(this, value);
        },
    };
    let elapsed = 0,
        previous = null,
        pauseAt = null,
        invalid = false,
        closed = false,
        reported = '',
        confirmedTick = 0;
    let rollbacks = 0;
    const adapter = {
        saveInto(out) {
            codec.encodeInto(world.save(), out);
        },
        load(bytes) {
            world.load(codec.decode(bytes));
        },
        validateSnapshot(bytes, { tick }) {
            try {
                const value = codec.decode(bytes);
                return value?.tick === tick && (!world.validate || world.validate(value));
            } catch {
                return false;
            }
        },
        applyMembership() {
            /* Four seats stay in the same order. Input ownership changes on the next step. */
        },
        step({ inputs, tick }) {
            const byId = new Map();
            for (const { playerId, commands } of inputs) {
                const actions = [];
                for (const { payload } of commands) {
                    const frame = messages.decode(payload);
                    if (!Array.isArray(frame) || frame.length > 64) {
                        throw new Error('Invalid input frame');
                    }
                    actions.push(...frame);
                }
                byId.set(playerId, actions);
            }
            world.step(
                byId,
                tick + 1,
                humans.filter((p) => byId.has(p)),
            );
        },
    };
    const session = createRoomSession({
        mode: local ? 'local' : 'online',
        room: local ? undefined : room,
        localPlayerId: id,
        sessionId: String(matchId),
        clock: () => elapsed,
        simulationVersion: version,
        adapter,
        inputSize: 1,
        profile: {
            ...profiles.action,
            tickRate: 1000 / STEP_MS,
            baseInputDelayTicks: 0,
            adaptiveInputDelay: false,
            rollbackWindowTicks: 12,
            confirmedSnapshotIntervalTicks: 1,
            checksumInterval: 20,
            maxCommandBytes: 8192,
            peerInterruptMs: 3000,
            peerTimeoutMs: 20000,
        },
        availability: local ? undefined : { mode: 'available', autoTransfer: { enabled: true } },
        onEvent(event) {
            if (event.type === 'rollback') {
                rollbacks++;
            }
        },
    });
    const votes = local ? null : checkpoints(session, peers, quorum);
    // Never append more actions to a sealed/predicted frame during a stall.
    let lastQueuedTick = -1,
        lastQueuedEpoch = -1;
    function status() {
        return {
            tick: session.tick,
            confirmedTick,
            coordinatorId: session.coordinatorId,
            activeIds: [...session.activePlayers],
            epoch: session.epoch,
            rollbacks,
            paused: pauseAt !== null,
            invalid,
            status: invalid ? 'invalid' : pauseAt !== null ? 'paused' : session.status,
        };
    }
    function report(text) {
        if (text !== reported) {
            reported = text;
            onStatus(text);
        }
    }
    function fail(reason) {
        if (!invalid) {
            invalid = true;
            onInvalid(reason);
        }
    }
    function receive(from, bytes) {
        if (closed || invalid || !links.has(from) || !(bytes instanceof Uint8Array)) {
            return;
        }
        last.set(from, previous);
        if (votes.read(from, bytes)) {
            return;
        }
        links.get(from).deliver(bytes);
    }
    const pending = [];
    let recovering = !!resumedRoom;
    function advance(timestamp, actions = []) {
        if (closed || invalid) {
            return status();
        }
        const dt = previous === null ? STEP_MS : Math.max(0, timestamp - previous);
        previous = timestamp;
        const now = timestamp;
        for (const peer of peers) {
            if (last.get(peer) == null) {
                last.set(peer, now);
            }
            send(peer, votes.packet());
        }
        // The library permits isolated branches. Freeze the room clock before
        // the availability vote can remove half the original roster.
        const live = (p) => now - last.get(p) < silenceMs;
        if (
            (!local && 1 + peers.filter(live).length < quorum) ||
            (pauseAt !== null && votes.agreement(live) < confirmedTick && !votes.newerMajority(live))
        ) {
            pauseAt ??= now;
            pending.length = 0;
            report('연결 복구 대기 중');
            if (now - pauseAt >= splitTimeoutMs) {
                fail('참가자 과반수와 다시 연결하지 못해 경기가 무효가 됐습니다.');
            }
            return status();
        }
        // A lone returning peer must be a recovery recipient, never a donor of
        // its pre-partition state. Trigger GameKit's documented clock-gap recovery.
        elapsed +=
            pauseAt === null
                ? dt
                : votes.newerMajority(live)
                  ? Math.max(now - pauseAt, session.availability.resumeGapMs + 1)
                  : STEP_MS;
        pauseAt = null;
        if (recovering && session.ready) {
            recovering = false;
        }
        // Commands generated against the discarded page are not replayed into a restored seat.
        if (!recovering && actions.length) {
            pending.push(...actions);
        }
        if (pending.length > 64) {
            pending.splice(0, pending.length - 64);
        }
        try {
            // Complete the initial handshake before capturing the first frame.
            // Otherwise advance() can admit a peer and consume tick zero with
            // no command while its first movement is still pending here.
            if (!session.ready && session.tick === 0) {
                if (room.resumed) {
                    session.advance(quiet);
                    if (!session.failure) {
                        return status();
                    }
                } else {
                    session.poll();
                }
                if (!session.ready && !session.failure) {
                    report('참가자 동기화 중');
                    return status();
                }
            }
            if (
                session.ready &&
                pending.length &&
                (lastQueuedTick !== session.tick || lastQueuedEpoch !== session.epoch)
            ) {
                // One-shot commands are never repeated by the core's prediction.
                // Held input survives in the restored game state until release or timeout.
                session.queueCommand(messages.encode(pending));
                pending.length = 0;
                lastQueuedTick = session.tick;
                lastQueuedEpoch = session.epoch;
            }
            session.advance(quiet);
            if (session.failure) {
                fail('동기화 실패: ' + session.failure.type);
                return status();
            }
            if (!local && session.activePlayers.length < quorum) {
                fail('참가자 과반수에 도달하지 못했습니다.');
                return status();
            }
            if (session.ready && session.tick < confirmedTick) {
                fail('확정한 진행 상태보다 이전 시점으로 돌아갈 수 없습니다.');
                return status();
            }
            votes?.update();
            // GameKit confirms the same completed boundary in both modes. Online
            // publication must additionally wait for a matching device quorum.
            const boundary = session.confirmedTick + 1;
            const agreed = votes ? Math.min(boundary, votes.agreement(live)) : boundary;
            if (!invalid && !session.resimulating && agreed > confirmedTick) {
                confirmedTick = agreed;
                world.confirm(confirmedTick);
            }
            if (!invalid) {
                report(session.ready ? '' : '참가자 동기화 중');
            }
        } catch (e) {
            fail(e.message);
        }
        return status();
    }
    return {
        advance,
        status,
        receive,
        disconnect(peer) {
            if (links.has(peer)) {
                last.set(peer, -Infinity);
            }
        },
        close() {
            if (!closed) {
                closed = true;
                session.close();
            }
        },
    };
}
