import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as T from 'three';
import { PHYSICS_HZ } from '../../src/sim/physics.js';
import { ATTACKS, SMASH, BOSS_ATTACKS, PARRY } from '../../src/sim/core.js';

const bank = JSON.parse(gunzipSync(readFileSync(new URL('kaykit.json.gz', import.meta.url))));
const v = (...args) => new T.Vector3(...args);
const q = () => new T.Quaternion();
const down = v(0, -1, 0);
const targetJoints = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15];
const one = '1H_Melee_Attack_';
const two = '2H_Melee_Attack_';
const chop = one + 'Chop',
    diag = one + 'Slice_Diagonal',
    horizontal = one + 'Slice_Horizontal',
    stab = one + 'Stab';
const overhead = two + 'Chop',
    sweep = two + 'Slice',
    spin = two + 'Spinning',
    thrust = two + 'Stab';
function sample(name, phase) {
    const frames = bank[name];
    if (name === spin) {
        phase -= Math.floor(phase);
    }
    const at = T.MathUtils.clamp(phase, 0, 1) * (frames.length - 1);
    const i = Math.floor(at);
    const a = frames[i],
        b = frames[Math.min(i + 1, frames.length - 1)];
    return a.map((rotation, j) =>
        q()
            .fromArray(rotation)
            .slerp(q().fromArray(b[j]), at - i)
            .normalize(),
    );
}

// 긴 손잡이의 두 지점을 각 팔이 닿는 범위에 놓고 원본 팔꿈치 방향으로 팔을 접는다.
function grip(p, source) {
    const delta = (j) => v(...source.joints[j].position);
    const shoulders = [6, 7].map((j) => delta(j).applyQuaternion(p[2]));
    const lengths = [delta(11).length(), delta(15).length()];
    const tip = (i) =>
        shoulders[i]
            .clone()
            .add(delta(11).applyQuaternion(p[6 + i]))
            .add(delta(15).applyQuaternion(p[11 + i]));
    const half = v(0, lengths[0] * 0.25, 0).applyQuaternion(p[15]);
    const center = tip(0).lerp(tip(1), 0.5);
    const max = lengths[0] + lengths[1] - 0.002;
    for (let n = 0; n < 5; n++) {
        for (let i = 0; i < 2; i++) {
            const origin = shoulders[i].clone().addScaledVector(half, i ? 1 : -1);
            center.sub(origin).clampLength(0.05, max).add(origin);
        }
    }
    for (let i = 0; i < 2; i++) {
        const wrist = center
            .clone()
            .addScaledVector(half, i ? -1 : 1)
            .sub(shoulders[i]);
        const d = wrist.length();
        const dir = wrist.clone().normalize();
        const along = (d * d + lengths[0] ** 2 - lengths[1] ** 2) / (2 * d);
        const pole = down.clone().applyQuaternion(p[6 + i]);
        pole.addScaledVector(dir, -pole.dot(dir)).normalize();
        const elbow = dir
            .multiplyScalar(along)
            .addScaledVector(pole, Math.sqrt(Math.max(0, lengths[0] ** 2 - along ** 2)));
        for (const [j, goal] of [
            [6 + i, elbow],
            [11 + i, wrist.sub(elbow)],
        ]) {
            p[j].premultiply(q().setFromUnitVectors(down.clone().applyQuaternion(p[j]), goal.clone().normalize()));
        }
    }
}
function pose(source, name, phase, boss) {
    const p = source.joints.map(() => q());
    const values = sample(name, phase);
    targetJoints.forEach((j, i) => {
        p[j] = values[i];
    });
    // 원본의 오른쪽 어깨 바깥으로 떨어지는 검을 조준선 쪽으로 돌린다.
    if (name === chop || name === stab) {
        const correction = q().setFromAxisAngle(v(0, 1, 0), name === chop ? 0.37 : 0.19);
        for (const j of [2, 6, 7, 11, 12, 15]) {
            p[j].premultiply(correction);
        }
    }
    if (name === 'Walking_B') {
        // 다리는 보행 궤적을 따르고, 양손과 검은 같은 좌표계에서 대검을 지탱한다.
        const stance = sample('2H_Melee_Idle', phase);
        for (const i of [2, 5, 6, 7, 11, 12, 15]) {
            p[i] = stance[targetJoints.indexOf(i)];
        }
        for (const i of [3, 4, 9, 10, 13, 14]) {
            p[i].slerp(q(), 0.42);
        }
    }
    if (name.startsWith(two) || name === 'Walking_B' || name === '2H_Melee_Idle') {
        grip(p, source);
    }
    const position = (j) => v(...source.joints[j].position);
    const soles = [0, 1].map(
        (i) =>
            position(9 + i)
                .applyQuaternion(p[3 + i])
                .add(position(13 + i).applyQuaternion(p[9 + i])).y,
    );
    const h = (boss ? 0.12 : 0.06) - position(1).y - Math.min(...soles);
    return [
        [0, h, 0],
        ...source.joints.map(({ parent }, i) =>
            (parent < 0 ? p[i] : p[parent].clone().invert().multiply(p[i])).toArray(),
        ),
    ];
}

function mapPhase(t, keys) {
    for (let j = 1; j < keys.length; j++) {
        const [end, b] = keys[j],
            [start, a] = keys[j - 1];
        if (t <= end) {
            return T.MathUtils.lerp(a, b, (t - start) / (end - start));
        }
    }
    return keys.at(-1)[1];
}
function record(source, boss, durationMs, name, keys) {
    const seconds = durationMs / 1000;
    const count = Math.max(3, Math.round(seconds * PHYSICS_HZ));
    const frames = Array.from({ length: count + 1 }, (_, i) => pose(source, name, mapPhase(i / count, keys), boss));
    return { seconds, frames };
}

// 원본의 준비·타격·회수 구간을 전투 판정 시간에 맞춘다. 역방향 구간은 역회전과 올려베기에 쓴다.
function heroClips(source, refs) {
    const clips = {};
    function strike(id, skill, name, begin, contact, end, finish) {
        const { startMs, durationMs } = skill;
        const release = skill.endMs / durationMs;
        const impact = startMs / durationMs;
        clips[id] = record(source, false, durationMs, name, [
            [0, begin],
            [impact, contact],
            [release, end],
            [1, finish],
        ]);
    }
    strike('light1', ATTACKS.light, horizontal, 0.11, 0.232, 0.33, 0.45);
    strike('light2', ATTACKS.light, diag, 0.55, 0.422, 0.36, 0.24);
    strike('light3', ATTACKS.light, stab, 0.17, 0.26, 0.46, 0.72);
    strike('light4', ATTACKS.light, chop, 0.39, 0.545, 0.6, 0.76);
    // 검을 들어 올리는 구간을 압축해 물리 관절이 타격 시점까지 따라올 시간을 준다.
    clips.smash0 = record(source, false, SMASH[0].durationMs, chop, [
        [0, 0.19],
        [0.14, 0.48],
        [0.22, 0.572],
        [0.56, 0.64],
        [1, 0.97],
    ]);
    strike('smash1', SMASH[1], stab, 0.06, 0.24, 0.39, 0.94);
    strike('smash2', SMASH[2], spin, 0, 0.18, 0.82, 1);
    strike('smash3', SMASH[3], overhead, 0.74, 0.544, 0.405, 0.25);
    strike('smash4', SMASH[4], two + 'Spin', 0.04, 0.29, 0.555, 0.99);
    strike('smash5', SMASH[5], thrust, 0.165, 0.26, 0.5, 0.94);
    strike('smash6', SMASH[6], spin, 1.18, 1.01, 0.36, 0.18);
    clips.air1 = record(source, false, 180, overhead, [
        [0, 0.31],
        [0.76, 0.51],
        [1, 0.59],
    ]);
    clips.air2 = record(source, false, 280, sweep, [
        [0, 0.3],
        [0.42, 0.4],
        [1, 0.65],
    ]);
    clips.air3 = record(source, false, 150, diag, [
        [0, 0.53],
        [0.53, 0.42],
        [1, 0.31],
    ]);
    clips.parry = { seconds: PARRY.recoveryMs / 1000, frames: refs.block.frames };
    return clips;
}

// Rotate the hip path, leaving the facing torso, both hands and sword
// untouched. Reversing the foot cycle produces the diagonal retreat.
function directionalWalk(source, walk, yaw, reverse) {
    const hip = 1 + source.joints.findIndex((j) => j.name === 'Hips');
    const turn = q().setFromAxisAngle(v(0, 1, 0), (-yaw * Math.PI) / 180);
    const frames = walk.frames.map((frame) => {
        const result = structuredClone(frame);
        result[hip] = q().fromArray(frame[hip]).premultiply(turn).normalize().toArray();
        return result;
    });
    return { seconds: walk.seconds, frames: reverse ? frames.reverse() : frames };
}

export function combatClips(source, boss, refs) {
    if (!boss) {
        return heroClips(source, refs);
    }
    const cycle = [
        [0, 0],
        [1, 1],
    ];
    const result = {
        idle: record(source, true, 2000, '2H_Melee_Idle', cycle),
        run: record(source, true, 1200, 'Walking_B', cycle),
    };
    result.stepRight = directionalWalk(source, result.run, 65, false);
    result.stepLeft = directionalWalk(source, result.run, -65, false);
    result.backRight = directionalWalk(source, result.run, -42, true);
    result.backLeft = directionalWalk(source, result.run, 42, true);
    // 검을 빼기 시작하는 지점과 타격 종료 지점을 세 구간이 공유한다.
    function attack(pattern, name, windup, active, recovery) {
        const spec = BOSS_ATTACKS[pattern];
        for (const [state, keys] of Object.entries({ windup, active, recovery })) {
            result[pattern + '-' + state] = record(source, true, spec[state + 'Ms'] ?? 450, name, keys);
        }
    }
    attack(
        'cleave',
        sweep,
        [
            [0, 0],
            [0.82, 0.3],
            [1, 0.371],
        ],
        [
            [0, 0.371],
            [0.48, 0.404],
            [1, 0.51],
        ],
        [
            [0, 0.51],
            [1, 1],
        ],
    );
    attack(
        'rush',
        thrust,
        [
            [0, 0.01],
            [0.8, 0.18],
            [1, 0.245],
        ],
        [
            [0, 0.245],
            [0.22, 0.325],
            [1, 0.55],
        ],
        [
            [0, 0.55],
            [1, 1],
        ],
    );
    attack(
        'wave',
        'Spellcast_Raise',
        [
            [0, 0.42],
            [0.69, 0.26],
            [1, 0.13],
        ],
        [
            [0, 0.13],
            [0.09, 0.066],
            [0.25, 0.04],
            [1, 0.025],
        ],
        [
            [0, 0.025],
            [1, 0],
        ],
    );
    attack(
        'smash',
        overhead,
        [
            [0, 0.02],
            [0.7, 0.345],
            [1, 0.49],
        ],
        [
            [0, 0.49],
            [0.55, 0.548],
            [1, 0.619],
        ],
        [
            [0, 0.619],
            [1, 1],
        ],
    );
    attack(
        'cross',
        two + 'Spin',
        [
            [0, 0.02],
            [0.72, 0.22],
            [1, 0.31],
        ],
        [
            [0, 0.31],
            [0.5, 0.44],
            [1, 0.556],
        ],
        [
            [0, 0.556],
            [1, 0.97],
        ],
    );
    result.stagger = record(source, true, PARRY.staggerMs, 'Hit_B', [
        [0, 0],
        [0.3, 0.33],
        [1, 1],
    ]);
    return result;
}
