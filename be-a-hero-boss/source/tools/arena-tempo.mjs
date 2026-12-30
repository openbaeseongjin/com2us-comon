/** Research-only process preload:
 *   ARENA_TEMPO=82 ARENA_ORDER=2 node --import ./tools/arena-tempo.mjs ...
 * Change the main boss windup before the existing combo scaling and floor.
 * Do not edit the catalog, shadows, offering follow-ups, AI or observations.
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

function integer(name, fallback, min, max) {
    const input = process.env[name] ?? String(fallback);
    const value = Number(input);
    assert.ok(/^\d+$/.test(input) && value >= min && value <= max, name + ' must be an integer in ' + min + '..' + max);
    return value;
}

const tempo = integer('ARENA_TEMPO', 100, 60, 145);
const order = integer('ARENA_ORDER', 0, 0, 5);
const core = new URL('../src/sim/core.js', import.meta.url).href;
const edits = [
    ['spec.windupMs * phase.windupScale', 'spec.windupMs * phase.windupScale * ' + tempo + ' / 100'],
    [
        'phase.sequence[boss.turn % phase.sequence.length]',
        'phase.sequence[(boss.turn + ' + order + ') % phase.sequence.length]',
    ],
];
let applied = false;
const hooks = registerHooks({
    load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (url !== core) {
            return loaded;
        }
        let source = typeof loaded.source === 'string' ? loaded.source : new TextDecoder().decode(loaded.source);
        for (const [before, after] of edits) {
            assert.equal(source.split(before).length, 2, 'Boss fixture drift at ' + before);
            if (tempo !== 100 || order !== 0) {
                source = source.replace(before, after);
            }
        }
        applied = true;
        return { ...loaded, source };
    },
});
try {
    await import(core);
    assert.ok(applied, 'Load arena-tempo before the game engine');
} finally {
    hooks.deregister();
}

// Direct execution follows the legal north gate route. No host arrange or
// saved-state edits. Observe warnings as a player and verify actual releases.
async function verify() {
    const { createSessionHost } = await import('../src/session/inputs.js');
    const { ContentSpace } = await import('../src/sim/policy/content-space.js');
    const { STEP_MS } = await import('../src/sim/frame.js');
    const { BOSS_ATTACKS } = await import(core);
    const sequence = ['wave', 'cleave', 'smash', 'rush', 'wave', 'cross'];
    const game = createSessionHost({
        matchId: 'arena-tempo-smoke',
        seats: [...'abcd'].map((id) => ({ id, source: id === 'a' ? 'ai' : 'replay' })),
        decide(_tick, _seat, read, state) {
            const view = read();
            if (view.challenge) {
                return null;
            }
            return ContentSpace.prepare(view, state).rows.find((r) => r.targetKey === 'village:boss').command;
        },
    });
    const warnings = [];
    try {
        while (game.tick < 400 && !warnings[1]?.released) {
            game.step();
            const v = game.snapshot('a').snapshot;
            for (const e of v.events) {
                if (e.type === 'warning') {
                    const { hero, boss } = v.battle;
                    const nominal = sequence[(order + warnings.length) % sequence.length];
                    // At range the production boss already substitutes a rush.
                    const expected =
                        nominal === 'cleave' && Math.hypot(hero.x - boss.x, hero.y - boss.y) > 190 ? 'rush' : nominal;
                    assert.equal(e.pattern, expected);
                    assert.equal(boss.state, 'windup');
                    assert.equal(boss.durationMs, Math.round((BOSS_ATTACKS[expected].windupMs * tempo) / 100));
                    assert.equal(boss.timerMs, boss.durationMs);
                    warnings.push({ pattern: e.pattern, at: game.tick, ms: boss.durationMs });
                } else if (e.type === 'release') {
                    const w = warnings.at(-1);
                    assert.equal(e.pattern, w.pattern);
                    assert.equal(game.tick - w.at, Math.ceil(w.ms / STEP_MS));
                    w.released = game.tick;
                }
            }
        }
        assert.ok(warnings[1]?.released);
        console.log(JSON.stringify({ tempo, order, warnings }));
    } finally {
        game.close();
    }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await verify();
}
