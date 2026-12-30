import * as THREE from 'three';
import { place } from './space.js';

// Stone steps, brass bands and the broken arch share a single draw call.
export function createAltar(parent, x, y) {
    const altar = new THREE.Group();
    altar.position.copy(place(x, y));
    parent.add(altar);
    const stone = 0x494445,
        dark = 0x252329,
        brass = 0xc38c44;
    const blocks = [
        [0, 0.08, 0, 2.65, 0.16, 0.75, dark],
        [0, 0.21, 0, 2.43, 0.12, 0.69, stone],
        [0, 0.48, 0, 1.27, 0.46, 0.61, dark],
        [0, 0.63, 0, 1.3, 0.06, 0.64, brass],
        [0, 0.78, 0, 1.56, 0.19, 0.74, stone],
        [0, 1.29, -0.22, 0.83, 0.86, 0.2, dark],
        [0, 1.38, -0.03, 0.52, 0.52, 0.14, brass, Math.PI / 4],
        [0, 1.38, 0.06, 0.42, 0.42, 0.14, dark, Math.PI / 4],
    ];
    for (const side of [-1, 1]) {
        const post = side * 1.02;
        blocks.push(
            [side * 0.49, 1.37, -0.19, 0.16, 1.34, 0.24, stone, -side * 0.24],
            [side * 0.63, 1.96, -0.19, 0.19, 0.16, 0.27, brass, -side * 0.24],
            [post, 0.56, 0, 0.27, 0.72, 0.31, dark],
            [post, 0.72, 0, 0.31, 0.08, 0.34, brass],
            [post, 0.93, 0, 0.47, 0.2, 0.47, stone],
            [post, 1.03, 0, 0.5, 0.07, 0.5, brass],
        );
    }
    const body = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial(), blocks.length);
    const part = new THREE.Object3D();
    blocks.forEach(([px, py, pz, w, h, d, color, tilt = 0], i) => {
        part.position.set(px, py, pz);
        part.scale.set(w, h, d);
        part.rotation.z = tilt;
        part.updateMatrix();
        body.setMatrixAt(i, part.matrix);
        body.setColorAt(i, new THREE.Color(color));
    });
    body.castShadow = body.receiveShadow = true;
    const fire = new THREE.InstancedMesh(new THREE.OctahedronGeometry(), new THREE.MeshBasicMaterial(), 7);
    fire.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < fire.count; i++) {
        fire.setColorAt(i, new THREE.Color(i === 0 ? 0xff4d23 : i % 3 === 1 ? 0xff581e : 0xffcf65).multiplyScalar(2));
    }
    altar.add(body, fire);
    return (time) => {
        const pulse = 0.23 + 0.025 * Math.sin(3 * time);
        part.position.set(0, 1.38, 0.19);
        part.rotation.set(0, time, 0);
        part.scale.set(0.14, pulse, 0.14);
        part.updateMatrix();
        fire.setMatrixAt(0, part.matrix);
        for (let i = 1; i < fire.count; i++) {
            const side = i > 3 ? 1 : -1;
            const core = i % 3 === 1;
            const height = (core ? 0.34 : 0.23) + 0.07 * Math.sin(time * 8 + i * 2);
            part.position.set(side * 1.02 + (core ? 0 : i % 3 ? -0.09 : 0.09), 1.05 + height * 0.66, core ? 0 : 0.11);
            part.rotation.z = 0.15 * Math.cos(time * 5 + i);
            part.scale.set(core ? 0.22 : 0.11, height, 0.15);
            part.updateMatrix();
            fire.setMatrixAt(i, part.matrix);
        }
        fire.instanceMatrix.needsUpdate = true;
    };
}
