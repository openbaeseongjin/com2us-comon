import { createWebRTCPeer } from '../../vendor/gamekit/transport.js';

const BLOCK = 16 * 1024;
const LIMIT = 512 * 1024;
// Reliable GameKit control frames. The reserved sixth byte keeps arbitrary payloads
// off its lossy input channel. Ordered chunks allow one assembly buffer per peer.
function channel(peer, onData, onLoss) {
    const { transport } = peer;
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
        peer.close();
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

export function connectMesh({
    url,
    version,
    signal,
    rtcConfig,
    onStatus = () => {},
    onMessage = () => {},
    onDisconnect = () => {},
}) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException('취소됨', 'AbortError'));
            return;
        }
        const socket = new WebSocket(url);
        const links = new Map(),
            listeners = new Set(),
            early = [];
        let room,
            controller,
            started = false,
            closed = false;
        function reset() {
            const old = controller;
            controller = null;
            room = null;
            links.clear();
            listeners.clear();
            early.length = 0;
            old?.abort();
        }
        function close() {
            if (closed) {
                return;
            }
            closed = true;
            signal?.removeEventListener('abort', cancel);
            socket.close();
            reset();
        }
        function fail(error) {
            if (closed) {
                return;
            }
            close();
            reject(error);
        }
        function cancel() {
            fail(new DOMException('취소됨', 'AbortError'));
        }
        signal?.addEventListener('abort', cancel, { once: true });
        function send(packet) {
            if (socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify(packet));
            }
        }
        async function link(remoteId, group) {
            const { id, ids, matchId } = group;
            const current = controller;
            try {
                const peer = await createWebRTCPeer({
                    remoteId,
                    initiator: ids.indexOf(id) < ids.indexOf(remoteId),
                    signal: current.signal,
                    rtcConfig,
                    signaler: {
                        id,
                        send(to, message) {
                            if (controller === current && !started) {
                                send({ type: 'signal', matchId, to, message });
                            }
                        },
                        subscribe(listener) {
                            listeners.add(listener);
                            return () => listeners.delete(listener);
                        },
                    },
                });
                if (controller !== current) {
                    peer.close();
                    return;
                }
                const transmit = channel(
                    peer,
                    (bytes) => {
                        if (controller !== current) {
                            return;
                        }
                        if (started) {
                            onMessage(remoteId, bytes);
                        } else if (early.length < 64) {
                            early.push([remoteId, bytes]);
                        }
                    },
                    () => {
                        if (controller !== current) {
                            return;
                        }
                        links.delete(remoteId);
                        if (started) {
                            onDisconnect(remoteId);
                        } else {
                            // The other browser can close RTC before its WebSocket leave reaches
                            // the directory. Preserve the remaining seats while it repacks.
                            send({ type: 'broken', matchId });
                        }
                    },
                );
                links.set(remoteId, transmit);
                onStatus('직접 연결 ' + links.size + '/3');
                if (links.size === 3) {
                    send({ type: 'ready', matchId });
                }
            } catch (error) {
                if (controller === current) {
                    // A departing peer can also interrupt negotiation while no channels are open.
                    if (error.message === 'WebRTC connection timeout') {
                        fail(new Error('직접 연결 시간이 초과됐습니다.'));
                    } else {
                        send({ type: 'broken', matchId });
                    }
                }
            }
        }
        socket.onopen = () => send({ type: 'join', version });
        socket.onclose = (event) => {
            if (!started && !closed) {
                fail(
                    new Error(event.code === 4008 ? '연결 제한 시간이 지났습니다.' : '매칭 서버 연결이 종료됐습니다.'),
                );
            }
        };
        socket.onmessage = (event) => {
            if (closed || started) {
                return;
            }
            let packet;
            try {
                packet = JSON.parse(event.data);
            } catch {
                fail(new Error('매칭 응답을 읽을 수 없습니다.'));
                return;
            }
            if (packet.type === 'waiting') {
                reset();
                onStatus('참가자 대기 ' + packet.count + '/4');
            } else if (packet.type === 'room') {
                reset();
                if (
                    !Array.isArray(packet.ids) ||
                    packet.ids.length !== 4 ||
                    new Set(packet.ids).size !== 4 ||
                    !packet.ids.includes(packet.id)
                ) {
                    fail(new Error('참가자 정보를 확인할 수 없습니다.'));
                    return;
                }
                room = packet;
                controller = new AbortController();
                onStatus('직접 연결 0/3');
                for (const id of room.ids) {
                    if (id !== room.id) {
                        link(id, room);
                    }
                }
            } else if (room && packet.matchId === room.matchId) {
                if (packet.type === 'signal') {
                    for (const listener of listeners) {
                        listener(packet);
                    }
                }
                if (packet.type === 'countdown') {
                    onStatus(packet.seconds + '초 후 출발');
                }
                if (packet.type === 'start' && links.size === 3) {
                    started = true;
                    const { id, ids, matchId } = room;
                    socket.close();
                    resolve({ id, ids, matchId, send: (to, bytes) => links.get(to)?.(bytes) ?? false, close });
                    queueMicrotask(() => {
                        for (const [from, bytes] of early) {
                            onMessage(from, bytes);
                        }
                        early.length = 0;
                    });
                }
            }
        };
    });
}
