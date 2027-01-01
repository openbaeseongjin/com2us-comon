import { atCastleGate } from './fixtures/castle.mjs';
import { fieldToVillage } from '../src/sim/world-map.js';
import assert from 'node:assert/strict';
import { BattleScene } from '../src/scenes/battle.js';
import { createMatch } from '../src/sim/match.js';

const scene = new BattleScene(null);
const ids = ['a', 'b', 'c', 'd'];
const game = createMatch({ matchId: 'directions', ids });
const frame = (...actions) => game.stepInputs(new Map([['a', actions]]));
const walk = (x, y) => frame({ type: 'move', x, y });
const view = () => game.snapshot('a').snapshot;
const input = (moveX, moveY, extra) => ({ type: 'input', value: scene.relative({ moveX, moveY, ...extra }) });
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-5, value + ' vs ' + expected);
try {
    // Rotating a diagonal must not drop the attack or dodge bundled with it.
    for (let i = 0; i < 24; i++) {
        scene.yaw = (i * Math.PI) / 12;
        for (const x of [-1, 0, 1]) {
            for (const y of [-1, 0, 1]) {
                const action = input(x, y, { attackPressed: true });
                assert.ok(game.accepts(action));
                const { moveX, moveY } = action.value;
                const length = Math.max(1, Math.hypot(x, y));
                near(moveX, (x * Math.cos(scene.yaw) - y * Math.sin(scene.yaw)) / length);
                near(moveY, (x * Math.sin(scene.yaw) + y * Math.cos(scene.yaw)) / length);
            }
        }
        const stick = input(0.3, -0.4).value;
        near(Math.hypot(stick.moveX, stick.moveY), 0.5);
    }
    // Walk diagonally, release one direction, and enter the field.
    const start = view().walk;
    walk(1, 1);
    const diagonal = view().walk;
    walk(0, 1);
    const straight = view().walk;
    near(diagonal.x - start.x, diagonal.y - start.y);
    near(straight.x, diagonal.x);
    near(Math.hypot(diagonal.x - start.x, diagonal.y - start.y), straight.y - diagonal.y);
    for (let i = 0; i < 60 && view().content.world.players[0].place === 'village'; i++) {
        walk(0, -1);
    }
    const arrival = view().content.world.players[0];
    assert.equal(arrival.place, 'field');
    near(fieldToVillage(arrival.battle.hero, view().content.world.hunt.seed).x, straight.x);
    frame({ type: 'input', value: { moveY: -1 } });
    assert.ok(view().content.world.players[0].battle.hero.y < arrival.battle.hero.y);
    const field = game.save();
    atCastleGate(game, ['a']);
    frame();
    const castle = game.save();
    scene.yaw = Math.PI / 4;
    for (const checkpoint of [field, castle]) {
        const hero = () => (checkpoint === field ? view().content.world.players[0].battle : view().battle).hero;
        for (const command of ['dodge', 'attackPressed']) {
            game.load(checkpoint);
            const before = hero();
            frame(input(1, -1, { [command]: true }), input(1, -1));
            const after = hero();
            assert.ok(after.x > before.x);
            if (command === 'dodge') {
                assert.ok(after.dodgeMs > 0);
                near(after.dodgeX, 1);
                near(after.dodgeY, 0);
            } else {
                assert.ok(after.attack);
            }
        }
    }
} finally {
    game.close();
}
console.log('Eight directions, analog magnitude, movement with attack and dodge in the field and castle passed.');
