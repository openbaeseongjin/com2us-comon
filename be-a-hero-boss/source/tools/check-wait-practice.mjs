import assert from 'node:assert/strict';
import { createSimulationRuntime } from '../src/sim/runtime.js';
import { FRAME_BYTES, createView, readFrame } from '../src/sim/frame.js';
const bytes = new Uint8Array(FRAME_BYTES);
const events = [];
const runtime = createSimulationRuntime(
    {
        publish(write) {
            write(bytes);
        },
        emit(event) {
            events.push(event);
        },
        emitFrameBoundary() {},
    },
    { manual: true, practice: true },
);
const tick = (n) => runtime.command({ type: 'advance', ticks: n });
try {
    runtime.command({ type: 'walk', scene: 'village', id: 1, graves: 0 });
    const before = events.at(-1).value;
    runtime.command({ type: 'walk', id: 1, move: { x: 1, y: 0 } });
    tick(15);
    assert(events.at(-1).value.x > before.x);
    runtime.command({ type: 'walk', id: 1 });
    runtime.command({ type: 'start', weapon: 0 });
    const view = createView();
    readFrame(bytes, view);
    assert.equal(view.state, 'playing');
    assert.equal(view.hero.weapon, 0);
    runtime.command({ type: 'input', value: { attackPressed: true, aimBoss: true } });
    tick(3);
    assert(events.some((event) => event.events?.some((item) => item.type === 'swing')));
    // Economy and debug bypass are not legal in a practice session.
    runtime.command({ type: 'action', action: { type: 'forge', item: 'sword' } });
    runtime.command({ type: 'clear' });
    tick(1);
    readFrame(bytes, view);
    assert.notEqual(view.state, 'won');
    assert(
        !events.some((event) => event.type === 'match' || event.type === 'content' || event.type.startsWith('peer-')),
    );
    console.log('Walking, combat through common participant, no world/reward/network output OK');
} finally {
    runtime.close();
}
