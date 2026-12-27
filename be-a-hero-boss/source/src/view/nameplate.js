// 석상 발치에 새겨지는 영웅의 이름입니다. 앞을 가리는 물체에는 가려집니다.
import * as THREE from 'three';
import { NAME_LIMIT } from '../records.js';
import { place, toLinear, turn } from './space.js';

const MOST = { width: 1.3, height: 0.24 };
const FONT_SIZE = 96;
const PADDING = 12;
const FONT = `700 ${FONT_SIZE}px 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif`;
const COLOR = [1, 224 / 255, 138 / 255].map((channel) => toLinear(channel * 1.5));
/** 기념비 앞 비스듬한 돌판의 자리와 기울기 */
const SLAB = { x: 560, y: 323, height: 0.42, forward: 0.84, pitch: 38, lift: 0.064 };

export class Nameplate {
    #shown = null;

    constructor() {
        this.canvas = document.createElement('canvas');
        // 이름을 바꿔도 워밍업한 캔버스와 GPU 텍스처의 크기를 유지합니다.
        this.canvas.width = NAME_LIMIT * FONT_SIZE + 2 * PADDING;
        this.canvas.height = Math.ceil(FONT_SIZE * 1.4);
        this.material = new THREE.MeshBasicMaterial({
            color: new THREE.Color(...COLOR),
            transparent: true,
            depthWrite: false,
            fog: false,
            side: THREE.DoubleSide,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
        });
        this.material.alphaMap = this.#createTexture();
        this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.material);
        turn(SLAB.pitch, 0, 0, this.mesh.quaternion);
        this.mesh.position.set(0, 0, SLAB.lift).applyQuaternion(this.mesh.quaternion);
        this.mesh.position.add(place(SLAB.x, SLAB.y, SLAB.height));
        this.mesh.position.z += SLAB.forward;
    }

    #createTexture() {
        const TEXTURE = new THREE.CanvasTexture(this.canvas);
        TEXTURE.anisotropy = 8;
        return TEXTURE;
    }

    show(name, alpha = 1) {
        this.material.opacity = alpha;
        this.mesh.visible = alpha > 0;
        if (this.#shown === name) {
            return;
        }
        this.#shown = name;
        const PEN = this.canvas.getContext('2d');
        PEN.font = FONT;
        const WIDTH = Math.min(this.canvas.width - 2 * PADDING, Math.max(1, Math.ceil(PEN.measureText(name).width)));
        // 글자의 진하기는 초록 칸으로 읽힙니다.
        PEN.fillStyle = 'black';
        PEN.fillRect(0, 0, this.canvas.width, this.canvas.height);
        PEN.fillStyle = 'white';
        PEN.textAlign = 'center';
        PEN.textBaseline = 'middle';
        PEN.fillText(name, this.canvas.width / 2, this.canvas.height * 0.55, WIDTH);
        const SCALE = Math.min(MOST.width / WIDTH, MOST.height / FONT_SIZE);
        const PANEL_WIDTH = WIDTH + 2 * PADDING;
        this.mesh.scale.set(PANEL_WIDTH * SCALE, this.canvas.height * SCALE, 1);
        const TEXTURE = this.material.alphaMap;
        TEXTURE.repeat.x = PANEL_WIDTH / this.canvas.width;
        TEXTURE.offset.x = (1 - TEXTURE.repeat.x) / 2;
        TEXTURE.needsUpdate = true;
    }
}
