// Signaling integration: version isolation, FIFO replacement, rekeying and server shutdown.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createSignaling } from './signaling.mjs';

const server = createSignaling({ port: 0 });
const clients = [];
await once(server, 'listening');
async function join(version = 'test') {
    const socket = new WebSocket('ws://127.0.0.1:' + server.address().port);
    clients.push(socket);
    const events = [];
    socket.on('message', (raw) => events.push(JSON.parse(raw.toString())));
    await once(socket, 'open');
    const send = (packet) => socket.send(JSON.stringify(packet));
    send({ type: 'join', version });
    async function read(type) {
        while (!events.some((e) => e.type === type)) {
            await once(socket, 'message', { signal: AbortSignal.timeout(8000) });
        }
        return events.splice(
            events.findIndex((e) => e.type === type),
            1,
        )[0];
    }
    return { socket, send, read, events };
}
try {
    const other = await join('other');
    const party = [await join(), await join(), await join(), await join()];
    const rooms = await Promise.all(party.map((p) => p.read('room')));
    const ids = rooms.map((r) => r.id);
    const { matchId } = rooms[0];
    for (const room of rooms) {
        assert.equal(room.matchId, matchId);
        assert.deepEqual(room.ids, ids);
    }
    const message = { type: 'offer', description: { type: 'offer', sdp: 'v=0' } };
    party[0].send({ type: 'signal', matchId, from: 'forged', to: ids[1], message });
    assert.deepEqual(await party[1].read('signal'), { type: 'signal', from: ids[0], to: ids[1], matchId, message });
    for (const p of party) {
        p.send({ type: 'ready', matchId });
    }
    assert.equal((await party[0].read('countdown')).seconds, 5);
    party[0].events.length = 0;
    party.pop().socket.close();
    assert.equal((await party[0].read('waiting')).count, 3);
    party.push(await join());
    const next = await Promise.all(party.map((p) => p.read('room')));
    assert.notEqual(next[0].matchId, matchId);
    assert.deepEqual(next[0].ids.slice(0, 3), ids.slice(0, 3));
    party[0].send({ type: 'signal', matchId, from: ids[0], to: ids[1], message });
    for (const p of party) {
        p.send({ type: 'ready', matchId: next[0].matchId });
    }
    for (const p of party) {
        assert.equal((await p.read('start')).matchId, next[0].matchId);
    }
    assert.equal(
        party[1].events.some((p) => p.type === 'signal'),
        false,
    );
    assert.equal(
        other.events.some((p) => p.type === 'room'),
        false,
    );
    assert.equal(
        party[0].events.some((p) => p.type === 'start'),
        false,
    );
    console.log(
        'Signaling: version isolation, authenticated routing, stale signal rejection, replacement and countdown passed.',
    );
} finally {
    for (const client of clients) {
        client.terminate();
    }
    server.close();
}
