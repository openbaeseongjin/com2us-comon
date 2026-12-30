// 마을의 이동, 충돌, 장소입니다. 좌표와 규칙은 원본 웹 게임의 village.js와 같습니다(단위 px, y는 아래).

import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
const BOUNDS = { left: 48, right: 1072, top: 48, bottom: 714 };
const PLAYER_RADIUS = 12;
const GRAVE_RADIUS = 12;
const SPEED = 220;

export const GRAVE_SLOTS = 12;

const rect = (x, y, w, h) => ({ x, y, w, h });
const HOUSES = [rect(130, 120, 205, 127), rect(785, 120, 205, 127), rect(120, 568, 180, 103), rect(825, 568, 175, 103)];
const WALLS = [
    ...HOUSES.map(({ x, y, w, h }) => rect(x - 4, y - 5, w + 8, h + 9)),
    // 기념비, 정원 문기둥, 묘지 담, 우물, 사냥터 문
    rect(520, 290, 80, 66),
    rect(827, 252, 106, 30),
    rect(473, 55, 24, 76),
    rect(623, 55, 24, 76),
    rect(68, 329, 220, 10),
    rect(68, 329, 10, 181),
    rect(68, 500, 220, 10),
    rect(278, 329, 10, 55),
    rect(278, 456, 10, 54),
    rect(716, 505, 47, 47),
    rect(1041, 347, 9, 100),
];

/** 등잔 기둥, 나무, 울타리처럼 3D에서 뚫고 지나가면 어색한 것들: x, y, 반지름 */
const PROPS = [
    [488, 165, 7],
    [632, 165, 7],
    [338, 288, 7],
    [816, 353, 7],
    [485, 614, 7],
    [635, 614, 7],
    [351, 243, 12],
    [772, 243, 12],
    [145, 542, 12],
    [995, 546, 12],
    [359, 316, 11],
    [387, 316, 11],
    [732, 316, 11],
    [760, 316, 11],
    [353, 492, 11],
    [381, 492, 11],
    [751, 492, 11],
    [779, 492, 11],
    [371, 104, 11],
    [730, 94, 11],
    [365, 211, 9],
    [750, 215, 9],
    [88, 278, 9],
    [1005, 276, 9],
    [337, 655, 10],
    [783, 651, 10],
    [960, 490, 9],
    [958, 318, 6],
];

export const EXITS = [
    { id: 'boss', x: 560, y: 123, radius: 54, title: '잊힌 자의 정원', action: '회차 기록 보기' },
    { id: 'hunt', x: 1008, y: 395, radius: 62, title: '잿빛 숲', region: 'forest', arrival: { x: 893, y: 395 } },
    { id: 'ruins', x: 560, y: 668, radius: 43, title: '잉걸 폐허', region: 'ruins', arrival: { x: 560, y: 576 } },
];
export const LANDMARKS = [
    ...EXITS,
    { id: 'monument', x: 560, y: 325, radius: 104, action: '영웅 기록 보기' },
    { id: 'graves', x: 300, y: 420, radius: 82, action: '무덤 기록 보기' },
    { id: 'elder', x: 427, y: 552, radius: 76, action: '마을지기와 대화하기' },
    { id: 'smith', x: 234, y: 283, radius: 65, action: '대장간 · 제작과 강화' },
    { id: 'altar', x: 880, y: 297, radius: 65, action: '마왕의 제단 · 무기 헌납' },
];

export const START = { x: 560, y: 576 };
/** 길을 막은 기둥이나 모서리를 옆으로 이만큼(px)까지 비켜 갑니다. */
const SLIDE = { step: 4, most: 20, pace: 0.8 };

/** 기존 규칙과 같은 자릿수를 얻으려고 Math.hypot 대신 이 식을 씁니다. */
const length = (x, y) => Math.sqrt(x * x + y * y);
const graveSlot = (i) => ({ x: 105 + (i % 4) * 48, y: 369 + Math.floor(i / 4) * 48 });

export class Village {
    // Public navigation geometry already used by the visible village map.
    // Expose a read-only-by-copy shape contract, not opponent/private state.
    static navigationGeometry(graves = 0) {
        return {
            bounds: { ...BOUNDS },
            walls: WALLS.map((wall) => ({ ...wall })),
            circles: [
                ...PROPS.map(([x, y, radius]) => ({ x, y, radius })),
                ...Array.from({ length: Math.min(graves, GRAVE_SLOTS) }, (_, i) => ({
                    ...graveSlot(i),
                    radius: GRAVE_RADIUS,
                })),
            ],
        };
    }
    timeMs = 0;
    x = START.x;
    y = START.y;
    angle = -Math.PI / 2;
    walk = 0;

    constructor({ x = START.x, y = START.y } = {}) {
        this.x = x;
        this.y = y;
    }

    #isWalkable(x, y, graves) {
        const R = PLAYER_RADIUS;
        if (x - R < BOUNDS.left || x + R > BOUNDS.right || y - R < BOUNDS.top || y + R > BOUNDS.bottom) {
            return false;
        }
        for (const WALL of WALLS) {
            const NEAR_X = Math.max(WALL.x, Math.min(x, WALL.x + WALL.w));
            const NEAR_Y = Math.max(WALL.y, Math.min(y, WALL.y + WALL.h));
            if (length(x - NEAR_X, y - NEAR_Y) < R) {
                return false;
            }
        }
        if (PROPS.some(([px, py, radius]) => length(x - px, y - py) < R + radius)) {
            return false;
        }
        for (let i = 0; i < Math.min(graves, GRAVE_SLOTS); i++) {
            const SLOT = graveSlot(i);
            if (length(x - SLOT.x, y - SLOT.y) < R + GRAVE_RADIUS) {
                return false;
            }
        }
        return true;
    }

    advance(moveX, moveY, dtMs, graves) {
        const DT = dtMs / 1000;
        this.timeMs += dtMs;
        const LENGTH = length(moveX, moveY);
        if (LENGTH === 0) {
            this.walk = 0;
            return;
        }
        const DX = (moveX / LENGTH) * SPEED * DT;
        const DY = (moveY / LENGTH) * SPEED * DT;
        this.angle = M.atan2(moveY, moveX);
        const [FROM_X, FROM_Y] = [this.x, this.y];
        if (this.#isWalkable(this.x + DX, this.y, graves)) {
            this.x += DX;
        }
        if (this.#isWalkable(this.x, this.y + DY, graves)) {
            this.y += DY;
        }
        if (this.x === FROM_X && this.y === FROM_Y) {
            this.#slide(DX, DY, graves);
        }
        this.walk += DT * 10;
    }

    /** 기둥이나 모서리에 걸리면 앞이 트이는 쪽으로 비켜 갑니다. 평평한 벽 앞에서는 멈춥니다. */
    #slide(dx, dy, graves) {
        const STEP = length(dx, dy);
        if (STEP === 0) {
            return;
        }
        const [SIDE_X, SIDE_Y] = [-dy / STEP, dx / STEP];
        for (let reach = SLIDE.step; reach <= SLIDE.most; reach += SLIDE.step) {
            for (const SIDE of [1, -1]) {
                const [X, Y] = [this.x + SIDE_X * SIDE * reach, this.y + SIDE_Y * SIDE * reach];
                const NEXT_X = this.x + SIDE_X * SIDE * STEP * SLIDE.pace;
                const NEXT_Y = this.y + SIDE_Y * SIDE * STEP * SLIDE.pace;
                if (this.#isWalkable(X + dx, Y + dy, graves) && this.#isWalkable(NEXT_X, NEXT_Y, graves)) {
                    this.x = NEXT_X;
                    this.y = NEXT_Y;
                    return;
                }
            }
        }
    }

    /** 말을 걸거나 살펴볼 수 있는 가장 가까운 장소. 없으면 null입니다. */
    nearby() {
        let closest = null;
        let best = Infinity;
        for (const LANDMARK of LANDMARKS) {
            const DISTANCE = length(LANDMARK.x - this.x, LANDMARK.y - this.y);
            if (DISTANCE <= LANDMARK.radius && DISTANCE < best) {
                closest = LANDMARK;
                best = DISTANCE;
            }
        }
        return closest;
    }
}
