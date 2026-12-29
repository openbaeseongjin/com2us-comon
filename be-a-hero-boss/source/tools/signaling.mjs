// Signaling ends at admission. No input, world snapshots or tick confirmation cross this socket.
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { createLobby } from '../src/session/roster.js';

const send = (socket, packet) => {
    if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(packet));
    }
};

function validSignal(message) {
    if (message?.type === 'ice') {
        return (
            Array.isArray(message.candidates) &&
            message.candidates.length <= 128 &&
            message.candidates.every((c) => typeof c?.candidate === 'string')
        );
    }
    return (
        ['offer', 'answer'].includes(message?.type) &&
        message.description?.type === message.type &&
        typeof message.description.sdp === 'string'
    );
}

export function createSignaling({ host = '127.0.0.1', port = 5190, loadTimeoutMs = 30000 } = {}) {
    const server = new WebSocketServer({ host, port, maxPayload: 65536, perMessageDeflate: false });
    const waiting = new Set();
    const groups = new Set();
    function broadcast(group, packet) {
        for (const socket of group.members) {
            send(socket, packet);
        }
    }
    function repack() {
        const versions = new Map();
        for (const socket of waiting) {
            if (socket.group || socket.readyState !== WebSocket.OPEN) {
                continue;
            }
            if (!versions.has(socket.version)) {
                versions.set(socket.version, []);
            }
            versions.get(socket.version).push(socket);
        }
        for (const queue of versions.values()) {
            for (let i = 0; i < queue.length; i += 4) {
                const members = queue.slice(i, i + 4);
                if (members.length !== 4) {
                    for (const socket of members) {
                        send(socket, { type: 'waiting', count: members.length });
                    }
                    continue;
                }
                // Start a fresh loading deadline only when all four seats have been found.
                const lobby = createLobby({ loadTimeoutMs, reconnectMs: 1 });
                const matchId = randomUUID();
                const ids = members.map((s) => s.id);
                const group = { members, matchId, lobby, now: Math.floor(performance.now()), seconds: null };
                groups.add(group);
                for (const socket of members) {
                    socket.group = group;
                    lobby.join(socket.id);
                    send(socket, { type: 'room', id: socket.id, ids, matchId });
                }
            }
        }
    }
    function release(group) {
        groups.delete(group);
        for (const member of group.members) {
            member.group = null;
        }
    }
    function leave(socket) {
        if (!waiting.delete(socket)) {
            return;
        }
        const group = socket.group;
        if (group) {
            release(group);
        }
        repack();
    }
    function update(group) {
        const now = Math.floor(performance.now());
        const [started] = group.lobby.advance(now - group.now);
        group.now = now;
        if (started) {
            groups.delete(group);
            for (const socket of group.members) {
                waiting.delete(socket);
                socket.group = null;
                send(socket, { type: 'start', matchId: group.matchId });
                socket.close(1000);
            }
            return;
        }
        const [room] = group.lobby.snapshot().waiting;
        if (room?.ids.length !== 4) {
            groups.delete(group);
            for (const socket of group.members) {
                socket.group = null;
                if (!room?.ids.includes(socket.id)) {
                    waiting.delete(socket);
                    socket.close(4008, 'loading timeout');
                }
            }
            repack();
            return;
        }
        if (room.remainingMs != null) {
            const seconds = Math.ceil(room.remainingMs / 1000);
            if (seconds !== group.seconds) {
                group.seconds = seconds;
                broadcast(group, { type: 'countdown', seconds, matchId: group.matchId });
            }
        }
    }
    const timer = setInterval(() => {
        for (const group of [...groups]) {
            update(group);
        }
    }, 50);
    server.on('close', () => clearInterval(timer));
    server.on('connection', (socket) => {
        const admission = setTimeout(() => socket.close(4008, 'join timeout'), 8000);
        socket.id = randomUUID();
        socket.attempts = 0;
        socket.on('error', () => socket.terminate());
        socket.on('close', () => {
            clearTimeout(admission);
            leave(socket);
        });
        socket.on('message', (data, binary) => {
            let packet;
            try {
                if (!binary) {
                    packet = JSON.parse(data.toString());
                }
            } catch {
                socket.close(4002);
                return;
            }
            if (!socket.version) {
                if (
                    packet?.type !== 'join' ||
                    typeof packet.version !== 'string' ||
                    !packet.version.length ||
                    packet.version.length > 128
                ) {
                    socket.close(4002);
                    return;
                }
                clearTimeout(admission);
                socket.version = packet.version;
                waiting.add(socket);
                repack();
                return;
            }
            const group = socket.group;
            if (!group || packet?.matchId !== group.matchId) {
                return;
            }
            if (packet.type === 'broken') {
                release(group);
                // Rate-limit new offers if a peer cannot establish a direct route.
                if (++socket.attempts > 2) {
                    waiting.delete(socket);
                    socket.close(4008, 'connection failed');
                }
                repack();
                return;
            }
            if (packet.type === 'ready') {
                // Synchronize wall time before arming the five-second timer.
                update(group);
                if (socket.group === group) {
                    group.lobby.ready(socket.id);
                }
                return;
            }
            if (packet.type !== 'signal' || !validSignal(packet.message)) {
                socket.close(4002);
                return;
            }
            const target = group.members.find((peer) => peer.id === packet.to && peer !== socket);
            if (target) {
                send(target, {
                    type: 'signal',
                    matchId: group.matchId,
                    from: socket.id,
                    to: target.id,
                    message: packet.message,
                });
            }
        });
    });
    return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { values } = parseArgs({
        options: { host: { type: 'string', default: '127.0.0.1' }, port: { type: 'string', default: '5190' } },
    });
    const server = createSignaling({ host: values.host, port: Number(values.port) });
    server.once('listening', () =>
        console.log('BE A HERO signaling ws://' + values.host + ':' + server.address().port),
    );
}
