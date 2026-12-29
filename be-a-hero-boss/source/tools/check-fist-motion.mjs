import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { CharacterRig } from '../src/view/rig.js';
import { WeaponMotion } from '../src/view/weapon-motion.js';
import { createBattle, equip } from '../src/sim/core.js';
import { UNARMED } from '../src/sim/gear.js';
import { createCombatSpace } from '../src/sim/physics.js';
import { contactOf } from '../src/sim/contacts.js';
import { weaponAttack } from '../src/sim/weapons.js';
import { weaponTarget } from '../src/sim/weapon-target.js';
import { STEP_MS } from '../src/sim/frame.js';

const model = JSON.parse(gunzipSync(readFileSync(new URL('../assets/models.json.gz', import.meta.url)))).rigs.hero;
const rig = new CharacterRig(model, [], 0.05);
function run(angle, heavy, index, gap) {
    const { hero, boss } = createBattle();
    const motion = new WeaponMotion();
    equip(hero, UNARMED);
    Object.assign(hero, { x: 560, y: 480, angle, chain: heavy ? 0 : index, reach: heavy ? index : 0 });
    const distance = gap + boss.radius;
    Object.assign(boss, {
        x: hero.x + distance * Math.cos(angle),
        y: hero.y + distance * Math.sin(angle),
        state: 'idle',
    });
    const actors = [
        { key: 'hero', actor: hero, kind: 'hero' },
        { key: 'boss', actor: boss, kind: 'boss' },
    ];
    const space = createCombatSpace(false);
    const swing = weaponAttack(hero, heavy, index);
    const contacts = new Set();
    try {
        space.begin(actors);
        space.advance(STEP_MS);
        Object.assign(hero, { strikeStart: swing.startMs, strikeEnd: swing.endMs, strikeHits: swing.hits });
        hero.attack = { heavy, angle, durationMs: swing.durationMs, timeMs: 0 };
        for (let t = STEP_MS; t <= swing.durationMs; t += STEP_MS) {
            hero.attack.timeMs = t;
            space.begin(actors);
            space.advance(STEP_MS);
            if (contactOf(hero, boss)) {
                assert.ok(t >= swing.startMs && t <= swing.endMs, swing.name + ' contact outside strike');
                contacts.add(Math.floor(((t - swing.startMs) * swing.hits) / (swing.endMs - swing.startMs + 1)));
            }
            rig.root.rotation.y = -angle - Math.PI / 2;
            rig.joints.torso.quaternion.identity();
            motion.apply(rig, hero, STEP_MS / 1000);
            for (const name of ['armR', 'armL', 'foreR', 'foreL', 'torso']) {
                assert.ok(Math.abs(rig.joints[name].quaternion.lengthSq() - 1) < 1e-5, swing.name + ' ' + name);
            }
        }
        assert.equal(contacts.size, gap === 18 ? swing.hits : 0, swing.name + ' at ' + angle + ' gap ' + gap);
    } finally {
        space.free();
    }
}
for (const angle of [0, -Math.PI / 2, 2.3]) {
    for (const gap of [18, 45]) {
        for (let i = 1; i <= 4; i++) {
            run(angle, false, i, gap);
        }
        for (let i = 0; i <= 6; i++) {
            run(angle, true, i, gap);
        }
    }
}
const h = equip(createBattle().hero, UNARMED);
const guard = weaponTarget({ ...h, parryMs: 100 }).local;
assert.ok(guard.grip[1] > 0.5 && guard.support[1] > 0.5);
const slam = (z) => weaponTarget({ ...h, air: 2, z }).local;
assert.ok(slam(2).support[1] > slam(0).support[1] && slam(2).grip[1] > slam(0).grip[1]);
console.log('Bare hands: 11 ground attacks, contact timing, reach, arm poses, guard and aerial slam passed.');
