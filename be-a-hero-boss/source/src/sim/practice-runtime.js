import { createDeadlineScheduler } from '../../vendor/gamekit/simloop.js';
import { createParticipant } from './participant.js';
import { STEP_MS } from './frame.js';
import { UNARMED } from './gear.js';

// A waiting player owns only a temporary participant. No Match/World exists,
// so a practice action cannot create loot, gear, records, or network packets.
export class WaitingPracticeRuntime {
    constructor(io, { manual = false, latency = false, diagnostic = false } = {}) {
        this.manual = manual;
        this.diagnostic = diagnostic;
        this.now = performance.timeOrigin + performance.now();
        this.actor = createParticipant(io, { clockMs: this.now, latency });
        this.clock = createDeadlineScheduler({
            getIntervalMs: () => STEP_MS,
            maxBacklogTicks: 2,
            pulse: (_time, { due }) => this.advance(due),
        });
        this.actor.publish();
        if (!manual) {
            this.clock.start();
        }
    }
    advance(ticks) {
        for (let i = 0; i < ticks; i++) {
            this.now += STEP_MS;
            this.actor.tick(STEP_MS, this.now);
        }
        this.actor.publish();
    }
    command(message) {
        if (this.manual && message.type === 'advance') {
            this.advance(message.ticks);
            return;
        }
        if (this.diagnostic && this.manual && message.type === 'arrange') {
            this.actor.command(message);
            return;
        }
        if (
            message.type === 'start' ||
            (this.diagnostic && message.type === 'confirm' && this.actor.state === 'title')
        ) {
            const weapon = Number(message.weapon ?? UNARMED);
            if (!Number.isInteger(weapon) || weapon < 0 || weapon > UNARMED) {
                return;
            }
            this.actor.command({ type: 'start', gear: { weapon } });
        } else if (['walk', 'input', 'variant', 'pause', 'confirm', 'leave'].includes(message.type)) {
            this.actor.command(message);
        }
    }
    close() {
        this.clock.stop();
        this.actor.dispose();
    }
}
