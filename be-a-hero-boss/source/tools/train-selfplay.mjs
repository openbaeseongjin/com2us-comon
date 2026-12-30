import { performance } from 'node:perf_hooks';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createSessionHost, defaultDecisions } from '../src/session/inputs.js';
import { gearValue, UNARMED } from '../src/sim/gear.js';
import { STEP_MS } from '../src/sim/frame.js';
import { PolicySpace } from '../src/sim/policy/space.js';
import { PolicyAgent } from '../src/sim/policy/agent.js';
import { PolicyTeacher } from '../src/sim/policy/teacher.js';
import { PolicyNetwork } from '../src/sim/policy/network.js';
import { PolicyTrainer } from './policy-trainer.mjs';
import { createValueCodec, hashBytes, statelessRandom } from '../vendor/gamekit/deterministic.js';

const GAMMA = 0.998;
const LAMBDA = 0.98;
const MAX_TICKS = 4800;
const encoder = new TextEncoder();
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const rng = (seed, i) => statelessRandom(seed, i) / 2 ** 32;
const OWNERS = ['red', 'blue', 'gold', 'green'];
const own = (view) => view.content.world.players.find((p) => p.id === view.id);
const unit = (n) => Math.max(0, Math.min(1, n || 0));

/** Bounded potential differences, not repeatable farming rewards. The game's
 * terminal winner remains the objective. No hidden opponent data reaches policy. */
function potential(view) {
    const p = own(view);
    if (!p) {
        return 0;
    }
    const hero = p.battle?.hero ?? (p.place === 'castle' ? view.battle?.hero : null);
    const hp = unit((hero?.hp ?? p.hp) / (hero?.maxHp ?? 100));
    const materials = Math.min(1, (p.bag.fang + p.bag.shard + 2 * p.bag.heart) / 16);
    const gear = Math.min(1, gearValue(p) / 30);
    const progress = p.place === 'castle' ? 1 - unit(view.battle.boss.hp / view.battle.boss.maxHp) : 0;
    return 0.25 * hp + 0.25 * materials + 0.5 * gear + 0.4 * (p.weapon !== UNARMED) + 2 * progress;
}
function capNumber(value, fallback) {
    const n = Number(value ?? fallback);
    if (!Number.isSafeInteger(n) || n <= 0) {
        throw new RangeError('Expected positive integer: ' + value);
    }
    return n;
}
function choicesFor(view, state, space = PolicySpace) {
    const options = space.choices(view, state);
    if (!options.length) {
        return [{ id: 0, command: null }];
    }
    return options;
}

/** Runs real match clock and actual typed input rules. Policy inference has
 * no mutable memory across a decision; episode-only state stores trajectories. */
class SelfPlayEpisode {
    constructor({
        matchId,
        roles,
        maxTicks = MAX_TICKS,
        capture = 'none',
        greedy = false,
        stride = 1,
        schema = 2,
        stage = null,
    }) {
        this.matchId = matchId;
        this.schema = schema;
        this.stage = stage;
        this.space = schema === 2 ? PolicyAgent : PolicySpace;
        this.memories = roles.map(() => PolicyAgent.emptyMemory());
        this.teacherRows = roles.map(() => []);
        this.stages = [];
        this.roles = roles;
        this.capture = capture;
        this.greedy = greedy;
        this.stride = stride;
        this.maxTicks = maxTicks;
        this.seed = hashBytes(encoder.encode(matchId));
        this.traces = roles.map(() => []);
        this.rows = roles.map((r, id) => ({
            id: OWNERS[id],
            role: r.name,
            firstMove: null,
            firstEntry: null,
            pickups: 0,
            forges: 0,
            falls: 0,
            offers: 0,
            joins: 0,
            attempts: 0,
            bossProgress: 0,
            choices: 0,
            actionCounts: {},
        }));
        this.teacher = [];
        this.teacherMissing = 0;
        this.teacherCompared = 0;
        this.events = [];
        this.game = createSessionHost({
            matchId,
            seats: OWNERS.map((id) => ({ id, source: 'ai' })),
            decide: (tick, seat, read, state) => this.decide(tick, seat, read(), state),
            output: (id) =>
                id === OWNERS[0]
                    ? {
                          emit: (e) => {
                              if (e.type === 'content') {
                                  this.events.push(...e.events);
                              }
                          },
                          publish() {},
                          emitFrameBoundary() {},
                      }
                    : null,
        });
        if (stage) {
            this.game.load(stage.checkpoint);
        }
        this.startTick = this.game.tick;
    }
    decide(tick, seat, view, state) {
        const role = this.roles[seat];
        const row = this.rows[seat];
        if (view.content.world.players[seat]?.place === 'castle' && view.battle?.boss) {
            row.bossProgress = Math.max(row.bossProgress, 1 - unit(view.battle.boss.hp / view.battle.boss.maxHp));
        }
        if (role.name === 'baseline') {
            const action = defaultDecisions(tick, seat, () => view, state);
            if (this.capture === 'teacher' && (this.schema === 2 || tick % this.stride === 0)) {
                const choices = choicesFor(view, state, this.space);
                const baseChoices = this.schema === 2 ? PolicySpace.choicesV2(view, state) : choices;
                const actionId =
                    this.schema === 2
                        ? PolicyTeacher.label(view, state, action, baseChoices)
                        : PolicySpace.teacherIndex(view, state, action, choices);
                this.teacherCompared++;
                if (actionId >= 0 && baseChoices.some((c) => c.id === actionId)) {
                    if (this.schema === 2) {
                        this.teacherRows[seat].push({
                            features: PolicySpace.observeV2(view, state),
                            minimap: PolicySpace.minimapV2(view),
                            validIds: choices.map((c) => c.id),
                            action: actionId,
                            tick,
                        });
                    } else {
                        this.teacher.push({
                            features: PolicySpace.observe(view, state),
                            validIds: choices.map((c) => c.id),
                            action: actionId,
                        });
                    }
                } else {
                    this.teacherMissing++;
                }
            }
            if (row.firstMove === null && action?.type === 'move' && (action.x || action.y)) {
                row.firstMove = tick + 1;
            }
            return action;
        }
        const uniform = rng(this.seed ^ hashBytes(encoder.encode(view.id)), tick);
        const history = this.traces[seat];
        const phi = potential(view);
        const previous = history.at(-1);
        if (previous) {
            previous.reward += GAMMA ** previous.elapsed * (GAMMA * phi - previous.lastPhi);
            previous.lastPhi = phi;
            previous.elapsed++;
        }
        let command, choice;
        if (this.schema === 2) {
            const result = PolicyAgent.act(view, state, role.network, this.memories[seat], uniform, this.greedy);
            this.memories[seat] = result.memory;
            ({ command, choice } = result);
        } else {
            const choices = choicesFor(view, state);
            const validIds = choices.map((c) => c.id);
            const features = PolicySpace.observe(view, state);
            const { logits, value } = role.network.forward(features);
            const sampling = this.greedy
                ? PolicyNetwork.greedy(logits, validIds)
                : PolicyNetwork.sample(logits, validIds, uniform);
            command = choices.find((c) => c.id === sampling.action).command;
            choice = { features, validIds, action: sampling.action, oldLogProb: sampling.logProb, value };
        }
        if (choice) {
            row.choices++;
            row.actionCounts[choice.action] = (row.actionCounts[choice.action] || 0) + 1;
            if (this.capture === 'rollout' && role.learn) {
                history.push({ ...choice, reward: 0, elapsed: 0, lastPhi: phi });
            }
        }
        if (row.firstMove === null && command?.type === 'move' && (command.x || command.y)) {
            row.firstMove = tick + 1;
        }
        return command;
    }
    record() {
        for (const event of this.events) {
            const row = this.rows.find((r) => r.id === event.id);
            if (!row) {
                continue;
            }
            switch (event.type) {
                case 'world-enter':
                    row.firstEntry ??= this.game.tick;
                    this.stagePoint('hunt', row);
                    break;
                case 'hunt-pickup':
                    row.pickups++;
                    break;
                case 'world-gear':
                    if (event.intent === 'forge') {
                        row.forges++;
                        this.stagePoint('forge', row);
                    }
                    break;
                case 'world-fall':
                    row.falls++;
                    break;
                case 'world-offer':
                    row.offers++;
                    break;
                case 'world-boss':
                    row.attempts++;
                    this.stagePoint('castle', row);
                    break;
            }
        }
    }
    stagePoint(phase, row) {
        if (this.capture !== 'teacher' || this.schema !== 2 || this.stages.some((s) => s.phase === phase)) {
            return;
        }
        this.stages.push({ phase, seat: OWNERS.indexOf(row.id), matchId: this.matchId, checkpoint: this.game.save() });
    }
    teacherSamples() {
        if (this.schema !== 2) {
            return this.teacher;
        }
        const samples = [];
        for (const history of this.teacherRows) {
            let memory = PolicyAgent.emptyMemory();
            for (let i = 0; i < history.length;) {
                const row = history[i];
                let count = 1;
                while (
                    count < 8 &&
                    history[i + count]?.action === row.action &&
                    history[i + count].tick === row.tick + count
                ) {
                    count++;
                }
                let duration = 1,
                    id = row.action;
                if (row.action >= 1 && row.action <= 13) {
                    for (const n of [8, 4]) {
                        const macro = PolicyAgent.macroId(row.action, n);
                        if (count >= n && row.validIds.includes(macro)) {
                            id = macro;
                            duration = n;
                            break;
                        }
                    }
                }
                samples.push({
                    features: PolicyAgent.augment(row.features, row.minimap, { ...memory, remaining: 0 }),
                    validIds: row.validIds,
                    action: id,
                });
                memory = PolicyAgent.commit(id);
                i += duration;
            }
        }
        return samples;
    }
    finish(winner) {
        const samples = [];
        for (let seat = 0; seat < this.roles.length; seat++) {
            const history = this.traces[seat];
            if (!history.length) {
                continue;
            }
            const last = history.at(-1);
            // Terminal potential is zero. Winner receives the only positive
            // terminal score; an unfinished race is not a win.
            const terminalReward = winner === OWNERS[seat] ? 8 : winner ? -2 : this.stage ? 0 : -1;
            let nextValue = 0;
            if (this.stage && !winner) {
                const v = this.game.snapshot(OWNERS[seat]).snapshot;
                const features = this.space.observe(v, this.game.summary(false).seats[seat].state, this.memories[seat]);
                nextValue = this.roles[seat].network.forward(features).value;
                last.reward += GAMMA ** last.elapsed * (GAMMA * potential(v) - last.lastPhi);
            } else {
                last.reward += GAMMA ** last.elapsed * (terminalReward - last.lastPhi);
            }
            last.elapsed++;
            let gae = 0;
            for (let i = history.length - 1; i >= 0; i--) {
                const curr = history[i];
                gae =
                    curr.reward +
                    GAMMA ** curr.elapsed * nextValue -
                    curr.value +
                    (GAMMA * LAMBDA) ** curr.elapsed * gae;
                nextValue = curr.value;
                if (i % this.stride === 0) {
                    samples.push({
                        features: curr.features,
                        validIds: curr.validIds,
                        action: curr.action,
                        oldLogProb: curr.oldLogProb,
                        advantage: gae,
                        return: gae + curr.value,
                    });
                }
            }
        }
        return samples;
    }
    run() {
        const start = performance.now();
        try {
            while (!this.game.ended && this.game.tick < this.startTick + this.maxTicks) {
                this.events.length = 0;
                this.game.step();
                this.record();
            }
            const summary = this.game.summary(false);
            for (const row of this.rows) {
                const final = this.game.snapshot(row.id).snapshot;
                const p = own(final);
                if (p.lastShadowId > 0) {
                    row.joins = 1;
                }
                if (p.place === 'castle' && final.battle?.boss) {
                    row.bossProgress = Math.max(
                        row.bossProgress,
                        1 - unit(final.battle.boss.hp / final.battle.boss.maxHp),
                    );
                }
            }
            const winner = summary.winner?.playerId ?? null;
            return {
                result: {
                    matchId: this.matchId,
                    ticks: summary.tick,
                    elapsedSeconds: (summary.tick * STEP_MS) / 1000,
                    wallSeconds: (performance.now() - start) / 1000,
                    winner,
                    winnerRole: winner ? this.rows.find((r) => r.id === winner).role : null,
                    rows: this.rows,
                },
                samples: this.capture === 'rollout' ? this.finish(winner) : this.teacherSamples(),
                stages: this.stages,
                teacherCompared: this.teacherCompared,
                teacherMissing: this.teacherMissing,
            };
        } finally {
            this.game.close();
        }
    }
}

const baseline = { name: 'baseline' };
const policy = (name, network, learn = false) => ({ name, network, learn });
function reportResult(result) {
    console.log(JSON.stringify(result));
}
function rotate(roles, offset) {
    return roles.map((_, i) => roles[(i + offset) % roles.length]);
}
function score(result, name) {
    const row = result.rows.find((r) => r.role === name);
    return {
        win: result.winnerRole === name ? 1 : 0,
        progress: row.bossProgress,
        attempt: row.attempts > 0 ? 1 : 0,
        forges: row.forges,
        firstEntry: row.firstEntry,
        pickups: row.pickups,
        falls: row.falls,
    };
}
function aggregate(values) {
    return {
        n: values.length,
        wins: values.reduce((a, b) => a + b.win, 0),
        attempts: values.reduce((a, b) => a + b.attempt, 0),
        meanProgress: values.reduce((a, b) => a + b.progress, 0) / values.length,
        meanPickups: values.reduce((a, b) => a + b.pickups, 0) / values.length,
        meanForges: values.reduce((a, b) => a + b.forges, 0) / values.length,
        meanFalls: values.reduce((a, b) => a + b.falls, 0) / values.length,
    };
}

class Experiment {
    constructor(options) {
        this.options = options;
        this.space = options.schema === 2 ? PolicyAgent : PolicySpace;
        this.stagePool = [];
        this.codec = createValueCodec();
        this.network = new PolicyNetwork({
            featureCount: this.space.featureCount,
            actionCount: this.space.actionCount,
            seed: options.seed,
        });
        this.trainer = new PolicyTrainer(this.network, { seed: options.seed, learningRate: options.learningRate });
        this.pool = [];
        this.report = { schema: options.schema, options, warmup: [], iterations: [], evaluation: {} };
    }
    async save(name, network = this.network) {
        const model = network.export();
        const info = {
            schema: this.options.schema,
            featureCount: this.space.featureCount,
            actionCount: this.space.actionCount,
            model,
            sha256: hash(model),
        };
        await writeFile(path.join(this.options.out, name + '.json'), JSON.stringify(info));
        return info.sha256;
    }
    async warmup() {
        const teacher = [];
        for (let i = 0; i < this.options.teacher; i++) {
            const { result, samples, teacherCompared, teacherMissing, stages } = new SelfPlayEpisode({
                matchId: 'teacher-' + this.options.seed + '-' + i,
                roles: Array(4).fill(baseline),
                capture: 'teacher',
                schema: this.options.schema,
                stride: 2,
                maxTicks: this.options.maxTicks,
            }).run();
            reportResult({ ...result, teacherCompared, teacherMissing, samples: samples.length });
            teacher.push(...samples);
            this.stagePool.push(...stages);
            this.report.warmup.push({ result, teacherCompared, teacherMissing, samples: samples.length });
        }
        if (!teacher.length) {
            throw new Error('No mapped teacher trajectories');
        }
        const balanced = this.options.schema === 2 ? this.balance(teacher) : teacher;
        const logs = this.trainer.behaviorClone(balanced, {
            epochs: this.options.bcEpochs,
            batchSize: 128,
            learningRate: 0.001,
        });
        this.report.bc = logs;
        console.log('BC', JSON.stringify(logs));
        this.incumbent = PolicyNetwork.from(this.network.export());
        this.pool.push(this.incumbent);
        this.report.bcHash = await this.save('bc', this.incumbent);
    }
    balance(rows) {
        const phases = Array.from({ length: 5 }, () => []);
        for (const row of rows) {
            phases[row.features.findIndex((v, i) => i < 5 && v === 1)].push(row);
        }
        const output = [];
        for (const phase of phases) {
            if (!phase.length) {
                continue;
            }
            const counts = new Map();
            for (const row of phase) {
                counts.set(row.action, (counts.get(row.action) || 0) + 1);
            }
            const max = Math.max(...counts.values());
            for (const row of phase) {
                const repeats = Math.min(4, Math.max(1, Math.round(Math.sqrt(max / counts.get(row.action)))));
                for (let i = 0; i < repeats; i++) {
                    output.push(row);
                }
            }
        }
        return output;
    }
    async train() {
        for (let i = this.report.iterations.length; i < this.options.iterations; i++) {
            const samples = [],
                episodes = [];
            for (let j = 0; j < this.options.episodes; j++) {
                const old = this.pool[(i + j) % this.pool.length];
                // Rotate two trainable seats, one frozen past policy and one
                // incumbent hand-written baseline to limit all-random stalls.
                const roles = rotate(
                    [
                        policy('learner', this.network, true),
                        policy('learner', this.network, true),
                        policy('past', old),
                        baseline,
                    ],
                    (i + j) % 4,
                );
                const { result, samples: rows } = new SelfPlayEpisode({
                    matchId: 'train-' + this.options.seed + '-' + i + '-' + j,
                    roles,
                    capture: 'rollout',
                    schema: this.options.schema,
                    stride: 2,
                    maxTicks: this.options.maxTicks,
                }).run();
                samples.push(...rows);
                episodes.push(result);
                reportResult({ ...result, samples: rows.length });
            }
            if (this.options.schema === 2 && this.stagePool.length) {
                // Stage checkpoints came from actual unmodified baseline races.
                // Change only who supplies input and truncate the rollout.
                for (const phase of ['hunt', 'forge', 'castle']) {
                    const stage = this.stagePool.filter((s) => s.phase === phase)[
                        i % this.stagePool.filter((s) => s.phase === phase).length
                    ];
                    if (!stage) {
                        continue;
                    }
                    const roles = Array(4).fill(baseline);
                    roles[stage.seat] = policy('learner', this.network, true);
                    const { result, samples: rows } = new SelfPlayEpisode({
                        matchId: stage.matchId,
                        roles,
                        capture: 'rollout',
                        schema: 2,
                        stage,
                        maxTicks: phase === 'castle' ? 1000 : 400,
                        stride: 1,
                    }).run();
                    samples.push(...rows);
                    episodes.push({ ...result, curriculum: phase });
                    reportResult({ ...result, curriculum: phase, samples: rows.length });
                }
            }
            const losses = this.trainer.ppo(samples, {
                epochs: this.options.ppoEpochs,
                batchSize: 128,
                learningRate: this.options.learningRate,
            });
            const checkpoint = PolicyNetwork.from(this.network.export());
            this.pool.push(checkpoint);
            if (this.pool.length > 4) {
                this.pool.splice(1, 1);
            }
            const sha = await this.save('iter-' + (i + 1), checkpoint);
            this.report.iterations.push({ iteration: i + 1, samples: samples.length, episodes, losses, sha256: sha });
            console.log('PPO', JSON.stringify({ iteration: i + 1, losses, sha }));
            await this.flush();
        }
    }
    async evaluate() {
        const tests = { baseline: [], bc: [], candidate: [], headToHead: [] };
        for (let i = 0; i < this.options.evaluations; i++) {
            const matchId = 'holdout-' + (this.options.seed + 100000) + '-' + i;
            const seat = i % 4;
            for (const [name, net] of [
                ['baseline', null],
                ['bc', this.incumbent],
                ['candidate', this.network],
            ]) {
                const roles = Array(4).fill(baseline);
                if (net) {
                    roles[seat] = policy(name, net);
                }
                const { result } = new SelfPlayEpisode({
                    matchId,
                    roles,
                    greedy: this.options.greedy,
                    schema: this.options.schema,
                    maxTicks: this.options.maxTicks,
                }).run();
                // Treat the corresponding incumbent baseline seat as probe.
                const row = result.rows[seat];
                const resultScore = net
                    ? score(result, name)
                    : {
                          win: result.winner === row.id ? 1 : 0,
                          progress: row.bossProgress,
                          attempt: row.attempts > 0 ? 1 : 0,
                          forges: row.forges,
                          firstEntry: row.firstEntry,
                          pickups: row.pickups,
                          falls: row.falls,
                      };
                tests[name].push({ seat, result, resultScore });
                reportResult({ evaluation: name, seat, ...result, resultScore });
            }
            const duel = rotate(
                [policy('candidate', this.network), policy('bc', this.incumbent), baseline, baseline],
                seat,
            );
            const { result } = new SelfPlayEpisode({
                matchId: matchId + '-duel',
                roles: duel,
                greedy: this.options.greedy,
                schema: this.options.schema,
                maxTicks: this.options.maxTicks,
            }).run();
            tests.headToHead.push({ seat, result });
            reportResult({ evaluation: 'headToHead', seat, ...result });
        }
        this.report.evaluation = {
            tests,
            aggregate: Object.fromEntries(
                ['baseline', 'bc', 'candidate'].map((name) => [name, aggregate(tests[name].map((t) => t.resultScore))]),
            ),
            headToHead: {
                candidate: tests.headToHead.filter((t) => t.result.winnerRole === 'candidate').length,
                bc: tests.headToHead.filter((t) => t.result.winnerRole === 'bc').length,
            },
        };
        console.log(
            'EVAL',
            JSON.stringify({
                aggregate: this.report.evaluation.aggregate,
                headToHead: this.report.evaluation.headToHead,
            }),
        );
        this.report.finalHash = await this.save('candidate');
        await this.flush();
    }
    async flush() {
        const folder = this.options.out;
        const state = {
            schema: this.options.schema,
            featureCount: this.space.featureCount,
            actionCount: this.space.actionCount,
            seed: this.options.seed,
            reward: { gamma: GAMMA, lambda: LAMBDA },
            model: this.network.export(),
            incumbent: this.incumbent.export(),
            opponentPool: this.pool.map((n) => n.export()),
            stagePool: this.stagePool.map((s) => ({
                ...s,
                checkpoint: Buffer.from(this.codec.encode(s.checkpoint)).toString('base64'),
            })),
            optimizer: this.trainer.checkpoint(),
            report: this.report,
        };
        // Write complete checkpoints at update boundaries; a partial rollout
        // can be discarded and the same deterministic episode regenerated.
        await writeFile(path.join(folder, 'resume.tmp'), JSON.stringify(state));
        await rename(path.join(folder, 'resume.tmp'), path.join(folder, 'resume.json'));
        await writeFile(path.join(folder, 'report.json'), JSON.stringify(this.report, null, 2));
    }
    async run() {
        await mkdir(this.options.out, { recursive: true });
        if (this.options.resume) {
            const state = JSON.parse(await readFile(path.join(this.options.out, 'resume.json'), 'utf8'));
            if (
                state.schema !== this.options.schema ||
                state.featureCount !== this.space.featureCount ||
                state.actionCount !== this.space.actionCount ||
                state.seed !== this.options.seed ||
                state.reward.gamma !== GAMMA ||
                state.reward.lambda !== LAMBDA
            ) {
                throw new Error('Policy checkpoint schema/seed/reward mismatch');
            }
            const previousOptions = state.report.options;
            for (const key of ['episodes', 'maxTicks', 'ppoEpochs', 'learningRate']) {
                if (previousOptions[key] !== this.options[key]) {
                    throw new Error('Resume option mismatch: ' + key);
                }
            }
            this.network = PolicyNetwork.from(state.model);
            this.incumbent = PolicyNetwork.from(state.incumbent);
            this.trainer = new PolicyTrainer(this.network, {
                seed: this.options.seed,
                learningRate: this.options.learningRate,
                optimizer: state.optimizer,
            });
            this.pool = state.opponentPool.map((m) => PolicyNetwork.from(m));
            this.stagePool = (state.stagePool || []).map((s) => ({
                ...s,
                checkpoint: this.codec.decode(new Uint8Array(Buffer.from(s.checkpoint, 'base64'))),
            }));
            this.report = state.report;
            this.report.options = this.options;
        } else {
            await this.warmup();
        }
        await this.flush();
        await this.train();
        await this.evaluate();
    }
}
const args = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
        const [key, value] = arg.slice(2).split('=');
        return [key, value ?? true];
    }),
);
const options = {
    seed: capNumber(args.seed, 123),
    schema: capNumber(args.schema, 2),
    teacher: capNumber(args.teacher, 2),
    iterations: capNumber(args.iterations, 4),
    episodes: capNumber(args.episodes, 2),
    bcEpochs: capNumber(args.bcEpochs, 6),
    ppoEpochs: capNumber(args.ppoEpochs, 3),
    maxTicks: capNumber(args.maxTicks, MAX_TICKS),
    evaluations: capNumber(args.evaluations, 4),
    learningRate: Number(args.learningRate ?? 3e-4),
    greedy: args.greedy === true,
    resume: args.resume === true,
    out: path.resolve(String(args.out ?? 'artifacts/policy-training')),
};
await new Experiment(options).run();
