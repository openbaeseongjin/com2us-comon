import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

// Frozen arena weights and three winning episodes. The test schedule is kept
// entirely separate. Run serially so an ordinary PC can reproduce the fit.
const [base, out, ...files] = process.argv.slice(2);
if (files.length !== 3) {
    throw new Error('Expected BASE OUT SPEAR_ROWS SWORD_ROWS BARE_ROWS');
}
mkdirSync(out, { recursive: true });
const path = (name) => resolve(out, name);
const run = (args, env = process.env) => execFileSync(process.execPath, args, { env, stdio: 'inherit' });
const fit = (...args) => run(['tools/fit-fast.mjs', ...args]);
const initial = path('initial.json'),
    skills = path('skills.json'),
    grid = skills + '.grid';
fit('init', base, initial, ...files);
fit('skills', initial, skills, ...files);
const reports = [];
for (const [tempo, match, seat] of [
    [76, 'learn-0', 0],
    [126, 'learn-1', 0],
    [86, 'learn-10', 1],
    [110, 'learn-11', 3],
    [76, 'training-sword', 2],
    [126, 'adapt-train-B', 2],
]) {
    const output = path(match + '.json');
    run(
        [
            '--import',
            './tools/arena-tempo.mjs',
            'tools/rollout-fast.mjs',
            skills,
            grid,
            output,
            match,
            String(seat),
            '170',
            '1',
        ],
        { ...process.env, ARENA_TEMPO: String(tempo), ARENA_ORDER: '0' },
    );
    reports.push(output);
}
const feedback = path('feedback.json');
fit('specialize', skills, feedback, grid, ...reports);
fit('innovation', feedback, path('innovation.json'));
fit('ablate-reward', feedback, path('timing.json'));
