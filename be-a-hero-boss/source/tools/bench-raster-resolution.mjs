import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { SemanticRaster as Raster } from '../src/sim/policy/semantic-raster.js';
import { SpatialEncoder } from '../src/sim/policy/spatial-encoder.js';
import { performance } from 'node:perf_hooks';
const views = [];
const ids = ['a', 'b', 'c', 'd'];
const game = createSessionHost({
    matchId: 'policy-raster-resolution',
    seats: ids.map((id) => ({ id, source: 'ai' })),
    decide(tick, seat, read, state) {
        const view = read();
        if (view.content.world.players[seat].place === 'field' && tick % 37 === 0 && views.length < 100) {
            views.push(view);
        }
        return defaultDecisions(tick, seat, () => view, state);
    },
});
try {
    while (!game.ended && game.tick < 1800 && views.length < 100) {
        game.step();
    }
} finally {
    game.close();
}
function raster(scene, { width, height, local }) {
    const b = scene.bounds;
    const cellX = local ? 480 / width : (b.right - b.left) / width,
        cellY = local ? 480 / height : (b.bottom - b.top) / height;
    return Raster.paint(scene, {
        width,
        height,
        cellX,
        cellY,
        left: local ? scene.hero.x - 240 : b.left,
        top: local ? scene.hero.y - 240 : b.top,
        points: local ? scene.local : scene.points,
    });
}
function stats(opts) {
    const { width, height, local } = opts,
        c = Raster.channels.length;
    const encoder = new SpatialEncoder({ width, height, channelIds: Raster.channels, seed: 73 });
    const result = { actorAliases: 0, actorPairs: 0, blockedFalseNegative: 0, blockedPositive: 0, ms: [] };
    const w = encoder.createWorkspace();
    for (const v of views) {
        const scene = Raster.scene(v),
            start = performance.now(),
            r = raster(scene, opts);
        encoder.forward({ cells: r.data, mask: r.mask }, w);
        result.ms.push(performance.now() - start);
        const ref = raster(scene, { width: local ? 48 : 56, height: local ? 48 : 40, local });
        const target = (x, y) => [Math.floor((x - r.left) / r.cellX), Math.floor((y - r.top) / r.cellY)];
        const points = (local ? scene.local : scene.points).filter((p) =>
            ['self', 'hostile', 'rival'].includes(p.kind),
        );
        const cells = points.map((p) => target(p.x, p.y));
        for (let i = 0; i < cells.length; i++) {
            for (let j = i + 1; j < cells.length; j++) {
                if (
                    cells[i][0] >= 0 &&
                    cells[i][0] < width &&
                    cells[i][1] >= 0 &&
                    cells[i][1] < height &&
                    cells[j][0] >= 0 &&
                    cells[j][0] < width &&
                    cells[j][1] >= 0 &&
                    cells[j][1] < height
                ) {
                    result.actorPairs++;
                    if (cells[i][0] === cells[j][0] && cells[i][1] === cells[j][1]) {
                        result.actorAliases++;
                    }
                }
            }
        }
        for (let y = 0; y < ref.height; y++) {
            for (let x = 0; x < ref.width; x++) {
                if (!ref.data[(y * ref.width + x) * c + 1]) {
                    continue;
                }
                result.blockedPositive++;
                const [ix, iy] = target(ref.left + (x + 0.5) * ref.cellX, ref.top + (y + 0.5) * ref.cellY);
                if (!r.data[(iy * r.width + ix) * c + 1]) {
                    result.blockedFalseNegative++;
                }
            }
        }
    }
    const times = result.ms.sort((a, b) => a - b);
    delete result.ms;
    result.meanMs = times.reduce((a, b) => a + b, 0) / times.length;
    result.p95Ms = times[Math.ceil(times.length * 0.95) - 1];
    return result;
}
for (const opts of [
    { width: 56, height: 40, local: false },
    { width: 28, height: 20, local: false },
    { width: 48, height: 48, local: true },
    { width: 24, height: 24, local: true },
]) {
    console.log(JSON.stringify({ ...opts, views: views.length, ...stats(opts) }));
}
