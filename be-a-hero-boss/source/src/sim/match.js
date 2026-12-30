import { combatGear, matchesGear, neutralField } from './world.js';
import { UNARMED, gearStats, ownsWeapon } from './gear.js';
import { createContent, gameContent } from './content.js';
import { createAuthoritativeSession } from '../../vendor/gamekit/game-server.js';
import { STEP_MS } from './frame.js';
import { createParticipant } from './participant.js';
import { joinShadow, returnShadow, shadowInput, shadowBlock } from './shadows.js';
import { hashBytes, statelessRandom } from '../../vendor/gamekit/deterministic.js';

const noop = () => {};
const silent = { emit: noop, publish: noop, emitFrameBoundary: noop };
const number = (v) => Number.isFinite(v) && Math.abs(v) <= 1.001;
const flags = ['attackPressed', 'heavyPressed', 'heavyHeld', 'parryPressed', 'dodge', 'jump', 'aimBoss'];
function valid(action) {
    if (!action || typeof action !== 'object') {
        return false;
    }
    switch (action.type) {
        case 'shadow':
            return (
                Number.isSafeInteger(action.challengeId) &&
                action.challengeId > 0 &&
                (action.intent === 'join' ||
                    action.intent === 'leave' ||
                    (action.intent === 'control' && valid({ type: 'input', value: action.value })))
            );
        case 'move':
            return number(action.x) && number(action.y);
        case 'challenge':
        case 'respawn':
            return true;
        case 'weapon':
            return Number.isInteger(action.weapon) && action.weapon >= 0 && action.weapon <= UNARMED;
        case 'variant':
            return Number.isInteger(action.n) && action.n >= 1 && action.n <= 3;
        case 'input': {
            const v = action.value;
            return (
                !!v &&
                typeof v === 'object' &&
                !Array.isArray(v) &&
                Object.keys(v).every((k) => {
                    if (k === 'heading') {
                        return Number.isFinite(v[k]);
                    }
                    if (k === 'moveX' || k === 'moveY') {
                        return number(v[k]);
                    }
                    return flags.includes(k) && typeof v[k] === 'boolean';
                })
            );
        }
        default:
            return false;
    }
}

// The only world clock. Participants have no timers or knowledge of who drives a seat.
export function createMatch({ matchId, ids, output = () => silent, clockMs = 0, latency = false }) {
    if (
        !matchId ||
        ids.length !== 4 ||
        new Set(ids).size !== 4 ||
        ids.some((id) => typeof id !== 'string' || !id.trim())
    ) {
        throw new Error('Four unique seats required');
    }
    const features = createContent(gameContent, ids);
    const accepts = (action) => valid(action) || features.valid(action);
    const slots = new Map();
    const drawSeed = hashBytes(new TextEncoder().encode(matchId));
    let final, finalSummary, finalCheckpoint;
    let tick = 0,
        winner = null,
        challenge = null,
        serial = 0,
        closed = false;
    const adventurer = (id) => features.get('world').players.find((p) => p.id === id);
    const arena = () => (challenge ? slots.get(challenge.playerId).actor.arena : null);
    const arenaView = () => (challenge ? structuredClone(arena()) : null);
    function endChallenge() {
        const current = arena();
        for (const shadow of current.shadows) {
            returnShadow(features.get('world'), slots.get(shadow.id), current, tick);
        }
        challenge = null;
    }
    function projected() {
        const world = features.get('world');
        const players = [];
        for (const [index, id] of ids.entries()) {
            const at = slots.get(id).actor.location;
            const player = adventurer(id);
            if (at && player.place === 'village') {
                players.push({ ...at, id, seat: index + 1, weapon: player.weapon });
            }
        }
        const contender = winner ?? challenge;
        return {
            world: structuredClone(world),
            players,
            progress: contender ? slots.get(contender.playerId).actor.progress : null,
            arena: arenaView(),
        };
    }
    const summary = () => ({
        matchId,
        tick,
        winner: winner && { ...winner },
        challenge: challenge && { ...challenge },
        seats: Array.from(slots.values(), ({ id, lifeId, actor }) => ({
            id,
            lifeId,
            state: actor.state === 'title' ? adventurer(id).place : actor.state,
        })),
    });
    function begin(slot) {
        const p = adventurer(slot.id);
        if (challenge || slot.actor.state !== 'title' || winner || p.place !== 'village') {
            return false;
        }
        challenge = { id: ++serial, playerId: slot.id };
        slot.actor.command({ type: 'walk', id: slot.walkId });
        p.place = 'castle';
        slot.actor.command({ type: 'start', gear: combatGear(p, slot, tick) });
        slot.actor.arena.challengeId = challenge.id;
        slot.actor.arena.offerings = { ...features.get('world').offerings };
        slot.actor.arena.lootSeed = statelessRandom(drawSeed, challenge.id);
        features.get('world').lastLoot = null;
        return true;
    }
    function leaveBattle(slot) {
        const p = adventurer(slot.id);
        if (!p.region) {
            p.place = 'village';
        }
        slot.epoch++;
        if (challenge?.playerId === slot.id) {
            endChallenge();
        }
        if (slot.actor.state === 'dead') {
            slot.lifeId++;
        }
        slot.actor.command({ type: 'leave' });
    }
    function village(slot) {
        if (slot.actor.state === 'dead') {
            leaveBattle(slot);
        }
        const at = slot.actor.location;
        slot.actor.command({
            type: 'walk',
            scene: 'village',
            id: slot.walkId,
            graves: slot.graves,
            at: at?.x !== undefined ? at : undefined,
        });
    }
    function apply(slot, action, requests, summons) {
        const actor = slot.actor;
        const p = adventurer(slot.id);
        if (action.type === 'shadow') {
            if (action.challengeId !== challenge?.id || slot.id === challenge.playerId) {
                return;
            }
            const current = arena();
            if (action.intent === 'join' && actor.state === 'title' && !shadowBlock(features.get('world'), p, tick)) {
                summons.set(slot, p.place);
            } else if (p.place === 'shadow') {
                if (action.intent === 'leave') {
                    returnShadow(features.get('world'), slot, current, tick);
                } else if (action.intent === 'control') {
                    shadowInput(
                        current.shadows.find((s) => s.id === slot.id),
                        action.value,
                        tick,
                    );
                }
            }
            return;
        }
        if (p.place === 'shadow') {
            return;
        }
        if (p.place === 'field' && ['input', 'weapon', 'variant'].includes(action.type)) {
            features.collect(slot.id, action, 'world');
            return;
        }
        switch (action.type) {
            case 'challenge':
                if (actor.state === 'title' && p.place === 'village') {
                    requests.add(slot);
                }
                break;
            case 'respawn':
                if (actor.state === 'dead') {
                    village(slot);
                }
                break;
            case 'move':
                if (actor.state === 'title' && p.place === 'village') {
                    p.blockTravel = !!action.blockTravel;
                    p.lockBoss = !!action.lockBoss;
                    actor.command({ type: 'walk', id: slot.walkId, move: { x: action.x, y: action.y } });
                }
                break;
            case 'weapon':
                if (!ownsWeapon(p, action.weapon) || p.pending) {
                    break;
                }
                if (actor.state === 'title' && p.place === 'village') {
                    p.weapon = action.weapon;
                } else if (actor.state === 'playing') {
                    actor.command({ type: 'weapon', weapon: action.weapon, power: gearStats(p, action.weapon).power });
                    p.weapon = actor.weapon;
                }
                break;
            case 'variant':
            case 'input':
                if (actor.state === 'playing') {
                    actor.command(action);
                }
                break;
            default:
                features.collect(slot.id, action);
        }
    }
    function resolve(slot) {
        if (slot.actor.state === 'won' && !winner) {
            winner = { playerId: slot.id, lifeId: slot.lifeId, tick };
        }
        if (challenge?.playerId === slot.id && (slot.actor.state === 'dead' || slot.actor.state === 'won')) {
            endChallenge();
        }
    }
    const world = {
        join(id) {
            const sink = output(id) ?? silent;
            const critSeed = statelessRandom(drawSeed, ids.indexOf(id) + 1);
            const slot = {
                sink,
                id,
                critSeed,
                lifeId: 1,
                walkId: 0,
                graves: 0,
                events: [],
                pending: [],
                ackSeq: -1,
                epoch: 0,
            };
            slot.actor = createParticipant(
                {
                    publish: (write) => sink.publish(write),
                    emitFrameBoundary: (event) => sink.emitFrameBoundary(event),
                    emit(event) {
                        if (event.type === 'battle') {
                            slot.events.push(...structuredClone(event.events));
                        }
                        if (event.type !== 'walk' || slot.walkId !== 0) {
                            sink.emit(event);
                        }
                    },
                },
                { latency, clockMs },
            );
            slots.set(id, slot);
            village(slot);
        },
        tick(inputs) {
            tick++;
            const requests = new Set();
            const summons = new Map();
            const current = arena();
            const paused = challenge && slots.get(challenge.playerId).actor.state === 'paused';
            for (const s of current?.shadows ?? []) {
                if (paused) {
                    s.spawnUntil++;
                    s.endTick++;
                    s.input = {};
                }
                s.spawning = tick < s.spawnUntil;
                if (tick >= s.endTick) {
                    returnShadow(features.get('world'), slots.get(s.id), current, tick);
                } else if (tick - s.lastInput > 10 || inputs.get(s.id).expired) {
                    s.input = {};
                }
            }
            for (const [id, slot] of slots) {
                slot.events = [];
                const inbox = inputs.get(id);
                if (inbox.expired) {
                    slot.actor.neutral();
                }
                for (const { lifeId, action, epoch } of inbox.queue) {
                    if (epoch === slot.epoch && lifeId === slot.lifeId) {
                        apply(slot, action, requests, summons);
                    }
                }
                slot.ackSeq = slot.pending.at(-1)?.seq ?? slot.ackSeq;
                slot.pending.length = 0;
            }
            for (const slot of slots.values()) {
                slot.actor.tick(STEP_MS, clockMs);
                resolve(slot);
            }
            const emit = (event) => {
                for (const slot of slots.values()) {
                    slot.events.push(structuredClone(event));
                    slot.sink.emit({ type: 'content', events: [structuredClone(event)] });
                }
            };
            features.tick(tick, STEP_MS, emit, slots, (slot) => requests.add(slot));
            if (challenge && !paused) {
                for (const s of current.shadows) {
                    if (s.hp <= 0) {
                        returnShadow(features.get('world'), slots.get(s.id), current, tick);
                    }
                }
                for (const [slot, origin] of summons) {
                    if (adventurer(slot.id).place === origin) {
                        joinShadow(features.get('world'), slot, current, tick, challenge.id);
                    }
                }
            }
            if (requests.size && !winner) {
                // Stable seat order regardless of input source, packet order or repeated requests.
                const candidates = [...slots.values()].filter(
                    (slot) => requests.has(slot) && adventurer(slot.id).place === 'village',
                );
                let selected = candidates[0];
                if (!challenge && candidates.length > 1) {
                    const draw = statelessRandom(drawSeed, tick) / 2 ** 32;
                    selected = candidates[Math.floor(draw * candidates.length)];
                }
                const admitted = selected && begin(selected);
                for (const slot of candidates) {
                    emit({ type: admitted && slot === selected ? 'world-boss' : 'world-busy', id: slot.id });
                }
            }
        },
        snapshot(id) {
            const slot = slots.get(id);
            return {
                ...summary(),
                content: features.save(),
                id,
                lifeId: slot.lifeId,
                ...slot.actor.snapshot(),
                arena: arenaView(),
                events: structuredClone(slot.events),
            };
        },
        dispose() {
            for (const slot of slots.values()) {
                slot.actor.dispose();
            }
            slots.clear();
        },
    };
    function seal() {
        if (winner && !final) {
            finalSummary = summary();
            finalCheckpoint = save();
            final = new Map(ids.map((id) => [id, session.snapshot(id)]));
        }
    }
    // GameKit owns sequence checks and input expiry. Restore its cursor by
    // acknowledging the saved prefix in a no-op world, then requeue the tail.
    function openSession(ingress) {
        let restoring = !!ingress;
        const kit = createAuthoritativeSession({
            world: {
                join(id) {
                    if (!restoring) {
                        world.join(id);
                    }
                },
                tick(inputs) {
                    if (!restoring) {
                        world.tick(inputs);
                    }
                },
                snapshot: world.snapshot,
                dispose() {},
            },
            createInput: () => ({ queue: [], expired: false }),
            mergeInput(inbox, packet) {
                if (packet) {
                    inbox.queue.push(packet);
                }
                inbox.expired = false;
            },
            consumeInput(inbox) {
                inbox.queue.length = 0;
                inbox.expired = false;
            },
            resetInput(inbox) {
                inbox.queue.length = 0;
                inbox.expired = true;
            },
        });
        for (const [i, id] of ids.entries()) {
            const cursor = ingress?.[i];
            const time = (cursor?.lastTick ?? 0) * STEP_MS;
            kit.join(id, time);
            if (cursor && cursor.ackSeq >= 0) {
                kit.receive(id, cursor.ackSeq, null, time);
            }
        }
        if (restoring) {
            kit.step(tick * STEP_MS);
            restoring = false;
            for (const [i, id] of ids.entries()) {
                const { pending, lastTick } = ingress[i];
                for (const packet of pending) {
                    kit.receive(id, packet.seq, packet, lastTick * STEP_MS);
                }
            }
        }
        return kit;
    }
    let session = openSession();
    function save() {
        if (closed) {
            throw new Error('Closed match');
        }
        // A victory animation can keep advancing locally after the last authoritative tick.
        if (finalCheckpoint) {
            return structuredClone(finalCheckpoint);
        }
        return {
            matchId,
            tick,
            serial,
            challenge: challenge && { ...challenge },
            winner: winner && { ...winner },
            content: features.checkpoint(),
            slots: Array.from(slots.values(), ({ id, lifeId, walkId, graves, epoch, events, actor }) => ({
                id,
                lifeId,
                walkId,
                graves,
                epoch,
                events: structuredClone(events),
                actor: actor.save(),
            })),
            ingress: Array.from(slots.values(), ({ id, ackSeq, pending }) => ({
                ackSeq,
                lastTick: session.lastReceivedAt(id) / STEP_MS,
                pending: pending.map(({ seq, lifeId, epoch, action }) => {
                    const clean = structuredClone(action);
                    delete clean.trace;
                    return { seq, lifeId, epoch, action: clean };
                }),
            })),
        };
    }
    // Validate the session envelope, not the shape of weapon or encounter rules.
    function validate(saved) {
        const counter = (n) => Number.isSafeInteger(n) && n >= 0;
        if (
            closed ||
            saved?.matchId !== matchId ||
            !features.validate(saved.content) ||
            !counter(saved.tick) ||
            !counter(saved.serial) ||
            !Array.isArray(saved.slots) ||
            saved.slots.length !== ids.length ||
            !Array.isArray(saved.ingress) ||
            saved.ingress.length !== ids.length
        ) {
            return false;
        }
        if (saved.winner && (!ids.includes(saved.winner.playerId) || saved.winner.tick !== saved.tick)) {
            return false;
        }
        if (
            saved.challenge &&
            (!ids.includes(saved.challenge.playerId) || saved.challenge.id !== saved.serial || !saved.serial)
        ) {
            return false;
        }
        // A hidden body and its controlled shadow must restore as a pair.
        const visitors = saved.content.world.players.filter((p) => p.place === 'shadow');
        const fight = saved.challenge && saved.slots[ids.indexOf(saved.challenge.playerId)]?.actor?.battle;
        if (saved.challenge) {
            const rows = fight?.contributions;
            if (
                !Array.isArray(rows) ||
                rows.length > ids.length - 1 ||
                fight.challengeId !== saved.challenge.id ||
                Object.entries(saved.content.world.offerings).some(
                    ([slot, item]) => fight.offerings?.[slot] !== item,
                ) ||
                fight.lootSeed !== statelessRandom(drawSeed, fight.challengeId) ||
                !rows.every(
                    (row, i) =>
                        row &&
                        row.id !== saved.challenge.playerId &&
                        ids.includes(row.id) &&
                        saved.slots[ids.indexOf(row.id)]?.lifeId === row.lifeId &&
                        rows.findIndex((other) => other.id === row.id) === i &&
                        counter(row.hits) &&
                        row.hits > 0 &&
                        counter(row.damage) &&
                        row.damage >= row.hits,
                )
            ) {
                return false;
            }
        }
        const shadows = saved.challenge ? fight?.shadows : [];
        if (
            !Array.isArray(shadows) ||
            shadows.length !== visitors.length ||
            shadows.length > 3 ||
            !visitors.every(
                (p) =>
                    p.id !== saved.challenge.playerId &&
                    p.lastShadowId === saved.challenge.id &&
                    shadows.some(
                        (s) =>
                            s?.id === p.id &&
                            s.seat === ids.indexOf(p.id) &&
                            s.lifeId === saved.slots[s.seat]?.lifeId &&
                            s.shadow === true &&
                            counter(s.spawnUntil) &&
                            counter(s.endTick) &&
                            s.endTick > saved.tick &&
                            s.spawning === s.spawnUntil > saved.tick &&
                            counter(s.hits) &&
                            counter(s.damageDealt) &&
                            s.hp > 0 &&
                            Number.isFinite(s.x) &&
                            Number.isFinite(s.y) &&
                            valid({ type: 'input', value: s.input }),
                    ),
            )
        ) {
            return false;
        }
        return ids.every((id, i) => {
            const seat = saved.slots[i],
                cursor = saved.ingress[i];
            if (
                seat?.id !== id ||
                !counter(seat.lifeId) ||
                !counter(seat.epoch) ||
                !seat.actor?.battle ||
                !Array.isArray(seat.events) ||
                !Number.isSafeInteger(cursor?.ackSeq) ||
                cursor.ackSeq < -1 ||
                !counter(cursor.lastTick) ||
                cursor.lastTick > saved.tick ||
                !Array.isArray(cursor.pending) ||
                cursor.pending.length > 64
            ) {
                return false;
            }
            const physics = seat.actor.physics;
            const p = saved.content.world.players[i];
            if (
                p.place === 'castle' &&
                (seat.actor.selection !== p.weapon || !matchesGear(p, seat.actor.battle.hero))
            ) {
                return false;
            }
            if (physics && (!(physics.bytes instanceof Uint8Array) || !physics.bytes.length)) {
                return false;
            }
            let lastSeq = cursor.ackSeq;
            for (const packet of cursor.pending) {
                if (!counter(packet?.seq) || packet.seq <= lastSeq || !accepts(packet.action)) {
                    return false;
                }
                lastSeq = packet.seq;
            }
            return true;
        });
    }
    function load(saved) {
        if (!validate(saved)) {
            throw new Error('Invalid checkpoint or mismatched roster');
        }
        features.load(saved.content);
        const ingress = structuredClone(saved.ingress);
        tick = saved.tick;
        clockMs = tick * STEP_MS;
        serial = saved.serial;
        winner = saved.winner && { ...saved.winner };
        challenge = saved.challenge && { ...saved.challenge };
        final = finalSummary = finalCheckpoint = undefined;
        for (const [i, s] of saved.slots.entries()) {
            const slot = slots.get(s.id);
            const { lifeId, walkId, graves, epoch } = s;
            Object.assign(slot, {
                lifeId,
                walkId,
                graves,
                epoch,
                events: structuredClone(s.events),
                pending: ingress[i].pending,
                ackSeq: ingress[i].ackSeq,
            });
            slot.actor.load(s.actor, tick, clockMs);
        }
        session.dispose();
        session = openSession(ingress);
        seal();
    }
    function receive(id, packet) {
        const slot = slots.get(id);
        if (
            closed ||
            winner ||
            !slot ||
            slot.pending.length >= 64 ||
            packet?.matchId !== matchId ||
            packet.lifeId !== slot.lifeId ||
            !accepts(packet.action)
        ) {
            return false;
        }
        const incoming = {
            seq: packet.seq,
            lifeId: packet.lifeId,
            action: structuredClone(packet.action),
            epoch: slot.epoch,
        };
        if (!session.receive(id, packet.seq, incoming, tick * STEP_MS)) {
            return false;
        }
        slot.pending.push(incoming);
        return true;
    }
    function step(sampleTimeMs = clockMs + STEP_MS) {
        if (closed || winner) {
            return;
        }
        clockMs = sampleTimeMs;
        session.step((tick + 1) * STEP_MS);
        seal();
    }
    function stepInputs(actionsById, sampleTimeMs) {
        if (closed || winner) {
            return;
        }
        for (const [id, slot] of slots) {
            const actions = actionsById.get(id);
            if (!actions) {
                continue;
            }
            if (!Array.isArray(actions)) {
                throw new TypeError('Expected action array');
            }
            for (const action of actions) {
                const seq = (slot.pending.at(-1)?.seq ?? slot.ackSeq) + 1;
                receive(id, { matchId, lifeId: slot.lifeId, seq, action });
            }
        }
        step(sampleTimeMs);
    }
    return {
        save,
        load,
        validate,
        receive,
        step,
        stepInputs,
        accepts,
        presentPeer(id, now) {
            slots.get(id).actor.presentPeer(now);
        },
        get tick() {
            return tick;
        },
        get ended() {
            return !!winner;
        },
        state(id) {
            return slots.get(id)?.actor.state;
        },
        life(id) {
            return slots.get(id)?.lifeId;
        },
        neutral(id) {
            const slot = slots.get(id);
            slot.epoch++;
            neutralField(adventurer(id));
            const s = arena()?.shadows.find((shadow) => shadow.id === id);
            if (s) {
                s.input = {};
            }
            slot.actor.neutral();
        },
        summary: (includeView = true) => ({
            ...(final ? structuredClone(finalSummary) : summary()),
            ...(includeView ? projected() : {}),
        }),
        snapshot: (id) => (closed ? null : final ? structuredClone(final.get(id) ?? null) : session.snapshot(id)),
        // Only the trusted host may drive scene transitions, presentation or test fixtures.
        // These operations never enter the participant packet decoder.
        host(id, message) {
            const slot = slots.get(id);
            const actor = slot.actor;
            if (adventurer(id).place === 'shadow') {
                return;
            }
            switch (message.type) {
                case 'walk':
                    if (message.scene === 'village') {
                        slot.walkId = message.id;
                        slot.graves = message.graves;
                        village(slot);
                    } else {
                        actor.command(message);
                    }
                    break;
                case 'start':
                    if (!challenge) {
                        begin(slot);
                    }
                    break;
                case 'confirm':
                    if (actor.state === 'title') {
                        begin(slot);
                    } else {
                        actor.command(message);
                    }
                    break;
                case 'leave':
                    leaveBattle(slot);
                    break;
                case 'pause':
                    slot.epoch++;
                    actor.neutral();
                    actor.command(message);
                    break;
                case 'arrange':
                case 'clear':
                    actor.command(message);
                    resolve(slot);
                    seal();
                    break;
                default:
                    throw new Error('Unknown host control ' + message.type);
            }
        },
        present(id, now, reset = false) {
            const actor = slots.get(id).actor;
            if (winner && winner.playerId === id) {
                actor.tick(STEP_MS, now);
            }
            if (reset) {
                actor.syncClock(now);
            }
            actor.publish();
        },
        close() {
            if (!closed) {
                closed = true;
                session.dispose();
                features.dispose();
                world.dispose();
            }
        },
    };
}
