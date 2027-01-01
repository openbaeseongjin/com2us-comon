import { toward } from '../src/sim/field-route.js';
import { atCastleGate, atField } from './fixtures/castle.mjs';
import assert from 'node:assert/strict';
import { createSessionHost } from '../src/session/inputs.js';
import { createReplicaWorld } from '../src/session/replica.js';

const ids = ['a', 'b', 'c', 'd'];
const join = (challengeId = 1) => ({ type: 'shadow', intent: 'join', challengeId });
const leave = { type: 'shadow', intent: 'leave', challengeId: 1 };
const control = (value) => ({ type: 'shadow', intent: 'control', challengeId: 1, value });
const input = (value) => ({ type: 'input', value });
const view = (game, id = 'a') => game.snapshot(id).snapshot;
const player = (game, id) => game.summary().world.players[ids.indexOf(id)];
const host = (sources, decide) =>
    createSessionHost({ matchId: 'shadows', seats: ids.map((id, i) => ({ id, source: sources[i] })), decide });
const remote = ids.map(() => 'remote');
const frame = (game, commands = {}) => {
    for (const [id, command] of Object.entries(commands)) {
        assert.ok(game.send('remote', id, command));
    }
    game.step();
};
function holdBoss(game, hp = 7200, id = 'a') {
    game.control(id, {
        type: 'arrange',
        hero: { x: 560, y: 450 },
        boss: { x: 560, y: 360, hp, state: 'recovery', timerMs: 60000, durationMs: 60000 },
    });
}

// Confirm the same four commands through local/AI and remote streams.
function checkStreams() {
    const tape = (tick) => {
        if (tick === 0) {
            return {};
        }
        if (tick === 1) {
            return { b: join(), c: join(), d: join() };
        }
        if (tick === 44) {
            return { c: leave };
        }
        if (tick > 44) {
            return {};
        }
        return {
            b: control({ moveX: 1, moveY: 0, aimBoss: true }),
            c: control({ moveX: 0, moveY: -1, aimBoss: true }),
            d: control({ aimBoss: true, attackPressed: tick === 38 }),
        };
    };
    const solo = host(['local', 'ai', 'ai', 'ai'], (tick, i) => tape(tick)[ids[i]]);
    const peers = createReplicaWorld({ matchId: 'shadows', ids, id: 'c' });
    const advance = (tick, commands) =>
        peers.step(new Map(Object.entries(commands).map(([id, action]) => [id, [action]])), tick + 1);
    try {
        atCastleGate(solo, ['a']);
        atCastleGate(peers, ['a']);
        let checkpoint;
        for (let tick = 0; tick < 48; tick++) {
            const commands = tape(tick);
            if (commands.a) {
                assert.ok(solo.send('local', 'a', commands.a));
            }
            solo.step();
            advance(tick, commands);
            for (const id of ids) {
                assert.deepEqual(peers.snapshot(id), view(solo, id), id + ' diverged at tick ' + solo.tick);
            }
            if (tick === 26) {
                checkpoint = peers.save();
            }
        }
        const result = peers.save();
        // Predict the wrong controller state by omitting C's leave. Correct from the last checkpoint.
        for (const predicted of [true, false]) {
            peers.load(checkpoint);
            for (let tick = checkpoint.tick; tick < solo.tick; tick++) {
                advance(tick, predicted && tick === 44 ? {} : tape(tick));
            }
            assert.equal(peers.snapshot('c').content.world.players[2].place, predicted ? 'shadow' : 'village');
        }
        assert.deepEqual(peers.save(), result, 'rollback across spawning, actions and return');
    } finally {
        peers.close();
        solo.close();
    }
}

function checkReturns() {
    const game = host(remote);
    try {
        // D starts at the field entrance. Give this fixture a recognizable HP and equipment profile.
        const setup = game.save();
        const d = setup.match.content.world.players[3];
        d.hp = 73;
        d.gear.levels.helm = 0;
        d.gear.worn.head = 'helm';
        game.load(setup);
        atField(game, ['d']);
        assert.equal(player(game, 'd').place, 'field');
        atCastleGate(game, ['a']);
        frame(game);
        holdBoss(game);
        const safe = game.save();
        frame(game, { d: input({ attackPressed: true }) });
        assert.ok(player(game, 'd').battle.hero.attack);
        frame(game, { d: join() });
        assert.equal(player(game, 'd').place, 'field', 'cannot escape during an attack');
        const huntStart = structuredClone(safe);
        const { hunt, players } = huntStart.match.content.world;
        const wolf = hunt.monsters[0];
        Object.assign(players[3].battle.hero, { x: wolf.x, y: wolf.y + 310 });
        players[3].region = wolf.region;
        game.load(huntStart);
        const approach = () =>
            frame(game, { d: input(toward(player(game, 'd').battle.hero, game.summary().world.hunt.monsters[0])) });
        const targeted = () => game.summary().world.hunt.monsters.some((monster) => monster.victim === 'd');
        for (let i = 0; i < 80 && !targeted(); i++) {
            approach();
        }
        assert.ok(targeted());
        assert.equal(player(game, 'd').hp, 73);
        frame(game, { d: join() });
        assert.equal(player(game, 'd').place, 'field', 'already targeted before taking damage');
        for (let i = 0; i < 80 && player(game, 'd').hp === 73; i++) {
            approach();
        }
        const hurt = player(game, 'd');
        assert.ok(hurt.hp < 73 && hurt.hp > 0, 'expected a real hunting hit');
        assert.ok(hurt.combatUntil >= game.tick + 99);
        frame(game, { d: join() });
        assert.equal(player(game, 'd').place, 'field', 'cannot leave combat after a hit');
        game.load(safe);
        const original = player(game, 'd');
        const checkField = () => {
            const p = player(game, 'd');
            assert.equal(p.place, 'field');
            assert.equal(p.shadowFrom, null);
            assert.equal(p.hp, original.hp);
            assert.deepEqual(p.gear, original.gear);
            for (const key of ['x', 'y', 'hp']) {
                assert.equal(p.battle.hero[key], original.battle.hero[key]);
            }
        };
        frame(game, { a: join(), b: join(), c: join(), d: join() });
        const joined = game.tick;
        const arena = view(game).arena;
        assert.equal(arena.shadows.length, 3);
        for (const id of ids.slice(1)) {
            const p = player(game, id);
            assert.equal(p.place, 'shadow');
            assert.equal(p.shadowFrom, id === 'd' ? 'field' : 'village');
            const s = arena.shadows.find((actor) => actor.id === id);
            assert.equal(s.seat, ids.indexOf(id));
            assert.equal(s.spawnUntil, joined + 30);
            assert.equal(s.endTick, joined + 430);
            assert.equal(s.spawning, true);
            assert.deepEqual(view(game, id).arena, arena);
        }
        for (let i = 0; i < 29; i++) {
            frame(game, { b: control({ moveX: 1 }) });
        }
        assert.ok(view(game).arena.shadows.every((s) => s.spawning));
        frame(game);
        assert.ok(view(game).arena.shadows.every((s) => !s.spawning));
        const active = game.save();
        const slam = structuredClone(active);
        const duel = slam.match.slots[0].actor.battle;
        Object.assign(duel.hero, { air: 2, z: 0.01, vz: -4 });
        Object.assign(
            duel.shadows.find((s) => s.id === 'b'),
            { hp: 1, x: duel.hero.x, y: duel.hero.y + 65 },
        );
        game.load(slam);
        frame(game);
        assert.equal(player(game, 'b').shadowResult.reason, 'dead');
        assert.equal(view(game, 'b').lifeId, 1, 'a fallen shadow is not a hero death');
        game.load(active);
        const orphan = structuredClone(active);
        orphan.match.slots[0].actor.battle.shadows.pop();
        assert.equal(game.validate(orphan), false, 'never restore a hidden hero without its shadow');
        // Two simultaneous heavy presses with the same target must resolve by distance.
        const nearAndFar = structuredClone(active);
        const battle = nearAndFar.match.slots[0].actor.battle;
        for (const [id, gap] of [
            ['c', 86],
            ['d', 400],
        ]) {
            Object.assign(
                battle.shadows.find((s) => s.id === id),
                { x: battle.hero.x, y: battle.hero.y + gap },
            );
        }
        game.load(nearAndFar);
        frame(game, {
            b: control({ attackPressed: true }),
            c: control({ heavyPressed: true }),
            d: control({ heavyPressed: true }),
        });
        const attacks = view(game).arena.shadows;
        for (const [id, pattern] of Object.entries({ b: 'cleave', c: 'smash', d: 'rush' })) {
            const shadow = attacks.find((s) => s.id === id);
            assert.equal(shadow.pattern, pattern);
            assert.equal(shadow.state, 'windup');
        }
        game.load(active);
        frame(game, { c: control({ dodge: true, moveX: 1 }) });
        assert.ok(view(game).arena.shadows.find((s) => s.id === 'c').dodgeMs > 0);
        game.load(active);
        frame(game, { b: leave });
        const ready = game.tick + 600;
        assert.equal(player(game, 'b').place, 'village');
        assert.equal(player(game, 'b').shadowReadyTick, ready);
        assert.equal(player(game, 'b').shadowResult.reason, 'leave');
        frame(game, { b: join() });
        assert.equal(player(game, 'b').place, 'village');
        assert.equal(view(game).arena.shadows.length, 2);
        while (game.tick < joined + 429) {
            frame(game);
        }
        assert.equal(player(game, 'd').place, 'shadow');
        frame(game);
        checkField();
        assert.equal(player(game, 'd').shadowResult.reason, 'timeout');
        assert.equal(player(game, 'b').shadowReadyTick, ready);
        assert.equal(player(game, 'd').shadowReadyTick, game.tick + 600);
        assert.equal(player(game, 'c').place, 'village');

        game.load(active);
        holdBoss(game, 1);
        frame(game, { a: input({ attackPressed: true, aimBoss: true }) });
        for (let i = 0; i < 8 && !game.ended; i++) {
            frame(game);
        }
        assert.equal(game.summary(false).winner?.playerId, 'a');
        for (const id of ids) {
            assert.equal(view(game, id).winner.playerId, 'a');
        }
        checkField();

        game.load(active);
        game.control('a', {
            type: 'arrange',
            hero: { x: 560, y: 450, hp: 1 },
            boss: {
                x: 560,
                y: 360,
                angle: Math.PI / 2,
                state: 'active',
                pattern: 'cleave',
                timerMs: 900,
                durationMs: 1000,
            },
        });
        frame(game);
        assert.equal(game.ended, false);
        assert.equal(view(game).state, 'dead');
        assert.equal(view(game).challenge, null);
        checkField();
        const next = game.tick + 600;
        atCastleGate(game, ['c']);
        frame(game);
        assert.equal(view(game).challenge.id, 2);
        holdBoss(game, 7200, 'c');
        frame(game, { b: join(2) });
        assert.equal(player(game, 'b').shadowReadyTick, next);
        assert.equal(player(game, 'b').place, 'village');
        while (game.tick < next - 2) {
            frame(game);
        }
        frame(game, { b: join(2) });
        assert.equal(player(game, 'b').place, 'village', 'one tick of cooldown remains');
        frame(game, { b: join(2), d: join(1) });
        assert.equal(player(game, 'b').place, 'shadow', 'eligible on the first ready tick');
        assert.equal(player(game, 'd').place, 'field', 'reject a delayed join from the previous challenge');
    } finally {
        game.close();
    }
}

checkStreams();
checkReturns();
console.log(
    'Shadows: concurrent invasion, combat locks, return, cooldown, victory, source parity and rollback passed.',
);
