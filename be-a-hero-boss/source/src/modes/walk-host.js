import { STEP_MS } from '../sim/frame.js';

// 게임 호스트 하나에서 마을과 엔딩을 번갈아 사용한다. 지난 장면의 표본은 버린다.
export class WalkHost {
    #id = 0;
    #move;
    #target;
    #from;
    #current;
    #elapsedMs = 0;
    constructor(send) {
        this.send = send;
    }
    enter(scene, graves = 0, memorial = false) {
        this.#id++;
        this.#move = null;
        this.#current = this.#target = null;
        this.send({ type: 'walk', id: this.#id, scene, graves, memorial });
    }
    leave() {
        this.send({ type: 'walk', id: this.#id });
        this.#id++;
        this.#move = null;
        this.#target = null;
    }
    stop() {
        if (this.#move) {
            this.#move = null;
            this.send({ type: 'walk', id: this.#id, move: { x: 0, y: 0, fast: false, blockTravel: true } });
        }
    }
    receive({ id, value }) {
        if (id !== this.#id) {
            return;
        }
        this.#target = value;
        this.#from = this.#current ?? value;
        this.#elapsedMs = 0;
    }
    frame(dt, move) {
        if (
            !this.#move ||
            this.#move.x !== move.x ||
            this.#move.y !== move.y ||
            this.#move.fast !== move.fast ||
            this.#move.blockTravel !== move.blockTravel ||
            this.#move.lockBoss !== move.lockBoss
        ) {
            this.#move = { ...move };
            this.send({ type: 'walk', id: this.#id, move: this.#move });
        }
        const to = this.#target;
        if (!to) {
            return null;
        }
        this.#elapsedMs += dt * 1000;
        const t = Math.min(1, this.#elapsedMs / STEP_MS);
        const from = this.#from;
        const mix = (k) => from[k] + (to[k] - from[k]) * t;
        this.#current =
            'side' in to
                ? { ...to, side: mix('side'), ahead: mix('ahead'), height: mix('height') }
                : { ...to, x: mix('x'), y: mix('y'), walk: mix('walk'), timeMs: mix('timeMs') };
        return this.#current;
    }
}
