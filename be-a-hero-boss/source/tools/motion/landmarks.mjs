import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AnimationMixer, LoopOnce, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// 본편에 별도 손목 관절이 없어 오른손은 검을 쥔 위치로 측정한다.
const joints = [
    ['hips', 'pelvis'],
    ['legR', 'thigh_r'],
    ['legL', 'thigh_l'],
    ['shinR', 'calf_r'],
    ['shinL', 'calf_l'],
    ['footR', 'foot_r'],
    ['footL', 'foot_l'],
    ['armR', 'upperarm_r'],
    ['armL', 'upperarm_l'],
    ['foreR', 'lowerarm_r'],
    ['foreL', 'lowerarm_l'],
    ['weapon', 'hand_r'],
];
export const channels = joints.flatMap(([name]) => ['x', 'y', 'z'].map((axis) => name + '.' + axis));

export function landmarks(nodes, reverse = false) {
    const points = joints.map(([name, other]) => {
        const node = reverse ? nodes.getObjectByName(other) : nodes[name];
        assert(node, '관절 누락: ' + name);
        return node;
    });
    const origin = points[0].getWorldPosition(new Vector3());
    return () =>
        points.flatMap((node) => {
            const p = node.getWorldPosition(new Vector3()).sub(origin);
            // 외부 모델의 정면은 +Z다. 위쪽 축을 기준으로 180도 회전한다.
            return reverse ? [-p.x, p.y, -p.z] : p.toArray();
        });
}

const names = [
    'Sword_slash',
    'Block_with_the_sword',
    'Idle_with_a_sword',
    'Dodge_roll',
    'Jump_take_off',
    'Jump_in_the_air',
    'Jump_landing',
];

export async function loadReferences(hz) {
    const clips = [];
    for (const id of names) {
        const bytes = await readFile(new URL(id + '.glb', import.meta.url));
        const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
        const [clip] = animations;
        const mixer = new AnimationMixer(scene);
        const action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
        action.clampWhenFinished = true;
        action.play();
        mixer.update(0);
        const read = landmarks(scene, true);
        const count = Math.round(clip.duration * hz);
        const samples = Array.from({ length: count + 1 }, (_, i) => {
            mixer.setTime((clip.duration * i) / count);
            return read();
        });
        clips.push({ id, durationMs: clip.duration * 1000, samples });
    }
    return clips;
}
