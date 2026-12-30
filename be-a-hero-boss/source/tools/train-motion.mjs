import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import * as three from 'three';
import rapier from '@dimforge/rapier3d-compat';
import { trainMotionController, tuneMotionDrive } from '../vendor/gamekit/motion-training.js';
import { createMotionActor, createMotionController } from '../vendor/gamekit/motion-matching.js';
import { combatClips } from './motion/attacks.mjs';
import { makeSkeleton } from './motion/teacher.mjs';

import { PHYSICS_HZ as hz } from '../src/sim/physics.js';
const load = async (name) => JSON.parse(gunzipSync(await readFile(new URL(name, import.meta.url))));
const { rigs } = await load('../assets/models.json.gz');
const references = await load('motion/retargeted.json.gz');
await rapier.init();

function fit(rig, example) {
    const clips = [example];
    const model = trainMotionController(
        { rig, clips, goals: ['action'] },
        { seed: 42, width: 46, latentSize: 8, feedback: 0.025, lambda: 0.00025 },
    );
    // 게임이 이미 결정한 기술의 시작점은 일정해야 한다. 진행망은 실제 물리 자세를 계속 입력받는다.
    const rest = rig.flatMap((body) => body.rest);
    const latent = model.basis.map((row) => row.reduce((sum, v, i) => sum + v * (rest[i] - model.center[i]), 0));
    const net = model.projector;
    for (const row of net.hidden) {
        for (const [i, value] of latent.entries()) {
            const j = model.querySize - latent.length + i;
            row[model.querySize] += (row[j] * (value - net.mean[j])) / net.scale[j];
            row[j] = 0;
        }
    }
    const tuned = tuneMotionDrive(model, {
        clips,
        three,
        rapier,
        createActor: createMotionActor,
        hz,
        candidates: [
            {},
            { positionGain: 52, rotationGain: 102, leadMs: 12 },
            { positionGain: 56, rotationGain: 114, leadMs: 20, damping: 0.82, angularBlend: 0.85 },
        ],
    });
    return tuned.model;
}

function validate(model, example) {
    const controller = createMotionController(model);
    const choice = controller.start([0]);
    assert.equal(choice.id, example.id);
    assert(Math.abs(choice.durationMs - example.durationMs) < 5, example.id + ' duration ' + choice.durationMs);
    let peak = 0,
        total = 0;
    const count = example.frames.length - 1;
    for (let i = 1; i <= count; i++) {
        const result = controller.step(choice.durationMs / count);
        const error = result.pose.reduce((err, v, j) => (j % 7 < 3 ? err + (v - example.frames[i][j]) ** 2 : err), 0);
        total += error;
        peak = Math.max(peak, error);
    }
    const rms = Math.sqrt(total / count / model.rig.length);
    const worst = Math.sqrt(peak / model.rig.length);
    console.log(example.id, 'rms', rms.toFixed(4), 'peak', worst.toFixed(4));
    // 정답 궤적을 복원하지 못한 모델로 기존 파일을 덮어쓰지 않는다.
    assert(rms < 0.04 && worst < 0.15, example.id + ' 자세 복원 오차 초과');
}

// 주기 동작은 양 끝을 연결해 평활화한다. 공격·피격 같은 단발 동작에는 적용하지 않는다.
function smoothCycle(frames) {
    const count = frames.length - 1;
    return frames.map((frame, i) => {
        const result = structuredClone(frame);
        let weight = 1;
        for (let d = 1; d <= 5; d++) {
            for (const sign of [-1, 1]) {
                const other = frames[(i + count + d * sign) % count];
                const w = 1 - d / 6;
                weight += w;
                result[0][1] += ((other[0][1] - result[0][1]) * w) / weight;
                for (let j = 1; j < result.length; j++) {
                    result[j] = new three.Quaternion()
                        .fromArray(result[j])
                        .slerp(new three.Quaternion().fromArray(other[j]), w / weight)
                        .toArray();
                }
            }
        }
        return result;
    });
}

const gaitOnly = process.argv.includes('--warden-gait');
const gait = new Set(['stepLeft', 'stepRight', 'backLeft', 'backRight']);
for (const name of gaitOnly ? ['warden'] : ['knight', 'warden']) {
    const boss = name === 'warden';
    const source = boss ? rigs.boss : rigs.hero;
    const models = gaitOnly ? (await load('../assets/warden.json.gz')).models : {};
    const combat = combatClips(source, boss, references);
    const neutral = combat.idle ?? references.idle;
    const { rig, convert } = makeSkeleton(source, boss, neutral.frames[0], !combat.idle);
    for (const [id, clip] of Object.entries({ ...references, ...combat })) {
        if (gaitOnly && !gait.has(id)) {
            continue;
        }
        const samples = id === 'run' || id === 'idle' || gait.has(id) ? smoothCycle(clip.frames) : clip.frames;
        const frames = samples.map((frame, k) => {
            // 맨손 조깅의 팔 흔들림을 그대로 쓰면 정지할 때 검이 얼굴 앞을 가로지른다.
            if (!boss && id === 'run') {
                const running = new three.Quaternion();
                const standing = new three.Quaternion();
                const parent = new three.Quaternion();
                for (const joint of ['Body', 'Torso', 'Arm R', 'Forearm R', 'Weapon']) {
                    const index = 1 + source.joints.findIndex((j) => j.name === joint);
                    assert(index > 0, joint);
                    running.multiply(new three.Quaternion().fromArray(frame[index]));
                    standing.multiply(new three.Quaternion().fromArray(neutral.frames[0][index]));
                    const target = running.clone();
                    if (joint !== 'Body' && joint !== 'Torso') {
                        target.slerp(standing, 0.78);
                        frame[index] = parent.clone().invert().multiply(target).toArray();
                    }
                    parent.copy(target);
                }
            }
            // 발바닥 고정과 공중 자세가 전환될 때 허리 높이의 불연속을 완화한다.
            if (id === 'land' || id === 'takeoff') {
                const points = clip.frames.slice(Math.max(0, k - 4), k + 5);
                const y = points.reduce((sum, p) => sum + p[0][1], 0) / points.length;
                const adjusted = [[0, y, 0], ...frame.slice(1)];
                return convert(adjusted, true).data;
            }
            if (boss && id === 'slash') {
                const w = Math.exp(-(((k / (clip.frames.length - 1) - 0.324) / 0.105) ** 2));
                const adjusted = structuredClone(frame);
                adjusted[0][1] -= 0.135 * w;
                adjusted[3] = new three.Quaternion()
                    .setFromAxisAngle(new three.Vector3(1, 0, 0), -0.61 * w)
                    .multiply(new three.Quaternion().fromArray(frame[3]))
                    .toArray();
                return convert(adjusted, true).data;
            }
            return convert(frame, !Object.hasOwn(combat, id)).data;
        });
        const example = { id, goal: [0], durationMs: clip.seconds * 1000, frames };
        const model = fit(rig, example);
        const compact = JSON.parse(
            JSON.stringify(model, (_, v) => (typeof v === 'number' ? Number(v.toPrecision(7)) : v)),
        );
        validate(compact, example);
        models[id] = compact;
    }
    const bytes = gzipSync(JSON.stringify({ models }), { level: 9 });
    await writeFile(new URL('../assets/' + name + '.json.gz', import.meta.url), bytes);
    console.log(name, Object.keys(models).length, bytes.length);
}
