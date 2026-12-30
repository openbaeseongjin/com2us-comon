import { createNostrGroupRoom, findGroupRoom } from '../../vendor/gamekit/transport.js';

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
function channel(transport, onData, onLoss) {
    let receiving,
        offset = 0,
        queued = 0,
        closed = false,
        timer;
    const pending = [];
    function lost() {
        if (closed) {
            return;
        }
        closed = true;
        clearTimeout(timer);
        pending.length = 0;
        transport.close();
        onLoss();
    }
    transport.subscribeStatus((state) => {
        if (state === 'closed' || state === 'failed') {
            lost();
        }
    });
    transport.subscribe((chunk) => {
        if (closed) {
            return;
        }
        if (chunk.byteLength < 9) {
            return lost();
        }
        const size = new DataView(chunk.buffer, chunk.byteOffset).getUint32(0);
        if (!size || size > LIMIT) {
            return lost();
        }
        receiving ??= new Uint8Array(size);
        if (receiving.length !== size || offset + chunk.length - 8 > size) {
            return lost();
        }
        receiving.set(chunk.subarray(8), offset);
        offset += chunk.length - 8;
        if (offset === size) {
            const packet = receiving;
            receiving = null;
            offset = 0;
            onData(packet);
        }
    });
    function flush() {
        timer = undefined;
        while (!closed && pending.length) {
            if (!transport.send(pending[0])) {
                timer = setTimeout(flush, 10);
                return;
            }
            queued -= pending.shift().length;
        }
    }
    return (bytes) => {
        if (
            closed ||
            !(bytes instanceof Uint8Array) ||
            !bytes.length ||
            bytes.length > LIMIT ||
            queued + bytes.length > LIMIT * 4
        ) {
            return false;
        }
        for (let i = 0; i < bytes.length; i += BLOCK - 8) {
            const part = bytes.subarray(i, i + BLOCK - 8);
            const chunk = new Uint8Array(part.length + 8);
            new DataView(chunk.buffer).setUint32(0, bytes.length);
            chunk.set(part, 8);
            pending.push(chunk);
            queued += chunk.length;
        }
        if (!timer) {
            flush();
        }
        return !closed;
    };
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
    signal,
    rtcConfig,
    onStatus = () => {},
    onWaiting = () => {},
    onMessage = () => {},
    onDisconnect = () => {},
}) {
    const assignment = invite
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
    onStatus(invite ? '초대 연결 준비 중' : party + ' · 연결 준비 중');
    const group = await createNostrGroupRoom({
        role,
        room,
        namespace,
        playerCount,
        signal,
        rtcConfig,
        onStatus(event) {
            if (signal?.aborted) {
                return;
            }
            if (invite && role === 'host' && (event.type === 'room' || event.type === 'group-members')) {
                onStatus(`참가자 대기 ${event.players?.length ?? 1}/${playerCount}명`);
            } else if (invite && role === 'join' && event.type === 'room') {
                onStatus('초대 코드 확인 중');
            } else if (event.type === 'group-connecting') {
                onStatus('직접 연결 중');
            }
        },
    }).catch((error) => {
        const message = error.message.includes('already in use')
            ? '이미 사용 중인 초대 코드입니다. 새 코드를 만들어 주세요.'
            : error.message.includes('already started')
              ? '이미 시작했거나 가득 찬 경기입니다.'
              : '참가자와 연결하지 못했습니다. 네트워크와 게임 버전을 확인하고 다시 시도해 주세요.';
        throw new Error(message, { cause: error });
    });
    const { localPlayerId: id, hostPlayerId: host, players, transports } = group;
    // Host first, followed by GameKit's canonical order. The slash in a bot ID
    // cannot occur in a group peer ID.
    const ids = [host, ...players.filter((p) => p !== host)];
    while (ids.length < capacity) {
        ids.push('bot/' + ids.length);
    }
    const links = new Map();
    const preparation = new AbortController();
    let started = false,
        closed = false;
    function close() {
        closed = true;
        group.close();
        links.clear();
    }
    try {
        for (const [remote, transport] of transports) {
            links.set(
                remote,
                channel(
                    transport,
                    (bytes) => onMessage(remote, bytes),
                    () => {
                        links.delete(remote);
                        if (closed) {
                            return;
                        }
                        if (started) {
                            onDisconnect(remote);
                        } else {
                            preparation.abort(new Error('출발 전에 참가자 연결이 끊겼습니다. 다시 시도해 주세요.'));
                        }
                    },
                ),
            );
        }
        const stop = signal ? AbortSignal.any([signal, preparation.signal]) : preparation.signal;
        await countdown(countdownMs, stop, (n) => onStatus(`${party} · ${n}초 후 출발`));
        stop.throwIfAborted();
        if (group.closed || links.size !== playerCount - 1) {
            throw new Error('출발 전에 참가자 연결이 끊겼습니다. 다시 시도해 주세요.');
        }
        started = true;
        return {
            id,
            ids,
            humanCount: playerCount,
            matchId: assignment.matchId ?? group.sessionId,
            send: (to, bytes) => links.get(to)?.(bytes) ?? false,
            close,
        };
    } catch (error) {
        close();
        throw error;
    }
}
