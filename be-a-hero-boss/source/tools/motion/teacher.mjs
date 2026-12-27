import * as T from 'three';

// 관절 번호, 중심 오프셋, 길이, 반지름(m), 질량(kg)
export function makeSkeleton(source, boss, neutral, external) {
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
    const rest = convert(neutral, external);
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
