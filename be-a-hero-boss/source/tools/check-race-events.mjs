import assert from 'node:assert/strict';
import { RaceEvents } from '../src/ui/race-events.js';
import { UNARMED } from '../src/sim/gear.js';
import { castleGate, SCALE } from '../src/sim/world-map.js';

const events = new RaceEvents();
const players = ['a', 'b', 'c', 'd'].map((id) => ({ id, place: 'village', weapon: UNARMED }));
const match = { matchId: 'one', localId: 'c', tick: 0, world: { players, hunt: { seed: 1 } } };
const [a, b, me, d] = players;
function check(expected = null) {
    match.tick++;
    const original = structuredClone(match);
    assert.deepEqual(events.update(match), expected);
    assert.deepEqual(events.update(match), null);
    assert.deepEqual(match, original);
}
function enter(player, id, hp) {
    player.place = 'castle';
    match.challenge = { id, playerId: player.id };
    match.arena = { boss: { maxHp: 200, hp } };
}
function close(player, place) {
    player.place = place;
    match.challenge = match.arena = null;
}

check();
me.weapon = 1;
check();
a.weapon = 0;
check({ seat: 0, text: '한손검과 방패 장착' });
a.weapon = UNARMED;
check();
a.weapon = 1;
check();
const gate = castleGate(1);
b.place = 'field';
b.battle = { hero: { x: gate.x, y: gate.y, z: 50 } };
check();
b.battle.hero.z = 0;
check({ seat: 1, text: '마왕성 성문 도착' });
b.battle.hero.x += 22 * SCALE;
check();
b.battle.hero.x = gate.x;
check();
enter(b, 1, 51);
d.weapon = 3;
check({ seat: 1, text: '마왕전 입장' });
match.arena.boss.hp = 50;
check({ seat: 1, text: '마왕 체력 25% 이하' });
match.arena.boss.hp = 49;
check();
close(b, 'dead');
check({ seat: 1, text: '패배 · 마왕성 도전 가능' });
enter(me, 2, 45);
check();
close(me, 'village');
check();
enter(a, 3, 100);
check({ seat: 0, text: '마왕전 입장' });
close(a, 'castle');
check();
match.winner = { playerId: a.id };
check();

// On resume don't replay old equipment, gate, and low-health notices.
match.matchId = 'two';
match.winner = null;
match.tick = 2500;
enter(d, 4, 48);
check();
check();
match.tick += 200;
close(d, 'dead');
check();
enter(b, 5, 150);
check({ seat: 1, text: '마왕전 입장' });
console.log('Race events verified');
