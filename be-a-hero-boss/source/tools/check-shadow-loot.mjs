import { atCastleGate, atField } from './fixtures/castle.mjs';
import assert from 'node:assert/strict';
import { createMatch } from '../src/sim/match.js';
import { ARENA } from '../src/sim/core.js';
import { gearStats } from '../src/sim/gear.js';
import { lootPool } from '../src/sim/shadow-loot.js';

const ids = ['a', 'b', 'c', 'd'];
const game = createMatch({ matchId: 'shadow-loot', ids });
const view = (id = 'a') => game.snapshot(id).snapshot;
const player = (id) => game.summary().world.players[ids.indexOf(id)];
const step = (commands = {}) =>
    game.stepInputs(new Map(Object.entries(commands).map(([id, action]) => [id, [action]])));
const shadow = (intent, value) => ({ type: 'shadow', challengeId: 1, intent, value });
const join = shadow('join');
const leave = shadow('leave');
const actor = (id) => view().arena.shadows.find((s) => s.id === id);
const loot = () => game.summary().world.lastLoot;
const lootEvents = (id) => view(id).events.filter((e) => e.type === 'shadow-loot');
function wait(ticks) {
    for (let i = 0; i < ticks; i++) {
        step();
    }
}
function start() {
    const setup = game.save();
    const hero = setup.content.world.players[0];
    Object.assign(hero.gear.levels, { sword: 2, helm: 0, boots: 0, ring: 0 });
    Object.assign(hero.gear.worn, { head: 'helm', feet: 'boots', charm: 'ring' });
    hero.weapon = 0;
    game.load(setup);
    atCastleGate(game, ['a']);
    step();
    game.host('a', {
        type: 'arrange',
        boss: { x: 560, y: 380, state: 'recovery', timerMs: 200000, durationMs: 200000 },
    });
    step({ b: join, c: join, d: join });
    wait(30);
}
// Only arrange the target. Credit comes from the shadow's actual attack and damage events.
function smash(id) {
    const s = actor(id);
    const angle = Math.atan2(ARENA.y - s.y, ARENA.x - s.x);
    const x = s.x + Math.cos(angle) * 84;
    const y = s.y + Math.sin(angle) * 84;
    game.host('a', { type: 'arrange', hero: { x, y } });
    step({ [id]: shadow('control', { heavyPressed: true, aimBoss: true }) });
    wait(65);
    assert.equal(actor(id).hits, s.hits + 1);
    assert.ok(actor(id).damageDealt > s.damageDealt);
}
function smashChallenger() {
    game.host('a', {
        type: 'arrange',
        hero: { x: 560, y: 450, hp: 1, reaction: 0, reactionTimeMs: 0, invulnerableMs: 0 },
        boss: {
            x: 560,
            y: 360,
            angle: Math.PI / 2,
            state: 'active',
            pattern: 'smash',
            targetX: 560,
            targetY: 450,
            timerMs: 900,
            durationMs: 1000,
            attackHit: false,
        },
    });
    step();
}
function killChallenger() {
    if (view().arena.hero.helm) {
        smashChallenger();
        assert.equal(view().arena.hero.helm, 0);
        assert.equal(view().arena.hero.hp, 1);
        assert.ok(!loot(), 'no rewards while a helmet saves the challenger');
    }
    smashChallenger();
    assert.equal(view().state, 'dead');
    assert.equal(view().challenge, null);
}
function noLoot() {
    assert.ok(!loot());
    for (const id of ids) {
        assert.deepEqual(lootEvents(id), []);
        if (id !== 'a') {
            assert.ok(Object.values(player(id).gear.levels).every((level) => level === -1));
        }
    }
}
function duplicateCases(before) {
    const duplicate = structuredClone(before);
    const [, b, c] = duplicate.content.world.players;
    c.gear.levels.sword = 3;
    game.load(duplicate);
    killChallenger();
    const [first, second] = loot().entries;
    assert.equal(first.reward.item, 'ring', 'take the most valuable useful alternative');
    assert.equal(second.reward.item, 'sword', 'a skipped weapon is available to the next contributor');
    assert.equal(player('c').gear.levels.sword, 3);
    const oneItem = structuredClone(duplicate);
    const hero = oneItem.content.world.players[0];
    Object.assign(hero.gear.worn, { head: null, feet: null, charm: null });
    Object.assign(oneItem.slots[0].actor.battle.hero, gearStats(hero));
    game.load(oneItem);
    killChallenger();
    assert.equal(loot().entries[0].id, 'c');
    assert.equal(loot().entries[0].reward.material, 'fang');
    assert.equal(player('c').bag.fang, 1);
    assert.equal(loot().entries[1].reward, null);
    assert.equal(player('b').gear.levels.sword, -1);
    for (const p of [b, c]) {
        Object.assign(p.gear.levels, { sword: 3, helm: 2, ring: 2, boots: 2 });
    }
    game.load(duplicate);
    killChallenger();
    for (const { id, reward } of loot().entries) {
        assert.equal(reward.amount, 1);
        assert.equal(player(id).bag[reward.material], 1);
        assert.equal(
            Object.values(player(id).bag).reduce((a, n) => a + n),
            1,
        );
        assert.deepEqual(player(id).gear, duplicate.content.world.players[ids.indexOf(id)].gear);
    }
}
function fieldCases(before) {
    const equipped = structuredClone(before);
    const [, b, c] = equipped.content.world.players;
    b.weapon = 0;
    b.gear.levels.sword = 0;
    c.gear.levels.sword = 3;
    game.load(equipped);
    atField(game, ['b']);
    assert.equal(player('b').place, 'field');
    assert.equal(player('b').battle.hero.power, 0);
    const death = game.save();
    killChallenger();
    assert.equal(player('b').gear.levels.sword, 1);
    assert.equal(player('b').battle.hero.power, 10);
    assert.equal(player('b').battle.hero.weapon, 0);
    assert.ok(game.validate(game.save()));
    const seal = structuredClone(death);
    const [challenger, hunter, contributor] = seal.content.world.players;
    contributor.gear.levels.sword = -1;
    challenger.gear.levels.seal = 2;
    challenger.gear.worn.charm = 'seal';
    Object.assign(seal.slots[0].actor.battle.hero, gearStats(challenger));
    hunter.gear.levels.seal = 0;
    hunter.gear.worn.charm = 'seal';
    hunter.hp = 75;
    Object.assign(hunter.battle.hero, gearStats(hunter), { hp: hunter.hp });
    game.load(seal);
    killChallenger();
    assert.equal(player('b').gear.levels.seal, 1);
    assert.equal(player('b').battle.hero.maxHp, 250);
    assert.equal(player('b').battle.hero.hp, 125);
    assert.equal(player('b').hp, 125);
    assert.ok(game.validate(game.save()));
    game.load(death);
    smashChallenger();
    // Exhaust the helmet before placing the hunter's death on the exact settlement tick.
    const simultaneous = game.save();
    simultaneous.content.world.players[1].battle.hero.hp = 0;
    game.load(simultaneous);
    killChallenger();
    assert.equal(player('b').place, 'village');
    assert.deepEqual(
        loot().entries.map((e) => e.id),
        ['c'],
        'a field death on the settlement tick forfeits the previous life’s contribution',
    );
    game.load(simultaneous);
    step();
    assert.equal(game.life('b'), 2);
    killChallenger();
    assert.deepEqual(
        loot().entries.map((e) => e.id),
        ['c'],
        'a new life cannot inherit the old contribution',
    );
}
function resummon(before) {
    game.load(before);
    wait(player('b').shadowReadyTick - game.tick - 1);
    step({ b: join });
    wait(30);
    // The fourth smash would trigger the helmet before any damage could be credited.
    game.host('a', { type: 'arrange', hero: { hp: 100 } });
    step();
    smash('b');
    const records = view().arena.contributions.filter((e) => e.id === 'b');
    assert.equal(records.length, 1);
    assert.equal(records[0].hits, 2);
    wait(40);
    killChallenger();
    assert.deepEqual(
        loot()
            .entries.map((e) => e.id)
            .sort(),
        ['b', 'c'],
    );
}
function tiedContributors(empty) {
    const setup = structuredClone(empty);
    const challenger = setup.content.world.players[0];
    challenger.gear.levels.sword = 3;
    Object.assign(setup.slots[0].actor.battle.hero, gearStats(challenger));
    game.load(setup);
    for (const id of ids.slice(1)) {
        smash(id);
    }
    wait(40);
    const tie = game.save();
    killChallenger();
    const { entries } = loot();
    assert.equal(entries.length, 3);
    assert.equal(new Set(entries.map((e) => e.damage)).size, 1);
    assert.deepEqual(entries.map((e) => e.percent).sort(), [33, 33, 34]);
    assert.deepEqual(
        entries.map(({ reward }) => [reward.item, reward.originalLevel, reward.level]),
        [
            ['sword', 3, 2],
            ['ring', 0, 0],
            ['helm', 0, 0],
        ],
    );
    tie.slots[0].actor.battle.contributions.reverse();
    game.load(tie);
    killChallenger();
    assert.deepEqual(loot().entries, entries, 'seeded ties must ignore the order of damage records');
}
try {
    start();
    const empty = game.save();
    const upgraded = structuredClone(empty.content.world.players[0]);
    upgraded.gear.levels.helm = 1;
    assert.deepEqual(
        lootPool(upgraded).map(({ item, value }) => [item, value]),
        [
            ['sword', 30],
            ['helm', 4],
            ['ring', 4],
            ['boots', 2],
        ],
        'at equal material cost the enhanced helmet outranks the unenhanced ring',
    );
    killChallenger();
    noLoot();
    game.load(empty);
    smash('b');
    step({ b: leave });
    smash('c');
    smash('c');
    assert.equal(actor('d').hits, 0);
    const before = game.save();
    const invalid = structuredClone(before);
    const ledger = invalid.slots[0].actor.battle.contributions;
    ledger.push({ ...ledger[0] });
    assert.equal(game.validate(invalid), false, 'duplicate credit for the same seat');
    ledger.pop();
    ledger[0].lifeId++;
    assert.equal(game.validate(invalid), false, 'credit cannot change lives');
    const contributions = view().arena.contributions;
    assert.equal(contributions.find((e) => e.id === 'b').hits, 1);
    assert.equal(contributions.find((e) => e.id === 'c').hits, 2);
    assert.equal(player('b').place, 'village');
    assert.equal(player('c').place, 'shadow');
    killChallenger();
    const result = game.save();
    const { entries } = loot();
    assert.equal(loot().challengeId, 1);
    assert.equal(loot().challengerId, 'a');
    assert.deepEqual(
        entries.map((e) => [e.id, e.rank, e.hits]),
        [
            ['c', 1, 2],
            ['b', 2, 1],
        ],
    );
    assert.equal(entries[0].percent + entries[1].percent, 100);
    assert.equal(entries[0].reward.item, 'sword');
    assert.equal(entries[0].reward.originalLevel, 2);
    assert.equal(entries[0].reward.level, 1);
    assert.equal(player('c').gear.levels.sword, 1);
    assert.equal(player('c').weapon, before.content.world.players[2].weapon);
    assert.equal(player('b').gear.levels.ring, 0);
    assert.equal(player('b').gear.worn.charm, null);
    assert.equal(player('a').gear.levels.sword, -1);
    assert.ok(Object.values(player('d').gear.levels).every((level) => level === -1));
    for (const id of ids) {
        assert.equal(lootEvents(id).length, 1);
        assert.deepEqual(lootEvents(id)[0].entries, entries);
    }
    step();
    assert.deepEqual(lootEvents('b'), []);
    game.load(before);
    noLoot();
    killChallenger();
    assert.deepEqual(game.save(), result, 'deterministic settlement after rollback');
    fieldCases(before);
    resummon(before);

    game.load(before);
    game.host('a', { type: 'leave' });
    step();
    noLoot();
    game.load(before);
    game.host('a', {
        type: 'arrange',
        hero: { x: 560, y: 450 },
        boss: { x: 560, y: 360, hp: 1, state: 'recovery', timerMs: 10000, durationMs: 10000 },
    });
    step({ a: { type: 'input', value: { aimBoss: true, attackPressed: true } } });
    for (let i = 0; i < 10 && !game.ended; i++) {
        step();
    }
    assert.equal(game.summary().winner?.playerId, 'a');
    noLoot();
    duplicateCases(before);
    tiedContributors(empty);
    console.log(
        'Shadow loot: contribution, return, resummon, life ownership, duplicates, rollback and victory passed.',
    );
} finally {
    game.close();
}
