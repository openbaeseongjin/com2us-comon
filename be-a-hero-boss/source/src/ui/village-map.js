// 마을 지도입니다. 마을 사람과 시설, 북문, 내 위치를 사냥터 지도와 같은 표시로 그립니다.
import { EXITS, LANDMARKS, START } from '../sim/village.js';
import { SCALE } from '../sim/world-map.js';
import { dot } from './hunt-ui.js';

/** 지도 왼쪽 위의 마을 좌표와 축척(지도 픽셀 / 마을 픽셀) */
const VIEW = { x: 160, y: 24, scale: 0.56 };
const COLORS = { ground: '#3c4631', road: '#8c7b58', house: '#1d211c', npc: '#ffdb8b', site: '#b9bfae' };
const ROAD_HALF_WIDTH = 130;
/** 작은 화면에서도 지켜야 할 글자 크기(CSS 픽셀) */
const MIN_FONT = 11;
const FONT = 27;
const NAMES = {
    smith: { text: '대장간', npc: true },
    elder: { text: '마을지기', npc: true },
    altar: { text: '제단' },
    monument: { text: '기념비' },
    graves: { text: '묘지' },
};

const toMap = ({ x, y }) => ({ x: (x - VIEW.x) * VIEW.scale, y: (y - VIEW.y) * VIEW.scale });

export class VillageMap {
    #static = document.createElement('canvas');
    #blocks;
    #drawn;

    /** @param {HTMLCanvasElement} canvas */
    constructor(canvas) {
        this.canvas = canvas;
        this.#static.width = canvas.width;
        this.#static.height = canvas.height;
    }

    #paintTown(blocks) {
        const ctx = this.#static.getContext('2d');
        const { width, height } = this.#static;
        ctx.fillStyle = COLORS.ground;
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = COLORS.road;
        ctx.fillRect(toMap({ x: START.x - ROAD_HALF_WIDTH, y: 0 }).x, 0, 2 * ROAD_HALF_WIDTH * VIEW.scale, height);
        ctx.fillStyle = COLORS.house;
        for (const { x, z, w, d } of blocks) {
            const at = toMap({ x: START.x + SCALE * (x - w / 2), y: START.y + SCALE * (z - d / 2) });
            ctx.fillRect(at.x, at.y, w * SCALE * VIEW.scale, d * SCALE * VIEW.scale);
        }
    }

    /**
     * @param {{ x: number, z: number, w: number, d: number }[]} blocks
     * @param {{ x: number, y: number, angle: number }} hero
     * @param {string | undefined} nearby 지금 말을 걸 수 있는 곳
     */
    draw(blocks, hero, nearby) {
        const { canvas } = this;
        const key = [hero.x.toFixed(1), hero.y.toFixed(1), hero.angle.toFixed(2), nearby, canvas.clientWidth].join();
        if (this.#blocks === blocks && this.#drawn === key) {
            return;
        }
        if (this.#blocks !== blocks) {
            this.#blocks = blocks;
            this.#paintTown(blocks);
        }
        this.#drawn = key;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(this.#static, 0, 0);
        for (const exit of EXITS) {
            dot(ctx, toMap(exit), 19, COLORS.npc, 'gate');
        }
        const size = Math.max(FONT, (MIN_FONT * canvas.width) / (canvas.clientWidth || canvas.width));
        ctx.textBaseline = 'top';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 6;
        ctx.strokeStyle = '#151510';
        for (const site of LANDMARKS) {
            const name = NAMES[site.id];
            if (!name) {
                continue;
            }
            const at = toMap(site);
            const color = name.npc ? COLORS.npc : COLORS.site;
            dot(ctx, at, name.npc ? 11 : 14, color, name.npc ? 'circle' : 'drop');
            ctx.font = `${name.npc || site.id === nearby ? 700 : 500} ${size}px 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif`;
            ctx.fillStyle = site.id === nearby ? '#ffffff' : color;
            // 이름이 가운데 길의 내 위치를 가리지 않도록 바깥쪽으로 씁니다.
            const left = site.x < START.x;
            ctx.textAlign = left ? 'right' : 'left';
            const x = at.x + (left ? 18 : -18);
            ctx.strokeText(name.text, x, at.y + 13);
            ctx.fillText(name.text, x, at.y + 13);
        }
        dot(ctx, { ...toMap(hero), angle: hero.angle }, 17, '#7df4ed', 'hero');
    }
}
