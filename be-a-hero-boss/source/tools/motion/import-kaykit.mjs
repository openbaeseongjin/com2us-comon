// KayKit 원본에서 동작에 필요한 관절과 오른손 무기 소켓만 추출한다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as T from 'three';

const bytes = await readFile(process.argv[2]);
assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '60428e3abc09ba83e595d256e3af8c5c976b46cdae599f0802fc82b4a3445168',
);
const len = bytes.readUInt32LE(12);
const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + len));
for (const n of gltf.nodes) {
    delete n.mesh;
    delete n.skin;
}
for (const k of ['meshes', 'images', 'textures', 'materials', 'skins']) {
    delete gltf[k];
}
gltf.buffers[0].uri = 'data:application/octet-stream;base64,' + bytes.subarray(28 + len).toString('base64');
// Node 22에는 GLTFLoader에서 진행 알림에 사용하는 ProgressEvent가 없다.
globalThis.ProgressEvent ??= class {};
const { scene, animations } = await new GLTFLoader().parseAsync(JSON.stringify(gltf), '');
scene.rotation.y = Math.PI;
const mixer = new T.AnimationMixer(scene);
const node = (name) => scene.getObjectByName(name.replaceAll('.', ''));
const rot = (name) => node(name).getWorldQuaternion(new T.Quaternion());
const axis = (a) => new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), a);
function play(name) {
    mixer.stopAllAction();
    const clip = T.AnimationClip.findByName(animations, name);
    const action = mixer.clipAction(clip);
    action.setLoop(T.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    mixer.setTime(0);
    return clip.duration;
}

play('T-Pose');
const targets = [
    'hips',
    'chest',
    'upperleg.r',
    'upperleg.l',
    'head',
    'upperarm.r',
    'upperarm.l',
    'lowerleg.r',
    'lowerleg.l',
    'lowerarm.r',
    'lowerarm.l',
    'foot.r',
    'foot.l',
];
// 원본 T자 기준 자세에서 본편의 아래 방향 팔과 다리, 전방 -Z에 맞추는 회전.
const offsets = targets.map((name) => {
    const arm = name.includes('arm');
    const angle = arm ? ((name.endsWith('.r') ? 1 : -1) * Math.PI) / 2 : 0;
    return rot(name).invert().multiply(axis(angle));
});
function capture() {
    const pose = targets.map((name, i) => rot(name).multiply(offsets[i]).normalize().toArray());
    // 두 모델 모두 검의 길이 방향이 +Y다.
    pose.push(rot('handslot.r').normalize().toArray());
    return pose;
}

const library = {};
for (const clip of animations.filter((c) =>
    /^[12]H_Melee_Attack_|^(Hit_B|Spellcast_Raise|Walking_B|2H_Melee_Idle)$/.test(c.name),
)) {
    const seconds = play(clip.name);
    const intervals = Math.round(seconds * 60);
    library[clip.name] = Array.from({ length: intervals + 1 }, (_, i) => {
        mixer.setTime((i * seconds) / intervals);
        return capture();
    });
}
const json = JSON.stringify(library, (_, v) => (typeof v === 'number' ? Number(v.toFixed(7)) : v));
await writeFile(new URL('kaykit.json.gz', import.meta.url), gzipSync(json, { level: 9 }));
console.log(Object.keys(library));
