import assert from 'node:assert/strict';
import { UNARMED } from '../src/sim/gear.js';
import { createBattle, equip } from '../src/sim/core.js';
import { createHunt, disposeHunt, stepHunt } from '../src/sim/hunt.js';
import { createParticipant } from '../src/sim/participant.js';
import { STEP_MS } from '../src/sim/frame.js';
function drive(h, target, style, tick, rate = 3) {
    const dx = target.x - h.x,
        dy = target.y - h.y,
        d = Math.hypot(dx, dy),
        move = d > 48;
    const press = tick % rate === 0;
    const smash = style === 'heavy' || (style === 'mix' && h.chain >= 2);
    return {
        aimBoss: true,
        aimX: target.x,
        aimY: target.y,
        moveX: move ? dx / d : 0,
        moveY: move ? dy / d : 0,
        attackPressed: press && !smash,
        heavyPressed: press && smash,
    };
}
function duel(weapon, kind, power = 0) {
    const hunt = createHunt(),
        m = hunt.monsters.find((t) => t.kind === kind),
        battle = createBattle(),
        h = equip(battle.hero, weapon);
    Object.assign(h, { x: m.x, y: m.y + 72, power });
    const p = { id: 'A', battle, bag: { fang: 0, shard: 0, heart: 0 } };
    let tick = 0;
    try {
        while (m.hp && h.hp && tick < 300) {
            p.input = drive(h, m, 'mix', tick);
            stepHunt(hunt, [p], ++tick, () => {}, { shortcut: false });
        }
        assert.equal(m.hp, 0, 'Unable to defeat ' + kind + ' with ' + weapon);
        return (tick * STEP_MS) / 1000;
    } finally {
        disposeHunt(hunt);
    }
}

function bossTest(weapon, style, power = 0, rate = 3) {
    const actor = createParticipant({ emit() {}, emitFrameBoundary() {}, publish() {} });
    try {
        actor.command({ type: 'start', gear: { hp: 100, weapon, power } });
        actor.command({ type: 'arrange', hero: { y: 372 } });

        for (let i = 0; i < 200; i++) {
            const { hero, boss } = actor.snapshot().battle;
            const { moveX, moveY, attackPressed, heavyPressed } = drive(hero, boss, style, i, rate);
            const value = { aimBoss: true, moveX, moveY, attackPressed, heavyPressed };
            actor.command({ type: 'input', value });
            actor.tick(STEP_MS, (i + 1) * STEP_MS);
        }
        return actor.snapshot().battle.damageDealt;
    } finally {
        actor.dispose();
    }
}

// Ten seconds from the same close opening with hit-stop and the live attack buffer.
// The player pursues the boss but never dodges, guards or activates weapon skills.
const rows = [];
for (const name of ['Sword', 'Greatsword', 'Spear', 'Axe', 'Hammer', 'Fists']) {
    const w = rows.length;
    const [wolf, challenger, ember] = ['wolf', 'challenger', 'ember'].map((k) => duel(w, k));
    const [light, heavy, mix] = ['light', 'heavy', 'mix'].map((s) => bossTest(w, s));
    const upgraded = w === UNARMED ? null : bossTest(w, 'mix', 70);
    rows.push({
        name,
        wolf,
        challenger,
        ember,
        light,
        heavy,
        mix,
        upgraded,
        fast: bossTest(w, 'mix', 0, 2),
        slow: bossTest(w, 'mix', 0, 4),
    });
}
console.table(rows);
const weapons = rows.slice(0, UNARMED);
for (const column of ['light', 'heavy', 'mix', 'upgraded', 'fast', 'slow']) {
    const values = weapons.map((r) => r[column]);
    assert.ok(Math.max(...values) <= 1.35 * Math.min(...values), column + ' damage spread exceeds 35%');
}
assert.ok(weapons.every((row) => row.mix > rows[UNARMED].mix && row.upgraded > row.mix));
