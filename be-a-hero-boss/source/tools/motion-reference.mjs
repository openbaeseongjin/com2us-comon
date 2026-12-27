// 학습 전 비교용 기록. 게임이 실제로 사용하는 전투 실행부와 용사 뼈대를 그대로 구동한다.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { Line3, Vector3 } from 'three';
import { createBattle } from '../src/sim/core.js';
import {
    FRAME_BYTES,
    DISPLAY_DELAY_MS,
    HIT_STOP_SPEED,
    TICK_TIME,
    TICK_RATE,
    applyTrail,
    createView,
    readFrame,
} from '../src/sim/frame.js';
import { PHYSICS_HZ } from '../src/sim/physics.js';
import { createSimulationRuntime } from '../src/sim/runtime.js';
import { Assets } from '../src/view/assets.js';
import { BattleMotion } from '../src/view/battle-motion.js';
import { createHero, Materials } from '../src/view/cast.js';
import { metres, place } from '../src/view/space.js';
import { channels, landmarks, loadReferences } from './motion/landmarks.mjs';

const load = async (type) => gunzipSync(await readFile(new URL(`../assets/models.${type}.gz`, import.meta.url)));
const models = JSON.parse(await load('json'));
const controllers = {
    hero: JSON.parse(gunzipSync(await readFile(new URL('../assets/knight.json.gz', import.meta.url)))).models,
    boss: JSON.parse(gunzipSync(await readFile(new URL('../assets/warden.json.gz', import.meta.url)))).models,
};
const assets = new Assets(models, await load('bin'), {});
const source = models.rigs.hero;
const joints = source.joints.map((joint) => joint.name);
const blade = source.parts.find(([, material]) => material === 'HeroBlade');
assert(blade && joints[blade[2]] === 'Weapon', '용사 검날과 Weapon 관절의 연결을 확인하세요.');
const [mesh, material, joint] = blade;
const geometry = assets.merge([{ mesh, material, joint }], { skinned: true });
geometry.computeBoundingBox();
const { min, max } = geometry.boundingBox;
// 검날은 무기 로컬 +Y축 방향이다. 손잡이와 가드는 제외한다.
const bladeAxis = new Line3(new Vector3(0, min.y, 0), new Vector3(0, max.y, 0));
const radius = metres(createBattle().boss.radius);
const sampleHz = PHYSICS_HZ;
const framesPerTick = sampleHz / TICK_RATE;
assert(Number.isInteger(framesPerTick));

// 입력 문자는 기술을 강제로 지정하지 않는다. 평타 횟수와 후속타는 본편 규칙이 결정한다.
const routes = ['LLLL', 'R', 'LR', 'LRR', 'LLR', 'LLRR', 'LLLR', 'LLLRR', 'LLLLR'];
const cases = routes.map((keys) => ({ id: keys, keys, variant: 1 }));
for (const variant of [1, 2, 3]) {
    cases.push({ id: 'air-' + variant, keys: variant === 3 ? 'JRR' : 'JR', variant });
}
const actions = { L: 'attackPressed', R: 'heavyPressed', J: 'jump' };

function sample(rig, origin, target, previous) {
    const point = (p) => p.clone().sub(origin).toArray();
    const bladeNow = bladeAxis.clone().applyMatrix4(rig.joints.weapon.matrixWorld);
    const sole = (foot) => point(foot.localToWorld(new Vector3(0, -rig.sole, -rig.sole)));
    const rotations = [rig.root, ...rig.nodes].map(({ quaternion }, i) => {
        const q = quaternion.toArray();
        // q와 -q는 같은 회전이다. 연속 표본의 부호가 갑자기 뒤집히지 않도록 한다.
        const last = previous?.rotations[i];
        return last && q.reduce((sum, v, k) => sum + v * last[k], 0) < 0 ? q.map((v) => -v) : q;
    });
    const pose = {
        root: point(rig.root.position),
        body: rig.joints.body.position.toArray(),
        rotations,
        bladeBase: point(bladeNow.start),
        bladeTip: point(bladeNow.end),
        footL: sole(rig.joints.footL),
        footR: sole(rig.joints.footR),
    };
    // 파수꾼의 수직 중심축까지 수평 거리. 실제 메시 충돌이나 피해 판정과 구별한다.
    bladeNow.start.y = bladeNow.end.y = 0;
    const nearest = bladeNow.closestPointToPoint(target, true, new Vector3());
    pose.radialGap = nearest.distanceTo(target) - radius;
    return pose;
}

function capture({ id, keys, variant }, distance) {
    const motion = new BattleMotion(controllers);
    const actor = createHero(assets, new Materials(assets, { value: 0 }));
    const bytes = new Uint8Array(FRAME_BYTES);
    const view = createView();
    const frames = [];
    const events = [];
    const inputs = [];
    let tick = 0;
    const runtime = createSimulationRuntime(
        {
            publish: (write) => write(bytes),
            emitFrameBoundary() {},
            emit: ({ events: batch }) => {
                for (const { type, damage, heavy, move } of batch) {
                    events.push({ tick, type, damage, heavy, move });
                }
            },
        },
        { manual: true },
    );
    try {
        runtime.command({ type: 'start' });
        runtime.command({ type: 'variant', n: variant });
        runtime.command({
            type: 'arrange',
            hero: { x: 560, y: 588 },
            boss: {
                x: 560,
                y: 588 - distance,
                state: 'recovery',
                durationMs: 10000,
                timerMs: 10000,
            },
        });
        readFrame(bytes, view);
        actor.view.reset(view);
        actor.view.tick(view, 0, motion.hero);
        const read = landmarks(actor.rig.joints);
        const origin = actor.rig.root.position.clone();
        const target = place(view.boss.x, view.boss.y);
        let elapsed = 0;
        let delayMs = 0;
        for (let frame = 0; frame <= 3 * sampleHz; frame++) {
            const phase = frame % framesPerTick;
            if (frame && phase === 0) {
                tick++;
                const key = keys[inputs.length];
                const ready = delayMs === 0 || TICK_TIME.fires(elapsed, delayMs) > 0;
                if (delayMs > 0) {
                    elapsed = TICK_TIME.every(elapsed, delayMs);
                }
                if (key && ready) {
                    inputs.push({ tick, key });
                    runtime.command({ type: 'input', value: { heading: 0, [actions[key]]: true } });
                    delayMs = key === 'J' ? 300 : key === 'L' || variant === 3 ? 250 : 500;
                }
                runtime.command({ type: 'advance', ticks: 1 });
            }
            readFrame(bytes, view);
            const elapsedMs = (phase * 1000) / sampleHz;
            applyTrail(view, view.sampleTimeMs + elapsedMs - DISPLAY_DELAY_MS);
            const slow = Math.min(1 / sampleHz, Math.max(0, view.hitStopMs - elapsedMs) / 1000);
            const dt = frame ? 1 / sampleHz : 0;
            const actionDt = dt - slow * (1 - HIT_STOP_SPEED);
            motion.update(view, dt, actionDt);
            actor.view.tick(view, actionDt, motion.hero);
            const pose = sample(actor.rig, origin, place(view.boss.x, view.boss.y), frames.at(-1));
            pose.motion = motion.hero.action;
            pose.landmarks = read();
            frames.push(pose);
        }
        const swings = events
            .filter((e) => e.type === 'swing')
            .map((e) => (e.heavy ? 'R' : 'L'))
            .join('');
        assert.equal(swings, keys.replace('J', ''), id + ' 입력과 실제 공격 불일치');
        assert.equal(view.hero.air, 0, id + ' 착지 실패');
        const overlaps = [];
        for (const [i, pose] of frames.entries()) {
            if (pose.radialGap > 0) {
                continue;
            }
            if (overlaps.at(-1)?.end === i - 1) {
                overlaps.at(-1).end = i;
            } else {
                overlaps.push({ start: i, end: i });
            }
        }
        return {
            id: id + '-' + metres(distance) + 'm',
            variant,
            inputs,
            target: target.sub(origin).toArray(),
            events,
            overlaps,
            frames,
        };
    } finally {
        motion.dispose();
        runtime.close();
    }
}

const clips = cases.flatMap((route) => [80, 360].map((distance) => capture(route, distance)));
const output = new URL('../artifacts/', import.meta.url);
const references = await loadReferences(sampleHz);
const data = { version: 1, sampleHz, tickHz: TICK_RATE, radius, joints: source.joints, channels, references, clips };
const json = JSON.stringify(data, (key, value) => {
    if (typeof value !== 'number') {
        return value;
    }
    assert(Number.isFinite(value), key + ' 값이 유효하지 않습니다.');
    return Number(value.toFixed(6));
});
await mkdir(output, { recursive: true });
await writeFile(new URL('sword-motion.json', output), json);
console.table(
    clips.map(({ id, events, frames, overlaps }) => ({
        동작: id,
        피해프레임: events
            .filter((e) => e.type === 'hit')
            .map((e) => e.tick * framesPerTick)
            .join(', '),
        수평겹침: overlaps.map(({ start, end }) => start + '–' + end).join(', '),
        최소간격m: Math.min(...frames.map((f) => f.radialGap)).toFixed(3),
    })),
);
console.log('artifacts/sword-motion.json', references.length, '개 외부 자료와', clips.length, '개 본편 기록');
