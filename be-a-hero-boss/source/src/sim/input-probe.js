// 측정용 프레임에만 붙는 입력 번호와 실제 처리 시각. 시뮬레이션 시계는 사용하지 않는다.
import { FRAME_BYTES } from './frame.js';

const fields = ['actionId', 'actionAt', 'moveId', 'moveAt', 'moveX', 'moveY', 'moveTick'];
export const PROBE_BYTES = FRAME_BYTES + fields.length * Float64Array.BYTES_PER_ELEMENT;
const values = (bytes) => new Float64Array(bytes.buffer, bytes.byteOffset + FRAME_BYTES, fields.length);

export function readProbe(bytes, view) {
    const data = values(bytes);
    for (const [i, key] of fields.entries()) {
        view[key] = data[i];
    }
}

export class InputProbe {
    pending = {};
    stamps = {};

    reset() {
        this.pending = {};
        this.stamps = {};
    }

    receive(value, trace) {
        if (!value.moveX && !value.moveY) {
            delete this.pending.move;
        }
        if (trace) {
            this.pending[trace.key] = trace.id;
        }
    }

    step({ events, hero }, input, before, clockMs) {
        const now = performance.timeOrigin + performance.now();
        const pending = this.pending;
        const stamps = this.stamps;
        if (
            pending.move &&
            (input.moveX || input.moveY) &&
            !hero.reaction &&
            !hero.dodgeMs &&
            (hero.walk !== before.walk || hero.air === 1) &&
            (hero.x !== before.x || hero.y !== before.y)
        ) {
            Object.assign(stamps, {
                moveId: pending.move,
                moveAt: now,
                moveX: before.x,
                moveY: before.y,
                moveTick: clockMs,
            });
            delete pending.move;
        }
        for (const event of events) {
            let key = event.type;
            if (key === 'swing') {
                key = input.heavyPressed ? 'heavyPressed' : 'attackPressed';
            } else if (key === 'jump' && !input.jump) {
                continue;
            } else if (key === 'parry') {
                key = 'parryPressed';
            }
            if (pending[key]) {
                stamps.actionId = pending[key];
                stamps.actionAt = now;
                delete pending[key];
            }
        }
        if (!hero.dodgeBufferMs) {
            delete pending.dodge;
        }
        if (!hero.parryBufferMs) {
            delete pending.parryPressed;
        }
        delete pending.jump;
    }

    write(bytes, offset = 0) {
        const data = values(bytes);
        for (const [i, key] of fields.entries()) {
            data[i] = this.stamps[key] ?? 0;
            if (key === 'moveTick' && data[i]) {
                data[i] += offset;
            }
        }
    }
}
