import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSessionHost } from '../src/session/inputs.js';
import { hashBytes } from '../vendor/gamekit/deterministic.js';
if (!process.argv[2]) {
    throw new Error('Usage: node tools/verify-human-demo-archive.mjs <archive.jsonl> [recorderCommit]');
}
const DATA = await readFile(process.argv[2]);
const DOCUMENT = DATA.toString('utf8').trim().split('\n').map(JSON.parse);
const [HEADER, ...TAIL] = DOCUMENT;
const FOOTER = TAIL.pop();
const ROWS = TAIL;
const normalize = (value) => JSON.parse(JSON.stringify(value));
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
assert.equal(HEADER.type, 'header');
assert.equal(HEADER.tickRate, 20);
assert.equal(HEADER.source, 'manual-local-ui');
const recorderCommit = process.argv[3];
const git = (args) =>
    execFileSync('git', args, { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' }).trim();
if (recorderCommit) {
    assert.match(recorderCommit, /^[0-9a-f]{40}$/);
    assert.equal(git(['rev-parse', recorderCommit]), recorderCommit);
    git(['merge-base', '--is-ancestor', HEADER.product.sourceBase, recorderCommit]);
    // A certificate identifies the exact committed verifier, not ad-hoc local edits.
    git(['diff', '--exit-code', 'HEAD', '--', 'src', 'tools/verify-human-demo-archive.mjs', 'vendor']);
}
assert.equal(HEADER.schema, 'bearo-human-demo-v1');
assert.equal(HEADER.seed, hashBytes(new TextEncoder().encode(HEADER.matchId)));
assert.equal(FOOTER.type, 'footer');
assert.equal(FOOTER.ticks, ROWS.length);
assert.equal(FOOTER.lastTick, ROWS.length);
assert.equal(FOOTER.truncated, !FOOTER.winner);
let captured;
const MATCH = createSessionHost({
    matchId: HEADER.matchId,
    seats: HEADER.ids.map((id) => ({ id, source: id === HEADER.localId ? 'remote' : 'ai' })),
    onInputs(tick, applied) {
        captured = { tick, accepted: Object.fromEntries(applied) };
    },
});
let actions = 0,
    movement = 0,
    same = 0,
    eventCount = 0;
let first = null,
    last = null;
const positioning = (view) => ({
    place: view.content.world.players.find((p) => p.id === HEADER.localId)?.place,
    walk: view.walk && { x: view.walk.x, y: view.walk.y },
});
try {
    for (const [i, row] of ROWS.entries()) {
        assert.equal(row.preTick, i);
        assert.equal(row.tick, i + 1);
        assert.equal(row.observation.tick, i);
        assert.deepEqual(row.humanActions, row.accepted[HEADER.localId]);
        const REPLAY = normalize(MATCH.snapshot(HEADER.localId).snapshot);
        assert.deepEqual(REPLAY, row.observation, 'exact browser-recorded pre state at tick ' + i);
        if (!first) {
            first = positioning(REPLAY);
        }
        last = positioning(REPLAY);
        same++;
        MATCH.stepFrame(new Map([[HEADER.localId, row.humanActions]]), [HEADER.localId]);
        assert.equal(captured.tick, row.tick);
        assert.deepEqual(normalize(captured.accepted), row.accepted, 'actual accepted all seats tick ' + row.tick);
        const POST = normalize(MATCH.snapshot(HEADER.localId).snapshot);
        assert.deepEqual(POST.winner, row.winner);
        // Recorded sink events are published in confirmation order; match snapshots expose same raw content/battle event details.
        const RAW = row.rawEvents.flatMap((e) => e.events ?? []);
        assert.ok(Array.isArray(row.rawEvents));
        for (const e of RAW) {
            assert.ok(
                POST.events.some((item) => JSON.stringify(item) === JSON.stringify(e)),
                'recorded raw event not present at tick ' + row.tick,
            );
        }
        eventCount += RAW.length;
        actions += row.humanActions.length;
        movement += row.humanActions.filter((a) => a.type === 'move' && (a.x || a.y)).length;
    }
    console.log(
        JSON.stringify({
            ...(recorderCommit
                ? {
                      schema: 'bearo-demo-replay-verification-v1',
                      rawSha256: createHash('sha256').update(DATA).digest('hex'),
                      version: HEADER.product.version,
                      sourceBase: HEADER.product.sourceBase,
                      gameKit: HEADER.product.gameKit,
                      tickRate: HEADER.tickRate,
                      recorderCommit,
                      verifierCommit: git(['rev-parse', 'HEAD']),
                      ticks: ROWS.length,
                      winner: FOOTER.winner,
                      exactPreStates: same,
                      exactAllInputs: same,
                  }
                : {}),
            bytes: DATA.length,
            sha256: createHash('sha256').update(DATA).digest('hex'),
            build: HEADER.product.build,
            pace: HEADER.product.pace,
            matchId: HEADER.matchId,
            seed: HEADER.seed,
            rows: ROWS.length,
            exact: same,
            humanActions: actions,
            movingCommands: movement,
            rawEvents: eventCount,
            truncated: FOOTER.truncated,
            first,
            last,
            finalPreHash: digest(ROWS.at(-1).observation),
        }),
    );
} finally {
    MATCH.close();
}
