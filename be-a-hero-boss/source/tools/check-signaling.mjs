// Signaling integration: version isolation, FIFO replacement, rekeying and server shutdown.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { connectMesh } from '../src/net/mesh.js';
import { createSignaling } from './signaling.mjs';

const server = createSignaling({ port: 0 });
const clients = [];
await once(server, 'listening');
const url = 'ws://127.0.0.1:' + server.address().port;
async function join(version = 'test') {
    const socket = new WebSocket(url);
    clients.push(socket);
    const events = [];
    socket.on('message', (raw) => events.push(JSON.parse(raw.toString())));
    await once(socket, 'open');
    const send = (packet) => socket.send(JSON.stringify(packet));
    send({ type: 'join', gameCode: 'comon', mode: 'default', version });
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
async function lineup(members) {
    const packets = await Promise.all(members.map((p) => p.read('waiting')));
    const { ticket } = packets[0];
    assert.ok(typeof ticket === 'string' && ticket.length);
    for (const [index, packet] of packets.entries()) {
        assert.deepEqual(packet, {
            type: 'waiting',
            count: members.length,
            leader: index === 0,
            ticket,
            capacity: 4,
            canFill: index === 0,
        });
    }
    return ticket;
}
async function invitations(members) {
    const invites = await Promise.all(members.map((p) => p.read('matched')));
    const { matchId, roomCode, namespace } = invites[0];
    assert.match(roomCode, /^\d{4}$/);
    assert.equal(namespace, 'comon:group:' + matchId);
    for (const [index, invite] of invites.entries()) {
        assert.deepEqual(invite, {
            type: 'matched',
            matchId,
            roomCode,
            namespace,
            playerCount: members.length,
            capacity: 4,
            countdownMs: 5000,
            role: index === 0 ? 'host' : 'join',
        });
    }
    return matchId;
}
async function accept(members, matchId) {
    for (const player of members) {
        player.send({ type: 'accept', matchId });
    }
    for (const player of members) {
        assert.equal((await player.read('start')).matchId, matchId);
        assert.ok(!player.events.some((e) => ['matched', 'room', 'signal', 'countdown'].includes(e.type)));
    }
}
async function fill(members, ticket) {
    members[0].send({ type: 'fill', ticket });
    members[0].send({ type: 'fill', ticket });
    return invitations(members);
}
async function checkFill(count) {
    const members = [];
    let ticket;
    for (let i = 0; i < count; i++) {
        members.push(await join('fill-' + count));
        const previous = ticket;
        ticket = await lineup(members);
        if (previous) {
            assert.notEqual(ticket, previous);
            members[0].send({ type: 'fill', ticket: previous });
            assert.equal((await members[0].read('waiting')).ticket, ticket);
            members[i].send({ type: 'fill', ticket, leader: true });
            assert.equal((await members[i].read('waiting')).leader, false);
        }
    }
    if (count === 1) {
        const [only] = members;
        only.send({ type: 'fill', ticket });
        assert.deepEqual(await only.read('solo'), { type: 'solo', ticket });
        assert.ok(!only.events.some((e) => ['room', 'countdown'].includes(e.type)));
        return;
    }
    await accept(members, await fill(members, ticket));
}
// Exercise the actual browser join packet, including the queue identity and solo response.
async function checkClient() {
    const observations = [];
    const link = await connectMesh({
        url,
        version: 'client-test',
        signal: AbortSignal.timeout(8000),
        onWaiting(party) {
            // The SDK isolates observer failures; assert the trace after it returns.
            observations.push(
                party && [party.count, party.capacity, party.leader, party.canFill, party.fill(), party.fill()],
            );
        },
    });
    assert.equal(link, null);
    assert.deepEqual(observations, [[1, 4, true, true, true, false], null]);
}
async function checkLeaderChange() {
    const members = [await join('handoff')];
    await lineup(members);
    members.push(await join('handoff'));
    await lineup(members);
    members.push(await join('handoff'));
    const old = await lineup(members);
    members.shift().socket.close();
    const promoted = await lineup(members);
    assert.notEqual(promoted, old);
    members.push(await join('handoff'));
    const ticket = await lineup(members);
    // A delayed click must not fill a different lineup with the same count.
    members[0].send({ type: 'fill', ticket: old });
    assert.equal((await members[0].read('waiting')).ticket, ticket);
    const first = await fill(members, ticket);
    members.shift().socket.close();
    const next = await lineup(members);
    assert.notEqual(next, ticket);
    const replacement = await fill(members, next);
    assert.notEqual(replacement, first);
    members[0].send({ type: 'accept', matchId: first });
    await accept(members, replacement);
}
try {
    const other = await join('other');
    const party = [await join(), await join(), await join(), await join()];
    const first = await invitations(party);
    party[0].send({ type: 'accept', matchId: first });
    party[0].events.length = 0;
    party.pop().socket.close();
    assert.equal((await party[0].read('waiting')).count, 3);
    party.push(await join());
    const replacement = await invitations(party);
    assert.notEqual(first, replacement);
    await Promise.all([
        accept(party, replacement),
        checkClient(),
        checkFill(1),
        checkFill(2),
        checkFill(3),
        checkLeaderChange(),
    ]);
    assert.ok(!other.events.some((e) => e.type === 'matched'));
    console.log('Matchmaking: solo, group invitations, version isolation, FIFO leadership and stale tickets passed.');
} finally {
    for (const client of clients) {
        client.terminate();
    }
    server.close();
}
