import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashBytes } from '../../vendor/gamekit/deterministic.js';

const research = '47c41af70872e1bea007b2aa802fb7c51532602e';
const root = join(import.meta.dirname, '../..');
export const policyHash = 'b6ed6eb598345c1ac9b0790819d177d25ee23e311123d96c2620273433203e7b';
let model;

// Load only the pinned controller and its observation helpers. The live
// session, physics and all four input streams stay in the current checkout.
async function load() {
    const bytes = readFileSync(
        process.env.ARENA_MODEL ?? join(homedir(), 'Documents/Comon-QA/policy-arena-1230/arena2.json'),
    );
    if (createHash('sha256').update(bytes).digest('hex') !== policyHash) {
        throw new Error('arena2.json SHA-256 mismatch');
    }
    const files = [
        'tools/strategy-controller.mjs',
        'tools/strategy-options.mjs',
        'tools/arena-policy.mjs',
        'tools/fast-memory.mjs',
        'src/sim/policy',
        'src/sim/field-route.js',
        'src/sim/village-ai.js',
        'src/sim/village.js',
        'tools/policy-experiments/arena-summary.json',
    ];
    const input = execFileSync('git', ['archive', '--format=tar', research, ...files], {
        cwd: root,
        windowsHide: true,
    });
    const dir = mkdtempSync(join(tmpdir(), 'growth-policy-'));
    try {
        execFileSync('tar', ['-xf', '-', '-C', dir], { input, windowsHide: true });
        const fromResearch = (path) => import(pathToFileURL(join(dir, path)));
        const expected = JSON.parse(readFileSync(join(dir, 'tools/policy-experiments/arena-summary.json'))).models
            .arena2;
        if (expected.sha256 !== policyHash || expected.bytes !== bytes.length) {
            throw new Error('Unexpected arena2 reference');
        }
        // Share current modules by identity, especially gear prices changed
        // temporarily by a paired trial. Never start a second physics engine.
        const prefix = pathToFileURL(dir).href + '/';
        const hooks = registerHooks({
            resolve(specifier, context, next) {
                if (context.parentURL?.startsWith(prefix) && specifier.startsWith('.')) {
                    const url = new URL(specifier, context.parentURL);
                    if (url.href.startsWith(prefix) && !existsSync(url)) {
                        return next(pathToFileURL(join(root, url.href.slice(prefix.length))).href, context);
                    }
                }
                return next(specifier, context);
            },
        });
        try {
            const { StrategyController } = await fromResearch('./tools/strategy-controller.mjs');
            const { INTENT } = await fromResearch('./src/sim/policy/world-space.js');
            return { StrategyController, manifest: JSON.parse(bytes), intents: Object.keys(INTENT) };
        } finally {
            hooks.deregister();
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

export async function createPolicy(matchId) {
    model ??= await load();
    const seed = hashBytes(new TextEncoder().encode(matchId));
    const actor = new model.StrategyController(model.manifest, { seed });
    const memories = [];
    const decisions = {};
    function decide(tick, seat, read, state) {
        const result = actor.decide(tick, read(), state, memories[seat] ?? actor.initial());
        memories[seat] = result.memory;
        if (result.option) {
            const counts = (decisions[seat] ??= {});
            const { phase, factors, delegate } = result.option;
            const intent = delegate ? 'delegate' : model.intents[factors[0]];
            const key = [phase, intent, result.command?.item].filter(Boolean).join('/');
            counts[key] = (counts[key] ?? 0) + 1;
        }
        return result.command;
    }
    return { decide, decisions };
}
