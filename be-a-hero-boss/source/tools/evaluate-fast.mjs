/** Evaluation schedule stays outside the controller and all training code. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const [model, out, mode, ...indices] = process.argv.slice(2);
const tests = [
    [81, 0],
    [93, 0],
    [119, 0],
    [137, 0],
    [133, 2],
    [115, 3],
    [80, 2],
    [91, 3],
    [72, 1],
    [97, 4],
    [122, 1],
    [142, 4],
    [118, 4],
    [82, 1],
    [90, 4],
    [128, 1],
    [89, 5],
    [139, 5],
    [107, 5],
    [69, 5],
    [66, 3],
    [135, 2],
    [114, 3],
    [77, 2],
];
const root = resolve(out);
mkdirSync(root, { recursive: true });
const manifest = JSON.parse(readFileSync(model));
assert.ok(manifest.plastic);
const { plastic: _plastic, ...base } = manifest;
const read = (p) => JSON.parse(readFileSync(p));
const write = (p, v) => writeFileSync(p, JSON.stringify(v));
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const run = (args, env) => execFileSync(process.execPath, args, { env, encoding: 'utf8', maxBuffer: 8000000 });
assert.ok(['probe', 'race'].includes(mode));
for (const i of indices.length ? indices.map(Number) : tests.keys()) {
    const [tempo, order] = tests[i],
        seat = i % 4,
        seed = (i < 8 ? 'long-' : 'goal-') + (i < 8 ? 'abcd'[seat] : ['ice', 'moon', 'fern', 'rain'][seat]);
    const env = { ...process.env, ARENA_TEMPO: String(tempo), ARENA_ORDER: String(order) };
    const preload = ['--import', './tools/arena-tempo.mjs'];
    const prefix = resolve(root, String(i));
    let data;
    if (mode === 'probe') {
        const path = prefix + '-branches.json';
        run(
            [
                ...preload,
                'tools/check-fast-memory.mjs',
                '--model',
                model,
                '--seat',
                String(seat),
                '--seed',
                seed,
                '--output',
                path,
            ],
            env,
        );
        data = read(path);
        assert.equal(data.modelSha256, sha(model));
        for (const p of data.probes) {
            assert.equal(p.count, p.release);
        }
    } else {
        const old = resolve(root, 'base-' + i + '.json');
        write(old, base);
        const reports = [];
        const envCache = process.env.FAST_BASE_CACHE;
        for (const [name, source] of [
            ['base', old],
            ['adaptive', model],
        ]) {
            const path = prefix + '-' + name + '.json';
            if (name === 'base' && envCache) {
                const dir = resolve(envCache);
                const prior = read(resolve(dir, i + '-race.json'));
                const frozen = read(resolve(dir, i + '-base.json'));
                assert.equal(prior.tempo, tempo);
                assert.equal(prior.order, order);
                assert.equal(prior.priorSha256, sha(old));
                assert.equal(frozen.modelSha256, sha(old));
                assert.equal(frozen.races[0].seed, seed);
                assert.equal(frozen.races[0].seat, seat);
                write(path, frozen);
            } else {
                run(
                    [
                        ...preload,
                        'tools/strategy-race.mjs',
                        '--model',
                        source,
                        '--seeds',
                        seed,
                        '--offset',
                        String(seat),
                        '--ticks',
                        '5200',
                        '--trace',
                        '--output',
                        path,
                    ],
                    env,
                );
            }
            reports.push(path);
        }
        data = JSON.parse(run(['tools/compare-boss-races.mjs', ...reports], env));
        assert.equal(data.candidateSha256, sha(model));
        data.seed = seed;
        data.seat = seat;
    }
    write(prefix + '-' + mode + '.json', { ...data, tempo, order });
    console.log(
        mode,
        i,
        tempo,
        order,
        mode === 'probe'
            ? data.probes.map((p) => [
                  p.carried.bossDamage,
                  p.resetEvery.bossDamage,
                  p.carried.taken,
                  p.resetEvery.taken,
              ])
            : data.pairedFirstAttempts,
    );
}
