import { humanSeats, WORLD_STARTUP_MS } from '../session/roster.js';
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
        // The returning seat is not a donor vote. An original physical
        // majority minus that recipient can identify the newer common branch,
        // even when another original participant is still disconnected.
        const roster = peers
            .filter(live)
            .map((peer) => remote.get(peer))
            .filter((v) => v && v.epoch > epoch);
        for (const vote of roster) {
            for (let i = vote.hashes.length - 1; i >= 0; i--) {
                const tick = vote.first + i;
                const value = vote.hashes[i];
                if (
                    roster.filter((v) => v.epoch === vote.epoch && v.hashes[tick - v.first] === value).length >=
                    quorum - 1
                ) {
                    return true;
                }
            }
        }
        return false;
    }
    function observedMajority(live) {
        return 1 + peers.filter((peer) => live(peer) && remote.has(peer)).length >= quorum;
    }
    return {
        packet,
        read,
        update,
        agreement,
        newerMajority,
        observedMajority,
        observedAll: (live) => peers.every((peer) => live(peer) && remote.has(peer)),
        invalidate: (peer) => remote.delete(peer),
    };
}

class PeerWire {
    #accept = null;
    constructor(peer, send, connected) {
        this.peer = peer;
        this.forward = send;
        this.connected = connected;
    }
    subscribe(fn) {
        this.#accept = fn;
        return () => {
            this.#accept = null;
        };
    }
    deliver(bytes) {
        this.#accept?.(bytes);
    }
    send(bytes) {
        if (!this.connected) {
            return false;
        }
        this.forward(this.peer, bytes.slice());
        return true;
    }
}

// Worker-local room capability proxy. Only the main thread owns WebRTC/signaling.
// No game or peer wire protocol is introduced here; GameKit RoomSession controls
// the actual transport capability over normal Worker messages.
class PeerRoomPort {
    #listeners = new Set();
    #requests = new Map();
    #next = 1;
    constructor({ id, humans, matchId, links, meta, emit }) {
        this.localPlayerId = id;
        this.sessionId = meta?.sessionId ?? String(matchId);
        this.players = [...humans];
        this.coordinatorId = meta?.coordinatorId ?? humans[0];
        this.epoch = meta?.epoch ?? 0;
        this.resumed = meta?.resumed ?? false;
        this.links = links;
        this.transports = new Map([...links].filter(([, wire]) => wire.connected));
        this.emit = emit;
        this.bridged = !!emit;
    }
    subscribe(listener) {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }
    setRoster(value) {
        Object.assign(this, value);
        this.emit?.({ op: 'roster', value });
    }
    connectMesh(participants) {
        if (!this.bridged) {
            return Promise.resolve();
        }
        const request = this.#next++;
        return new Promise((resolve, reject) => {
            this.#requests.set(request, { resolve, reject });
            this.emit({ op: 'mesh', request, participants });
        });
    }
    receive(event) {
        if (!this.bridged) {
            return;
        }
        if (event.op === 'mesh-result') {
            const request = this.#requests.get(event.request);
            if (request) {
                this.#requests.delete(event.request);
                if (event.error) {
                    request.reject(new Error(event.error));
                } else {
                    request.resolve();
                }
            }
            return;
        }
        const peerId = event.peerId;
        const type = event.type;
        if (type === 'room-failed') {
            for (const listener of this.#listeners) {
                listener({ type, reason: event.reason });
            }
        } else if (this.links.has(peerId) && ['peer-connected', 'peer-disconnected'].includes(type)) {
            const old = this.links.get(peerId);
            old.connected = false;
            // A new physical link is a new transport capability, even when its
            // authenticated player ID is unchanged. RoomSession must detach the
            // old packet queues/partial assemblies and subscribe the new wire.
            const wire = type === 'peer-connected' ? new PeerWire(peerId, old.forward, true) : old;
            if (wire.connected) {
                this.links.set(peerId, wire);
                this.transports.set(peerId, wire);
            } else {
                this.transports.delete(peerId);
            }
            for (const listener of this.#listeners) {
                listener({ type, peerId, transport: wire, reason: event.reason });
            }
        }
    }
    close() {
        for (const request of this.#requests.values()) {
            request.reject(new Error('room closed'));
        }
        this.#requests.clear();
        this.#listeners.clear();
        this.emit?.({ op: 'close' });
    }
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
    roomMeta = null,
    roomCommand,
}) {
    const humans = humanSeats({ id, ids, local: offline, humanCount });
    const peers = humans.filter((p) => p !== id);
    const local = peers.length === 0;
    const quorum = Math.floor(humans.length / 2) + 1;
    const meta = roomMeta ?? (resumedRoom && { ...resumedRoom, resumed: true });
    if (
        meta &&
        (local ||
            meta.localPlayerId !== id ||
            typeof meta.sessionId !== 'string' ||
            !meta.sessionId ||
            (roomMeta ? meta.matchId !== String(matchId) : meta.sessionId !== String(matchId)) ||
            !Number.isInteger(meta.epoch) ||
            meta.epoch < 0 ||
            !humans.includes(meta.coordinatorId) ||
            !Array.isArray(meta.players) ||
            meta.players.length !== humans.length ||
            !humans.every((peer) => meta.players.includes(peer)) ||
            (roomMeta &&
                (!Array.isArray(meta.connectedPlayers) ||
                    !meta.connectedPlayers.every((peer) => peers.includes(peer)))))
    ) {
        throw new Error('Resume must belong to the existing match and original roster');
    }
    const connected = (peer) => !roomMeta || meta.connectedPlayers.includes(peer);
    const links = new Map(peers.map((p) => [p, new PeerWire(p, send, connected(p))]));
    const last = new Map(peers.filter((p) => !connected(p)).map((p) => [p, -Infinity]));
    const room = new PeerRoomPort({ id, humans, matchId, links, meta, emit: roomCommand });
    let elapsed = 0,
        previous = null,
        pauseAt = null,
        quorumRecovery = false,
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
        sessionId: room.sessionId,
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
            ready: session.ready && !recovering && pauseAt === null,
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
        if (roomMeta && !links.get(from).connected) {
            return;
        }
        if (previous !== null && previous - (last.get(from) ?? previous) >= silenceMs) {
            votes.invalidate(from);
        }
        last.set(from, previous);
        if (votes.read(from, bytes)) {
            return;
        }
        links.get(from).deliver(bytes);
    }
    const pending = [];
    let recovering = room.resumed;
    let loading = !!roomMeta && !room.resumed;
    let loadingSince;
    function waitForQuorum(now, continueControl = false) {
        if (pauseAt === null) {
            pauseAt = now;
            session.releaseInput();
        }
        quorumRecovery = continueControl;
        pending.length = 0;
        report('연결 복구 대기 중');
        if (now - pauseAt >= splitTimeoutMs) {
            fail('참가자 과반수가 다시 연결되지 못해 경기가 무효가 됐습니다.');
        }
        return status();
    }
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
        // Without the original device majority, pause simulation and confirmation.
        // Once a physical majority returns, run only recovery control until a
        // shared boundary and an active majority have both been restored.
        const live = (p) => (!roomMeta || links.get(p).connected) && now - last.get(p) < silenceMs;
        // A fresh room's first vote comes from a fully initialized simulation.
        // Do not run GameKit's disconnect clock while other workers build terrain.
        // Rejoins must use the original room's quorum recovery instead.
        if (loading) {
            loadingSince ??= now;
            if (!votes.observedAll(live)) {
                report('다른 참가자가 지형을 준비하고 있어요');
                if (now - loadingSince >= WORLD_STARTUP_MS) {
                    fail('참가자의 지형 준비 시간이 초과되었습니다.');
                }
                return status();
            }
            loading = false;
        }
        if (
            !local &&
            (1 + peers.filter(live).length < quorum ||
                (pauseAt !== null &&
                    (now - pauseAt >= splitTimeoutMs || (!quorumRecovery && !votes.observedMajority(live)))))
        ) {
            return waitForQuorum(now);
        }
        // A lone returning peer must be a recovery recipient, never a donor of
        // its pre-partition state. Trigger GameKit's documented clock-gap recovery.
        elapsed +=
            pauseAt === null || quorumRecovery
                ? dt
                : votes.newerMajority(live)
                  ? Math.max(now - pauseAt, session.availability.resumeGapMs + 1)
                  : STEP_MS;
        quorumRecovery = pauseAt !== null;
        if (recovering && session.ready && (local || session.activePlayers.length >= quorum)) {
            recovering = false;
        }
        if (!local && session.activePlayers.length < quorum) {
            waitForQuorum(now, true);
            if (invalid) {
                return status();
            }
        }
        // Commands generated against the discarded page are not replayed into a restored seat.
        const accepting = !recovering && !quorumRecovery && (session.ready || (!room.resumed && session.tick === 0));
        if (!accepting) {
            pending.length = 0;
        } else if (actions.length) {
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
                    session.pumpControl();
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
            if (quorumRecovery || recovering) {
                // Keep recovery eligible without capturing input or simulating
                // a provisional subquorum branch.
                session.pumpControl();
            } else {
                // The SDK admits the batch only after its internal membership
                // poll and active-player guard. A rejected one-shot must not be
                // transferred into the recovering branch.
                const commands =
                    session.ready &&
                    pending.length &&
                    (lastQueuedTick !== session.tick || lastQueuedEpoch !== session.epoch)
                        ? [messages.encode(pending)]
                        : undefined;
                const result = session.advance(quiet, { minimumActivePlayers: quorum, commands });
                if (commands && result.commandSubmission?.commandSequences.length === commands.length) {
                    pending.length = 0;
                    lastQueuedTick = result.commandSubmission.tick;
                    lastQueuedEpoch = session.epoch;
                } else if (commands && (!session.ready || result.status === 'held')) {
                    pending.length = 0;
                }
            }
            if (session.failure) {
                console.warn('RoomSession failure', session.failure.type, session.failure.reason);
                fail('동기화 실패: ' + session.failure.type);
                return status();
            }
            if (!local && session.activePlayers.length < quorum) {
                return waitForQuorum(now, true);
            }
            if (session.ready && session.tick < confirmedTick) {
                fail('확정한 진행 상태보다 이전 시점으로 돌아갈 수 없습니다.');
                return status();
            }
            votes?.update();
            if (quorumRecovery) {
                if (!session.ready || votes.agreement(live) < confirmedTick) {
                    return waitForQuorum(now, true);
                }
                quorumRecovery = false;
                pauseAt = null;
            }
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
        roomEvent(event) {
            if (['peer-connected', 'peer-disconnected'].includes(event.type) && links.has(event.peerId)) {
                last.set(event.peerId, -Infinity);
                votes?.invalidate(event.peerId);
            }
            room.receive(event);
        },
        disconnect(peer) {
            if (links.has(peer)) {
                last.set(peer, -Infinity);
                votes?.invalidate(peer);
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
