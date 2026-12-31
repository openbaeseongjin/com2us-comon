import { createNostrDynamicRoom, findGroupRoom } from '../../vendor/gamekit/transport.js';

import { MatchResume } from './match-resume.js';

const matchErrors = new Map([
    ['invalid-response', '매칭 서버가 이 게임 버전과 맞지 않습니다. 페이지를 새로고침해 주세요.'],
    ['busy', '매칭 서버가 혼잡합니다. 잠시 후 다시 시도해 주세요.'],
    ['invalid-queue', '이 버전으로 참가할 수 없습니다. 새로고침 후 다시 시도해 주세요.'],
    ['invalid-frame', '매칭 요청을 처리하지 못했습니다. 서버와 게임 버전을 확인해 주세요.'],
    ['duplicate-player', '이미 매칭에 참가하고 있습니다.'],
    ['queue-timeout', '대기 시간이 끝났습니다. 다시 매칭을 신청해 주세요.'],
    ['client-timeout', '대기 시간이 끝났습니다. 다시 매칭을 신청해 주세요.'],
    ['accept-timeout', '참가자 확인 시간이 초과됐습니다. 다시 시도해 주세요.'],
    ['server-closed', '매칭 서버가 종료됐습니다. 잠시 후 다시 시도해 주세요.'],
]);

const BLOCK = 16 * 1024;
const LIMIT = 512 * 1024;
// Reliable GameKit control frames. The reserved sixth byte keeps arbitrary payloads
// off its lossy input channel. Ordered chunks allow one assembly buffer per peer.
export class ReliablePeerChannel {
    #transport;
    #onData;
    #onLoss;
    #receiving;
    #offset = 0;
    #queued = 0;
    #closed = false;
    #timer;
    #pending = [];
    #active = false;
    #initial = [];
    #initialBytes = 0;

    constructor(transport, onData, onLoss) {
        this.#transport = transport;
        this.#onData = onData;
        this.#onLoss = onLoss;
        transport.subscribeStatus((state) => {
            if (state === 'closed' || state === 'failed') {
                this.close();
            }
        });
        if (!this.#closed) {
            transport.subscribe((chunk) => this.#receive(chunk));
        }
    }

    #receive(chunk) {
        if (this.#closed) {
            return;
        }
        if (chunk.byteLength < 9) {
            return this.close();
        }
        const size = new DataView(chunk.buffer, chunk.byteOffset).getUint32(0);
        if (!size || size > LIMIT) {
            return this.close();
        }
        this.#receiving ??= new Uint8Array(size);
        if (this.#receiving.length !== size || this.#offset + chunk.length - 8 > size) {
            return this.close();
        }
        this.#receiving.set(chunk.subarray(8), this.#offset);
        this.#offset += chunk.length - 8;
        if (this.#offset === size) {
            const packet = this.#receiving;
            this.#receiving = null;
            this.#offset = 0;
            if (this.#active) {
                this.#onData(packet);
            } else if (this.#initialBytes + packet.length > LIMIT * 4) {
                this.close();
            } else {
                this.#initialBytes += packet.length;
                this.#initial.push(packet);
            }
        }
    }

    // The SDK can synchronously replay its inbox when subscribed. Activate only
    // after the worker has received the corresponding peer-connected event.
    activate() {
        if (this.#closed || this.#active) {
            return;
        }
        this.#active = true;
        const initial = this.#initial;
        this.#initial = [];
        this.#initialBytes = 0;
        for (const packet of initial) {
            if (this.#closed) {
                break;
            }
            this.#onData(packet);
        }
    }

    #flush = () => {
        this.#timer = undefined;
        while (!this.#closed && this.#pending.length) {
            if (!this.#transport.send(this.#pending[0])) {
                this.#timer = setTimeout(this.#flush, 10);
                return;
            }
            this.#queued -= this.#pending.shift().length;
        }
    };

    send(bytes) {
        if (
            this.#closed ||
            !(bytes instanceof Uint8Array) ||
            !bytes.length ||
            bytes.length > LIMIT ||
            this.#queued + bytes.length > LIMIT * 4
        ) {
            return false;
        }
        for (let i = 0; i < bytes.length; i += BLOCK - 8) {
            const part = bytes.subarray(i, i + BLOCK - 8);
            const chunk = new Uint8Array(part.length + 8);
            new DataView(chunk.buffer).setUint32(0, bytes.length);
            chunk.set(part, 8);
            this.#pending.push(chunk);
            this.#queued += chunk.length;
        }
        if (!this.#timer) {
            this.#flush();
        }
        return !this.#closed;
    }

    close() {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        clearTimeout(this.#timer);
        this.#pending.length = 0;
        this.#initial.length = 0;
        this.#receiving = null;
        this.#transport.close();
        this.#onLoss();
    }
}

function countdown(ms, signal, show) {
    return new Promise((resolve, reject) => {
        const until = performance.now() + ms;
        let timer;
        const abort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        function update() {
            const left = until - performance.now();
            if (left <= 0) {
                signal.removeEventListener('abort', abort);
                resolve();
                return;
            }
            show(Math.ceil(left / 1000));
            timer = setTimeout(update, Math.min(1000, left));
        }
        signal.throwIfAborted();
        signal.addEventListener('abort', abort, { once: true });
        update();
    });
}

// Both shared codes and automatic invitations use the same group handshake.
// The matchmaker releases its socket before discovery or peer negotiation.
export async function connectMesh({
    url,
    version,
    invite,
    resumeMatch,
    resumeStore,
    signal,
    rtcConfig,
    signalerFactory,
    onStatus = () => {},
    onWaiting = () => {},
    onMessage = () => {},
    onDisconnect = () => {},
    onRoomEvent = () => {},
}) {
    if (resumeMatch && resumeMatch.version !== version) {
        throw new Error('기존 경기와 제품 버전이 다릅니다.');
    }
    const assignment = resumeMatch
        ? { ...resumeMatch, role: 'join', capacity: 4 }
        : invite
          ? {
                role: invite.role,
                room: invite.room,
                playerCount: invite.playerCount,
                namespace: `comon:invite:${version}:${invite.playerCount}`,
                capacity: 4,
                countdownMs: 5000,
            }
          : await findGroupRoom({ url, gameCode: 'comon', mode: 'default', version, signal, onWaiting }).catch(
                (error) => {
                    throw new Error(
                        matchErrors.get(error.code) ?? '매칭 서버에 연결하지 못했습니다. 다시 시도해 주세요.',
                        { cause: error },
                    );
                },
            );
    if (!assignment) {
        return null;
    }
    const { role, room, namespace, playerCount, capacity, countdownMs } = assignment;
    if (capacity !== 4 || !Number.isInteger(playerCount) || playerCount < 2 || playerCount > capacity) {
        throw new Error('참가 인원을 확인할 수 없습니다.');
    }
    const party = `사람 ${playerCount}명 · 봇 ${capacity - playerCount}명`;
    onStatus(resumeMatch ? '기존 경기 연결 복구 중' : invite ? '초대 연결 준비 중' : party + ' · 연결 준비 중');
    const invitePeers = new Set();
    let preparedPointer = null;
    const pointerOptions = { version, namespace, room, matchId: assignment.matchId, playerCount };
    const group = await createNostrDynamicRoom({
        fixedGroup: true,
        maxPlayers: playerCount,
        expectedSessionId: resumeMatch?.sessionId,
        resume: { adapter: resumeStore.adapter, key: MatchResume.key(assignment), reset: !resumeMatch },
        prepareFixedStart: async (metadata) => {
            if (resumeMatch) {
                throw new Error('기존 경기 복귀 중 새 경기 준비가 요청되었습니다.');
            }
            const pointer = MatchResume.fromRoom(pointerOptions, metadata);
            await resumeStore.store(pointer);
            preparedPointer = pointer;
        },
        role,
        room,
        namespace,
        signal,
        rtcConfig,
        ...(signalerFactory ? { signalerFactory } : {}),
        onStatus(event) {
            if (signal?.aborted) {
                return;
            }
            if (invite && role === 'host' && ['peer-connected', 'peer-disconnected'].includes(event.type)) {
                if (event.type === 'peer-connected') {
                    invitePeers.add(event.peerId);
                } else {
                    invitePeers.delete(event.peerId);
                }
                onStatus(`참가자 연결 ${invitePeers.size + 1}/${playerCount}명`);
            } else if (invite && role === 'join' && event.type === 'peer-connected') {
                onStatus('참가자 연결 준비 중');
            }
        },
    }).catch(async (error) => {
        if (preparedPointer) {
            await resumeStore.abandon().catch((cleanup) => console.warn(cleanup));
        }
        const message = error.message.includes('already in use')
            ? '이미 사용 중인 초대 코드입니다. 새 코드를 만들어 주세요.'
            : error.message.includes('already started')
              ? '이미 시작했거나 가득 찬 경기입니다.'
              : '참가자와 연결하지 못했습니다. 네트워크와 게임 버전을 확인하고 다시 시도해 주세요.';
        throw new Error(message, { cause: error });
    });
    const { localPlayerId: id, transports } = group;
    const pointer = MatchResume.fromRoom(pointerOptions, group);
    const matchId = pointer.matchId;
    // Stable host-first game seats are separate from the current coordinator.
    const ids = [...pointer.ids];
    while (ids.length < capacity) {
        ids.push('bot/' + ids.length);
    }
    const expected = resumeMatch ?? preparedPointer;
    if (
        !expected ||
        expected.matchId !== matchId ||
        expected.localPlayerId !== id ||
        expected.sessionId !== group.sessionId ||
        expected.ids.some((member, i) => pointer.ids[i] !== member)
    ) {
        group.close();
        throw new Error('기존 경기 참가자 정보가 일치하지 않습니다.');
    }
    const links = new Map();
    const preparation = new AbortController();
    let started = false,
        closed = false;
    let unsubscribe;
    function close() {
        if (closed) {
            return;
        }
        closed = true;
        unsubscribe?.();
        group.close();
        links.clear();
    }
    function attach(remote, transport) {
        if (!pointer.ids.includes(remote) || remote === id || links.get(remote)?.transport === transport) {
            return;
        }
        const entry = { transport, channel: null };
        links.set(remote, entry);
        entry.channel = new ReliablePeerChannel(
            transport,
            (bytes) => {
                if (links.get(remote) === entry && !closed) {
                    onMessage(remote, bytes);
                }
            },
            () => {
                if (links.get(remote) !== entry || closed) {
                    return;
                }
                links.delete(remote);
                if (started) {
                    onDisconnect(remote);
                    onRoomEvent({ type: 'peer-disconnected', peerId: remote });
                } else if (!resumeMatch) {
                    preparation.abort(new Error('경기 시작 연결이 끊어졌습니다. 다시 시도해 주세요.'));
                }
            },
        );
        if (links.get(remote) !== entry || closed) {
            return;
        }
        if (started) {
            onRoomEvent({ type: 'peer-connected', peerId: remote });
        }
        entry.channel.activate();
    }
    async function roomCommand(value) {
        if (closed) {
            return;
        }
        if (value.op === 'mesh') {
            let error;
            try {
                await group.connectMesh(value.participants);
            } catch (e) {
                error = e.message;
            }
            onRoomEvent({ op: 'mesh-result', request: value.request, error });
        } else if (value.op === 'roster') {
            try {
                group.setRoster(value.value);
            } catch (e) {
                onRoomEvent({ type: 'room-failed', reason: e.message });
            }
        } else if (value.op === 'close') {
            close();
        }
    }
    try {
        unsubscribe = group.subscribe((event) => {
            if (event.type === 'peer-connected') {
                attach(event.peerId, event.transport);
            }
            if (event.type === 'peer-disconnected') {
                links.get(event.peerId)?.channel?.close();
            }
            if (!closed && ['room-failed', 'room-closed', 'resume-save-failed'].includes(event.type)) {
                if (started) {
                    onRoomEvent({ type: 'room-failed', reason: event.reason });
                } else {
                    preparation.abort(new Error(event.reason));
                }
            }
        });
        for (const [remote, transport] of transports) {
            attach(remote, transport);
        }
        const stop = signal ? AbortSignal.any([signal, preparation.signal]) : preparation.signal;
        if (!resumeMatch) {
            await countdown(countdownMs, stop, (n) => onStatus(`${party} · ${n}초 후 시작`));
        }
        stop.throwIfAborted();
        if (group.closed || (!resumeMatch && links.size !== playerCount - 1)) {
            throw new Error('경기 시작 연결이 끊어졌습니다. 다시 시도해 주세요.');
        }
        started = true;
        return {
            id,
            ids,
            humanCount: playerCount,
            matchId,
            roomMeta: {
                ...pointer,
                players: pointer.ids,
                connectedPlayers: [...links.keys()],
                coordinatorId: group.coordinatorId,
                epoch: group.epoch,
                resumed: group.resumed,
            },
            send: (to, bytes) => links.get(to)?.channel?.send(bytes) ?? false,
            roomCommand,
            async finish() {
                group.forgetResume();
                const saved = await group.flushResume();
                await resumeStore.clear();
                if (!saved) {
                    throw new Error('경기 복귀 정보 삭제에 실패했습니다.');
                }
            },
            close,
        };
    } catch (error) {
        try {
            if (!resumeMatch) {
                group.forgetResume();
                if (preparedPointer) {
                    await group.flushResume();
                    await resumeStore.clear();
                }
            }
        } finally {
            close();
        }
        throw error;
    }
}
