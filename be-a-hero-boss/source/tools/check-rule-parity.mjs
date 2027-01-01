import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';

// Load the exact same modules in two fresh processes. Change just the production
// damage rule in memory, without changing network code or files on disk.
const oneHit = process.argv.includes('--one-hit');
if (oneHit) {
    const core = new URL('../src/sim/core.js', import.meta.url).href;
    registerHooks({
        load(url, context, nextLoad) {
            const module = nextLoad(url, context);
            if (url !== core) {
                return module;
            }
            const text = Buffer.from(module.source).toString('utf8');
            const source = text.replace(
                'const damage = M.min(baseDamage * (critical ? 2 : 1) * (burst ? 2 : 1), boss.hp);',
                'const damage = boss.hp;',
            );
            assert.notEqual(source, text, 'Update the isolated damage mutation for the new rule definition');
            return { ...module, source };
        },
    });
}

const { createSessionHost } = await import('../src/session/inputs.js');
const { soloSeats } = await import('../src/session/roster.js');
const { createReplicaWorld } = await import('../src/session/replica.js');
const { createPeerSync } = await import('../src/net/rollback.js');
const { STEP_MS } = await import('../src/sim/frame.js');

const { atCastleGate } = await import('./fixtures/castle.mjs');
const matchId = 'rule-parity';
const seats = soloSeats('A');
const ids = seats.map((seat) => seat.id);
const [attacker] = ids;

let swung = false;
function intent(seat) {
    if (seat !== 0) {
        return { type: 'move', x: seat === 1 ? 1 : 0, y: seat === 2 ? -1 : 0 };
    }
    // Follow the visible boss instead of assuming the opening walk is due south.
    // One punch only. The same confirmed commands are replayed in the solo run.
    const view = peers.get(attacker).view();
    const value = { aimBoss: true, moveX: 0, moveY: 0 };
    if (view.state === 'playing' && !swung) {
        const { hero, boss } = view.battle;
        const dx = boss.x - hero.x,
            dy = boss.y - hero.y,
            distance = Math.hypot(dx, dy);
        if (distance <= hero.radius + boss.radius + 4) {
            value.attackPressed = true;
            swung = true;
        } else {
            value.moveX = dx / distance;
            value.moveY = dy / distance;
        }
    }
    return { type: 'input', value };
}

let frame = 0;
const wire = [];
const peers = new Map();

function peer(id) {
    const events = [];
    let committing = false;
    const world = createReplicaWorld({
        id,
        ids,
        matchId,
        onEvent(event) {
            assert.ok(committing, 'Speculative event leaked before confirmation');
            events.push(...event.events);
        },
    });
    atCastleGate(world, [attacker], 0);
    const history = new Map();
    let confirmed = 0;
    const sync = createPeerSync({
        id,
        ids,
        matchId,
        version: 'parity',
        onStatus() {},
        onInvalid: assert.fail,
        send(to, bytes) {
            // Preserve order on each link. The challenger's inputs arrive two ticks late.
            wire.push({ from: id, to, bytes: bytes.slice(), due: frame + (id === attacker ? 2 : 1) });
            return true;
        },
        world: {
            ...world,
            step(inputs, tick, active) {
                world.step(inputs, tick, active);
                if (tick > confirmed) {
                    history.set(tick, {
                        inputs: structuredClone(inputs),
                        states: ids.map((key) => world.snapshot(key)),
                    });
                }
            },
            confirm(tick) {
                committing = true;
                world.confirm(tick);
                committing = false;
                confirmed = Math.max(confirmed, tick);
            },
        },
    });
    return {
        sync,
        view: () => world.snapshot(id),
        history,
        events,
        get confirmed() {
            return confirmed;
        },
        close() {
            sync.close();
            world.close();
        },
    };
}

function run() {
    for (const id of ids) {
        peers.set(id, peer(id));
    }
    for (frame = 0; frame < 120; frame++) {
        for (let index = 0; index < wire.length;) {
            const packet = wire[index];
            if (packet.due > frame) {
                index++;
                continue;
            }
            wire.splice(index, 1);
            peers.get(packet.to).sync.receive(packet.from, packet.bytes);
        }
        ids.forEach((id, seat) => peers.get(id).sync.advance(1000 + frame * STEP_MS, [intent(seat)]));
        if ([...peers.values()].every((p) => p.confirmed >= 57)) {
            break;
        }
    }
    const first = peers.get(attacker);
    const limit = Math.min(...[...peers.values()].map((p) => p.confirmed));
    assert.ok(limit >= 24, 'Four peers must confirm the attack');
    assert.ok(
        [...peers.values()].some((p) => p.sync.status().rollbacks > 0),
        'No speculative frames were replayed',
    );
    let commands;
    const solo = createSessionHost({
        seats,
        matchId,
        decide: (_tick, index) => commands.get(ids[index])?.[0] ?? null,
    });
    atCastleGate(solo, [attacker], 0);
    const soloEvents = [];
    const beforeHit = createHash('sha256');
    let firstHit;
    try {
        // Compare the effective confirmed input tape. Wall-clock arrival order is intentionally different.
        for (let tick = 1; tick <= limit; tick++) {
            const expected = first.history.get(tick);
            assert.ok(expected, 'Missing finalized tick ' + tick);
            commands = expected.inputs;
            for (const action of commands.get(attacker) ?? []) {
                assert.ok(solo.send('local', attacker, action));
            }
            solo.step();
            const states = ids.map((id) => solo.snapshot(id).snapshot);
            for (const [id, p] of peers) {
                const actual = p.history.get(tick);
                assert.deepEqual(actual?.inputs, commands, 'Input divergence on ' + id + ' tick ' + tick);
                assert.deepEqual(actual?.states, states, 'World divergence on ' + id + ' tick ' + tick);
            }
            if (!firstHit) {
                beforeHit.update(JSON.stringify([...commands]));
                if (states[0].events.some((event) => event.type === 'hit')) {
                    firstHit = { tick, prefix: beforeHit.digest('hex') };
                } else {
                    beforeHit.update(JSON.stringify(states));
                }
            }
            soloEvents.push(...states[0].events);
            if (solo.ended) {
                break;
            }
        }
        const result = solo.snapshot(attacker).snapshot;
        assert.deepEqual(first.events, soloEvents, 'A confirmed hit or victory was dropped or duplicated');
        const hits = soloEvents.filter((e) => e.type === 'hit');
        assert.equal(hits.length, 1);
        const damage = hits[0].damage;
        if (oneHit) {
            assert.equal(firstHit.prefix, process.argv.at(-1), 'Initial state or inputs changed before contact');
            assert.equal(damage, result.battle.boss.maxHp);
            assert.equal(result.winner?.tick, firstHit.tick);
            assert.equal(result.winner?.playerId, attacker);
        } else {
            assert.ok(damage > 0 && damage < result.battle.boss.maxHp);
            assert.equal(result.winner, null);
        }
        console.log(
            '4-peer and solo parity:',
            'contact at tick',
            firstHit.tick,
            damage,
            'damage, winner',
            result.winner?.playerId ?? 'none',
        );
        return firstHit.prefix;
    } finally {
        solo.close();
    }
}
let prefix;
try {
    prefix = run();
} finally {
    for (const p of peers.values()) {
        p.close();
    }
}
if (!oneHit) {
    execFileSync(process.execPath, [import.meta.filename, '--one-hit', prefix], { stdio: 'inherit' });
}
