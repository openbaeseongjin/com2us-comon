import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { Village } from './village.js';

export const BOSS_AHEAD = -5;
export const SIT_FROM = 19.6;
export const WALK_START = { side: 0.35, ahead: -8.4, height: 0 };
const BOSS_BODY = 1.45;
const WALK = { pace: 2.5, run: 4.4, back: -11, front: 22.1 };
const ease = (value) => {
    const t = Math.max(0, Math.min(1, value));
    return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;
const heightAt = (ahead) =>
    0.2 * ease((ahead - 20.85) / 0.3) + 0.24 * ease((ahead - 21.55) / 0.3) + 0.22 * ease((ahead - 22.1) / 0.3);

function advanceAisle(at, { x, y, fast }, dtMs) {
    const magnitude = M.hypot(x, y);
    if (magnitude <= 0.1) {
        return;
    }
    const step = ((fast ? WALK.run : WALK.pace) * dtMs) / (1000 * magnitude);
    let side = at.side + x * step;
    let ahead = at.ahead - y * step;
    if (M.hypot(side, ahead - BOSS_AHEAD) < BOSS_BODY) {
        // 정면으로 걸어오면 쓰러진 파수꾼의 오른쪽으로 비켜 간다.
        side = Math.abs(side) < 0.05 ? 0.05 : side;
        const ratio = BOSS_BODY / M.hypot(side, ahead - BOSS_AHEAD);
        side *= ratio;
        ahead = BOSS_AHEAD + (ahead - BOSS_AHEAD) * ratio;
    }
    ahead = Math.min(WALK.front, Math.max(WALK.back, ahead));
    const path = lerp(3.6, 1.05, ease((ahead + 3.9) / 2));
    const half = lerp(path, 1.5, ease(ahead - 20.4));
    at.side = Math.min(half, Math.max(-half, side));
    at.ahead = ahead;
    at.height = heightAt(ahead);
}

export class Navigation {
    constructor(scene, graves = 0, at) {
        this.graves = graves;
        if (scene === 'village') {
            this.village = new Village(at);
        } else if (scene === 'ending') {
            this.at = { ...WALK_START };
        } else {
            throw new RangeError('알 수 없는 이동 장면: ' + scene);
        }
    }
    advance(move, dtMs) {
        if (this.village) {
            this.village.advance(move.x, move.y, dtMs, this.graves);
        } else {
            advanceAisle(this.at, move, dtMs);
        }
    }
    sample() {
        if (this.village) {
            const { x, y, angle, walk, timeMs } = this.village;
            return { x, y, angle, walk, timeMs, nearby: this.village.nearby()?.id ?? null };
        }
        const { side, ahead } = this.at;
        return { ...this.at, canSit: ahead > SIT_FROM && Math.abs(side) < 1.6 };
    }
}

export function createWalkRuntime(io) {
    let session = null;
    function publish() {
        io.emit({ type: 'walk', id: session.id, value: session.sim.sample() });
    }
    return {
        sample() {
            return session?.sim.sample() ?? null;
        },
        save() {
            if (!session) {
                return null;
            }
            const { id, sim, move } = session;
            return structuredClone({
                id,
                move,
                graves: sim.graves,
                scene: sim.village ? 'village' : 'ending',
                at: sim.village ?? sim.at,
            });
        },
        load(state) {
            if (!state) {
                session = null;
                return;
            }
            const { id, move, graves, scene, at } = structuredClone(state);
            const sim = new Navigation(scene, graves);
            // Rebuild class instances to retain private collision methods.
            Object.assign(sim.village ?? sim.at, at);
            session = { id, sim, move };
        },
        stop() {
            if (session) {
                session.move = { x: 0, y: 0, fast: false };
            }
        },
        command({ id, scene, graves, move, at }) {
            if (scene) {
                session = { id, sim: new Navigation(scene, graves, at), move: { x: 0, y: 0, fast: false } };
                publish();
            } else if (session?.id === id) {
                if (move) {
                    session.move = move;
                } else {
                    session = null;
                }
            }
        },
        tick(dtMs) {
            if (!session) {
                return;
            }
            session.sim.advance(session.move, dtMs);
            publish();
        },
    };
}
