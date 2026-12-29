// One local host per match. UI, scheduling and clocks stay outside the rules.
import { createPeerDriver } from '../session/peer-driver.js';
import { createDeadlineScheduler } from '../../vendor/gamekit/simloop.js';
import { createSessionHost } from '../session/inputs.js';
import { soloSeats } from '../session/roster.js';
import { STEP_MS, TICK_TIME } from './frame.js';

export const RESULT_DELAY_MS = { dead: 1100, won: 2200 };
const MAX_CATCH_UP_MS = 100;
const epochNow = () => performance.timeOrigin + performance.now();
const player = 'player';
export function createSimulationRuntime(
    io,
    { manual = false, latency = false, reportMatch = false, peer = null } = {},
) {
    if (peer) {
        const driver = createPeerDriver(io, peer);
        const clock = createDeadlineScheduler({
            getIntervalMs: () => STEP_MS,
            maxBacklogTicks: 2,
            pulse() {
                driver.run(epochNow());
            },
        });
        clock.start();
        return {
            command: driver.command,
            close() {
                clock.stop();
                driver.close();
            },
        };
    }
    let clockMs = epochNow(),
        round = 0,
        walk = null,
        walkId = 0;
    function open() {
        return createSessionHost({
            matchId: 'local-' + ++round,
            seats: soloSeats(player),
            clockMs,
            latency,
            output: (id) => (id === player ? io : null),
        });
    }
    let session = open();
    let active = manual;
    function run(due) {
        if (!active) {
            return;
        }
        for (let i = 0; i < due; i++) {
            clockMs += STEP_MS;
            if (walk) {
                session.send('local', player, walk);
            }
            session.step(clockMs);
        }
        const now = epochNow(),
            drift = !manual && Math.abs(now - clockMs) > MAX_CATCH_UP_MS;
        if (drift) {
            clockMs = now;
        }
        session.present(player, clockMs, drift);
        if (reportMatch && due > 0) {
            io.emit({ type: 'match', value: { ...session.summary(), localId: player } });
        }
    }
    const scheduler = createDeadlineScheduler({
        getIntervalMs: () => STEP_MS,
        maxBacklogTicks: TICK_TIME.ceilTicks(MAX_CATCH_UP_MS),
        pulse(_time, { due }) {
            run(due);
        },
    });
    function command(message) {
        const { type } = message;
        if (type === 'advance' && manual) {
            run(message.ticks);
            return;
        }
        if (type === 'arrange' && manual) {
            session.control(player, message);
            return;
        }
        if (type === 'start' || (type === 'walk' && message.scene === 'village')) {
            if (!active) {
                clockMs = epochNow();
                active = true;
            }
            if (session.ended) {
                session.close();
                session = open();
            }
            walk = null;
        }
        if (type === 'walk') {
            if (message.scene) {
                walkId = message.id;
            } else if (message.id !== walkId) {
                return;
            }
            if (message.move && !session.ended) {
                walk = { type: 'move', x: message.move.x, y: message.move.y };
                return;
            }
            walk = null;
        }
        if (type === 'start' && !manual) {
            session.send('local', player, { type: 'challenge' });
            return;
        }
        if (type === 'action') {
            session.send('local', player, message.action);
            return;
        }
        if (type === 'input' || type === 'variant' || type === 'weapon') {
            session.send('local', player, message);
            return;
        }
        if (['walk', 'start', 'leave', 'confirm', 'pause', 'clear'].includes(type)) {
            session.control(player, message);
            return;
        }
        throw new Error('알 수 없는 명령: ' + type);
    }
    session.present(player, clockMs);
    if (!manual) {
        scheduler.start();
    }
    return {
        command,
        close() {
            scheduler.stop();
            session.close();
        },
    };
}
