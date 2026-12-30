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
async function lineup(members) {
    const packets = await Promise.all(members.map((p) => p.read('waiting')));
    const { ticket } = packets[0];
    assert.ok(typeof ticket === 'string' && ticket.length);
    for (const [index, packet] of packets.entries()) {
        assert.deepEqual(packet, { type: 'waiting', count: members.length, leader: index === 0, ticket });
    }
    return ticket;
}
async function fill(members, ticket) {
    const packet = { type: 'fill', ticket };
    members[0].send(packet);
    members[0].send(packet);
    const rooms = await Promise.all(members.map((p) => p.read('room')));
    const { matchId, ids } = rooms[0];
    assert.equal(ids.length, 4);
    assert.equal(new Set(ids).size, 4);
    assert.deepEqual(
        ids.slice(0, members.length),
        rooms.map((room) => room.id),
    );
    for (const room of rooms) {
        assert.equal(room.humanCount, members.length);
        assert.equal(room.matchId, matchId);
        assert.deepEqual(room.ids, ids);
    }
    for (const p of members) {
        p.send({ type: 'ready', matchId });
    }
    for (const p of members) {
        const countdown = await p.read('countdown');
        assert.deepEqual(countdown, { type: 'countdown', matchId, seconds: 5 });
        assert.ok(!p.events.some((e) => e.type === 'room'));
    }
    return rooms;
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
    const rooms = await fill(members, ticket);
    for (const member of members) {
        assert.equal((await member.read('start')).matchId, rooms[0].matchId);
    }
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
    const rooms = await fill(members, ticket);
    members.shift().socket.close();
    const next = await lineup(members);
    assert.notEqual(next, ticket);
    const replacement = await fill(members, next);
    assert.notEqual(replacement[0].matchId, rooms[0].matchId);
    assert.deepEqual(replacement[0].ids.slice(0, 2), rooms[0].ids.slice(1, 3));
    for (const member of members) {
        assert.equal((await member.read('start')).matchId, replacement[0].matchId);
    }
}
try {
    const other = await join('other');
    const party = [await join(), await join(), await join(), await join()];
    const rooms = await Promise.all(party.map((p) => p.read('room')));
    const ids = rooms.map((r) => r.id);
    const { matchId } = rooms[0];
    for (const room of rooms) {
        assert.equal(room.humanCount, 4);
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
    await Promise.all([
        ...party.map(async (p) => assert.equal((await p.read('start')).matchId, next[0].matchId)),
        checkFill(1),
        checkFill(2),
        checkFill(3),
        checkLeaderChange(),
    ]);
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
        'Signaling: version isolation, routing, FIFO leadership, stale fill rejection, 1–4 humans and countdown passed.',
    );
} finally {
    for (const client of clients) {
        client.terminate();
    }
    server.close();
}
