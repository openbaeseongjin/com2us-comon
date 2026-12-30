// The development server runs the same group matchmaker as the public Worker.
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createGroupMatchmaker } from '../vendor/gamekit/game-server.js';

export function createSignaling({ host = '127.0.0.1', port = 5190, acceptMs = 5000 } = {}) {
    const matchmaker = createGroupMatchmaker({
        profiles: [
            { gameCode: 'comon', mode: 'default', capacity: 4, minHumans: 1, allowBotFill: true, countdownMs: 5000 },
        ],
        acceptMs,
    });
    const server = new WebSocketServer({ host, port, maxPayload: 65536, perMessageDeflate: false });
    server.on('connection', (socket) => {
        socket.on('error', () => socket.terminate());
        matchmaker.connect(socket);
    });
    server.once('close', () => matchmaker.close());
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
