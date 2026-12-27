// 학습 전용으로 용사와 파수꾼의 기존 동작을 표본화한다.
import * as T from 'three';
import { ATTACKS, SMASH, BOSS_ATTACKS, PARRY, createBattle } from '../../src/sim/core.js';
import { HeroView } from '../../src/view/hero-view.js';
import { BossView } from '../../src/view/boss-view.js';
import { CharacterRig } from '../../src/view/rig.js';

const glow = () => ({ value: new T.Color() });
function sample(source, boss) {
    const rig = new CharacterRig(
        source,
        source.joints.map(() => new T.Bone()),
        boss ? 0.12 : 0.06,
    );
    const actor = boss
        ? new BossView(rig, { flash: glow(), ember: glow() }, new T.PointLight())
        : new HeroView(rig, glow());
    const scene = createBattle();
    const body = boss ? scene.boss : scene.hero;
    body.angle = -Math.PI / 2;
    actor.reset(scene);
    actor.tick(scene, 0);
    return (seconds, adjust, lead = 0) => {
        const count = Math.max(2, Math.round(seconds * 60));
        const frames = [];
        for (let i = 0; i <= count; i++) {
            const time = (seconds * i) / count;
            adjust(body, time);
            const dt = i ? seconds / count : lead;
            scene.time += dt;
            actor.tick(scene, dt);
            const root = rig.joints.body.getWorldPosition(new T.Vector3()).sub(rig.root.position);
            const rotations = rig.nodes.map((node, j) =>
                j === 0 ? node.getWorldQuaternion(new T.Quaternion()).toArray() : node.quaternion.toArray(),
            );
            frames.push([root.toArray(), ...rotations]);
        }
        return { seconds, frames };
    };
}

export function combatClips(source, boss) {
    const clips = {};
    if (boss) {
        for (const [pattern, skill] of Object.entries(BOSS_ATTACKS)) {
            const record = sample(source, true);
            for (const state of ['windup', 'active', 'recovery']) {
                // 충격파가 발사되면 이전 준비 자세가 남지 않도록 시작 자세를 미리 안정화한다.
                const seconds = skill[state] ?? 0.45;
                clips[pattern + '-' + state] = record(
                    seconds,
                    (b, t) => {
                        Object.assign(b, { state, pattern, duration: seconds, timer: seconds - t });
                    },
                    pattern === 'wave' && state === 'active' ? 4 / 60 : 0,
                );
            }
        }
        clips.stagger = sample(source, true)(
            PARRY.stagger,
            (b, t) => {
                Object.assign(b, {
                    state: 'recovery',
                    parried: true,
                    duration: PARRY.stagger,
                    timer: PARRY.stagger - t,
                });
            },
            1 / 30,
        );
    } else {
        function strike(heavy, index, skill) {
            return sample(source, false)(skill.duration, (h, time) => {
                h.reach = heavy ? index : 0;
                h.chain = heavy ? 0 : index;
                h.attack = { time, duration: skill.duration, heavy, angle: h.angle };
            });
        }
        for (let n = 1; n <= 4; n++) {
            clips['light' + n] = strike(false, n, ATTACKS.light);
        }
        SMASH.forEach((skill, i) => {
            clips['smash' + i] = strike(true, i, skill);
        });
        clips.parry = sample(source, false)(PARRY.recovery, (h, t) => {
            h.parry = Math.max(0, PARRY.window - t);
            h.parryRecovery = PARRY.recovery - t;
        });
        for (let n = 1; n <= 3; n++) {
            clips['air' + n] = sample(source, false)([0.18, 0.28, 0.15][n - 1], (h) => {
                h.air = n + 1;
            });
        }
    }
    return clips;
}

// 관절 번호, 중심 오프셋, 길이, 반지름(m), 질량(kg)
export function makeSkeleton(source, boss, neutral) {
    const scale = boss ? 1.42 / 0.84 : 1;
    const spec = [
        [1, 0, 0.29, 0.14, 9],
        [2, 0.286, 0.54, 0.18, 13],
        [3, -0.21, 0.42, 0.086, 6],
        [4, -0.21, 0.42, 0.086, 6],
        [5, 0.1, 0.3, 0.125, 4],
        [6, -0.145, 0.29, 0.064, 2.2],
        [7, -0.145, 0.29, 0.064, 2.2],
        [9, -0.18, 0.36, 0.067, 3],
        [10, -0.18, 0.36, 0.067, 3],
        [11, -0.155, 0.31, 0.057, 1.6],
        [12, -0.155, 0.31, 0.057, 1.6],
        [13, 0.01, 0.13, 0.058, 1],
        [14, 0.01, 0.13, 0.058, 1],
        [15, 0.55, 1.18, 0.035, 1.6],
    ];
    function convert(frame, external) {
        const positions = [],
            rotations = [];
        // 수평 이동과 공중 높이는 전투가 정한다. 허리 높이의 변화만 남긴다.
        source.joints.forEach(({ position, parent }, j) => {
            const q = new T.Quaternion().fromArray(frame[j + 1]).normalize();
            if (parent < 0) {
                positions.push(new T.Vector3(0, frame[0][1] * (external ? scale : 1), 0));
                rotations.push(q);
            } else {
                positions.push(
                    new T.Vector3().fromArray(position).applyQuaternion(rotations[parent]).add(positions[parent]),
                );
                rotations.push(rotations[parent].clone().multiply(q));
            }
        });
        const data = spec.flatMap(([j, d]) => {
            const center = new T.Vector3(0, d, 0).applyQuaternion(rotations[j]).add(positions[j]);
            return [...center.toArray(), ...rotations[j].toArray()];
        });
        return { data, positions };
    }
    if (boss) {
        for (const part of spec) {
            part[1] *= scale;
            part[2] *= scale;
            part[3] *= scale;
            part[4] *= 2.7;
            if (part[0] === 15) {
                part[1] = 1.25;
                part[2] = 2.78;
            }
        }
    }
    const rest = convert(neutral, true);
    const rig = spec.map(([j, offset, length, radius, mass], i) => ({
        name: source.joints[j].name,
        parent: j === 2 ? 0 : spec.findIndex((row) => row[0] === source.joints[j].parent),
        anchor: rest.positions[j].toArray(),
        rest: rest.data.slice(7 * i, 7 * i + 7),
        length,
        radius,
        mass,
        friction: 0.15,
        groups: 0x10002,
        j,
        offset,
    }));
    return { rig, convert };
}
