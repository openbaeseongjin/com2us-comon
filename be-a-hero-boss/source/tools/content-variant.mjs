import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

// Only preload this in a separate research process:
// node --import ./tools/content-variant.mjs tools/content-skills.mjs ...
// No file writes or production imports of this fixture. Hold out the joint
// map, gear and monster change below. Recipes, IDs and input rules stay fixed.
const edits = new Map(
    [
        [
            'world-map.js',
            [
                // Move a forest wall 80 px east and the two nearest enemies 60 px inward.
                ["[230, 1070, 130, 105, 'grove']", "[310, 1070, 130, 105, 'grove']"],
                ["['wolf', 560, 1050]", "['wolf', 620, 1050]"],
                ["['challenger', 1680, 1050]", "['challenger', 1620, 1050]"],
            ],
        ],
        // Grant +5 base power on all five freshly forged weapons only.
        ['gear.js', [['values: [0, 10, 25, 40, 55, 70]', 'values: [5, 10, 25, 40, 55, 70]']]],
        // Increase base HP for wolves and challengers by 20%.
        [
            'hunt.js',
            [
                ['hp: 200,', 'hp: 240,'],
                ['hp: 280,', 'hp: 336,'],
            ],
        ],
    ].map(([file, pairs]) => [new URL('../src/sim/' + file, import.meta.url).href, pairs]),
);

const pending = new Set(edits.keys());
const hooks = registerHooks({
    load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (!edits.has(url)) {
            return loaded;
        }
        let source = typeof loaded.source === 'string' ? loaded.source : new TextDecoder().decode(loaded.source);
        for (const [before, after] of edits.get(url)) {
            assert.equal(source.split(before).length, 2, 'Content fixture drift: ' + before);
            source = source.replace(before, after);
        }
        pending.delete(url);
        return { ...loaded, source };
    },
});
// Pin the transformed modules in the Node cache before starting the rollout.
// Abort if anything was already imported without the shift.
try {
    await Promise.all(Array.from(edits.keys(), (url) => import(url)));
    assert.equal(pending.size, 0, 'Preload the variant before all simulation modules');
} finally {
    hooks.deregister();
}

// Direct execution checks the actual observer during a fresh incumbent game.
// Never run extra game ticks or write to stdout when called with --import.
async function verify() {
    const { createSessionHost } = await import('../src/session/inputs.js');
    const { ContentSpace } = await import('../src/sim/policy/content-space.js');
    const { SemanticRaster } = await import('../src/sim/policy/semantic-raster.js');
    const { ITEMS } = await import('../src/sim/gear.js');
    const { createHunt } = await import('../src/sim/hunt.js');
    const { WALLS } = await import('../src/sim/world-map.js');
    const { monsters } = createHunt();
    assert.equal(WALLS[3].x, 310);
    const targets = new Map([
        ['spawn-0', [620, 240]],
        ['spawn-5', [1620, 336]],
    ]);
    for (const [id, [x, hp]] of targets) {
        const monster = monsters.find((m) => m.id === id);
        assert.equal(monster.x, x);
        assert.equal(monster.maxHp, hp);
    }
    const seats = ['a', 'b', 'c', 'd'].map((id) => ({ id, source: 'ai' }));
    const game = createSessionHost({ matchId: 'held-out-content', seats });
    function feature(obs, key, name) {
        const row = obs.keys.indexOf(key);
        const column = ContentSpace.featureIds.indexOf(name);
        assert.ok(row >= 0 && column >= 0, key + '/' + name);
        return obs.tokens[row * ContentSpace.tokenWidth + column];
    }
    try {
        const start = game.snapshot('a').snapshot;
        const village = ContentSpace.observe(start, start.state);
        for (const item of ITEMS.filter((i) => i.slot === 'weapon')) {
            assert.equal(item.values[0], 5);
            assert.equal(feature(village, 'item:' + item.id, 'nextValue'), Math.fround(5 / 100));
        }
        while (game.tick < 200 && targets.size) {
            game.step();
            for (const { id } of seats) {
                const view = game.snapshot(id).snapshot;
                if (view.content.world.players.find((p) => p.id === id).place !== 'field') {
                    continue;
                }
                const obs = ContentSpace.observe(view, view.state);
                for (const [spawn, [, hp]] of targets) {
                    const key = 'monster:' + spawn;
                    if (feature(obs, key, 'spatial:visible')) {
                        assert.equal(feature(obs, key, 'spatial:maxHp'), Math.fround(hp / 7200));
                        const { global } = SemanticRaster.observe(view);
                        const blocked = (col) =>
                            global.data[
                                (27 * 56 + col) * SemanticRaster.channels.length +
                                    SemanticRaster.channels.indexOf('blocked')
                            ];
                        // Cell centres (260,1100) and (420,1100) swap occupancy.
                        assert.equal(blocked(6), 0);
                        assert.equal(blocked(10), 1);
                        targets.delete(spawn);
                    }
                }
            }
        }
        assert.equal(targets.size, 0, 'Expected visible shifted monsters in both regions');
        console.log('Held-out content: shifted spawns, wall raster, weapon power and visible monster HP verified.');
    } finally {
        game.close();
    }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    await verify();
}
