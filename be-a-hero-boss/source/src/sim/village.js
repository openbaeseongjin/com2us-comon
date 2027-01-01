// The safe upper street uses local coordinates, with 40 pixels per metre.
import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { fieldLayout, SCALE, RETURN_WIDTH } from './world-map.js';
import { townBlocks } from './overworld/town.js';

const BOUNDS = { left: 264, right: 856, top: 48, bottom: 714 };
const PLAYER_RADIUS = 12;
const SPEED = 220;
export const START = { x: 560, y: 576 };
export const GRAVE_SLOTS = 12;

// Share the exact local footprints used by field collision, including steps whose depth depends on the slope.
function streetWalls(seed) {
    const blocks = seed === undefined ? townBlocks() : fieldLayout(seed).terrain.journey.blocks;
    return blocks
        .map(({ x, z, w, d }) => ({
            x: START.x + SCALE * (x - w / 2),
            y: START.y + SCALE * (z - d / 2),
            w: SCALE * w,
            h: SCALE * d,
        }))
        .filter(
            (b) => b.x + b.w >= BOUNDS.left && b.x <= BOUNDS.right && b.y + b.h >= BOUNDS.top && b.y <= BOUNDS.bottom,
        );
}

export const EXITS = [
    {
        id: 'hunt',
        x: 560,
        y: 72,
        radius: 52,
        title: '마왕성으로 가는 길',
        region: 'forest',
        halfWidth: RETURN_WIDTH,
        arrival: { x: 560, y: 83 },
    },
];
export const LANDMARKS = [
    ...EXITS,
    { id: 'monument', x: 712, y: 506, radius: 70, bodyRadius: 30, action: '영웅 기록 보기' },
    { id: 'graves', x: 396, y: 366, radius: 64, bodyRadius: 22, action: '무덤 기록 보기' },
    { id: 'elder', x: 416, y: 490, radius: 60, bodyRadius: 10, action: '마을지기와 대화하기' },
    { id: 'smith', x: 396, y: 236, radius: 68, bodyRadius: 20, action: '대장간 · 제작과 강화' },
    { id: 'altar', x: 724, y: 236, radius: 68, bodyRadius: 20, action: '마왕의 제단 · 무기 헌납' },
];

/** 길을 막은 기둥이나 모서리를 옆으로 이만큼(px)까지 비켜 갑니다. */
const SLIDE = { step: 4, most: 20, pace: 0.8 };

/** 기존 규칙과 같은 자릿수를 얻으려고 Math.hypot 대신 이 식을 씁니다. */
const length = (x, y) => Math.sqrt(x * x + y * y);

export class Village {
    #walls;
    timeMs = 0;
    x = START.x;
    y = START.y;
    angle = -Math.PI / 2;
    walk = 0;

    constructor({ x = START.x, y = START.y, angle = -Math.PI / 2, seed } = {}) {
        this.seed = seed;
        this.angle = angle;
        this.x = x;
        this.y = y;
    }

    #isWalkable(x, y) {
        const R = PLAYER_RADIUS;
        if (x - R < BOUNDS.left || x + R > BOUNDS.right || y - R < BOUNDS.top || y + R > BOUNDS.bottom) {
            return false;
        }
        this.#walls ??= streetWalls(this.seed);
        for (const WALL of this.#walls) {
            const NEAR_X = Math.max(WALL.x, Math.min(x, WALL.x + WALL.w));
            const NEAR_Y = Math.max(WALL.y, Math.min(y, WALL.y + WALL.h));
            if (length(x - NEAR_X, y - NEAR_Y) < R) {
                return false;
            }
        }
        return !LANDMARKS.some((site) => site.bodyRadius && length(x - site.x, y - site.y) < R + site.bodyRadius);
    }

    advance(moveX, moveY, dtMs) {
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
        if (this.#isWalkable(this.x + DX, this.y)) {
            this.x += DX;
        }
        if (this.#isWalkable(this.x, this.y + DY)) {
            this.y += DY;
        }
        if (this.x === FROM_X && this.y === FROM_Y) {
            this.#slide(DX, DY);
        }
        this.walk += DT * 10;
    }

    /** 기둥이나 모서리에 걸리면 앞이 트이는 쪽으로 비켜 갑니다. 평평한 벽 앞에서는 멈춥니다. */
    #slide(dx, dy) {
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
                if (this.#isWalkable(X + dx, Y + dy) && this.#isWalkable(NEXT_X, NEXT_Y)) {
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
