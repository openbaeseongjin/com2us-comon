import { createDeadlineScheduler } from '../../vendor/gamekit/simloop.js';
import { createSessionDriver } from '../session/peer-driver.js';
import { soloSeats } from '../session/roster.js';
import { createWalkRuntime } from './navigation.js';
import { STEP_MS, TICK_TIME } from './frame.js';
import { WaitingPracticeRuntime } from './practice-runtime.js';
import { ResearchFork } from '../research/research-fork.js';

export const RESULT_DELAY_MS = { dead: 1100, won: 2200 };
const epochNow = () => performance.timeOrigin + performance.now();

// All playable sessions use the same tick pump, capture queue, GameKit
// rollback driver and simulation. The ending is a local scene after settlement.
export function createSimulationRuntime(
    io,
    {
        manual = false,
        latency = false,
        reportMatch = false,
        peer = null,
        inputDelayTicks,
        practice = false,
        humanDemo = false,
        demoPace = 1,
        demoRoundOffset = 0,
        demoFork = null,
    } = {},
) {
    if (practice) {
        return new WaitingPracticeRuntime(io, { manual });
    }
    const research = humanDemo && !peer && !manual && !latency;
    const pace = research && Number.isSafeInteger(demoPace) && demoPace >= 1 && demoPace <= 40 ? demoPace : 1;
    if (demoFork && !research) {
        throw new Error('Fork is local research only');
    }
    let pendingFork = demoFork ? ResearchFork.validate(demoFork) : null;
    let demoPaused = !!pendingFork;
    let round =
            research && Number.isSafeInteger(demoRoundOffset) && demoRoundOffset >= 0 && demoRoundOffset <= 1000000
                ? demoRoundOffset
                : 0,
        clockMs = epochNow(),
        active = manual || !!peer,
        ending = false;
    const aisle = createWalkRuntime(io);
    function open() {
        const seats = soloSeats('player');
        const room = peer ?? { id: seats[0].id, ids: seats.map((s) => s.id), matchId: 'local-' + ++round };
        return createSessionDriver(io, {
            ...room,
            local: !peer,
            manual,
            latency,
            reportMatch,
            inputDelayTicks,
            humanDemo: research,
        });
    }
    let driver = open();
    function run(due) {
        if (!active) {
            return;
        }
        const now = epochNow();
        if (!manual && !research && Math.abs(now - clockMs - due * STEP_MS) > 2 * STEP_MS) {
            clockMs = now - due * STEP_MS;
        }
        for (let i = 0; i < due; i++) {
            clockMs += STEP_MS;
            if (ending) {
                aisle.tick(STEP_MS);
            } else {
                driver.run(clockMs, research ? now : clockMs);
            }
        }
    }
    const clock = createDeadlineScheduler({
        getIntervalMs: () => STEP_MS * pace,
        maxBacklogTicks: TICK_TIME.ceilTicks(100),
        pulse(_timestamp, { due }) {
            if (!demoPaused) {
                run(research ? 1 : due);
            }
        },
    });
    function command(m) {
        if (research && m.type === 'research-human-demo-clock') {
            if (m.intent === 'pause') {
                demoPaused = true;
            } else if (m.intent === 'resume') {
                demoPaused = false;
            } else if (m.intent === 'step' && demoPaused) {
                run(1);
            }
            io.emit({ type: 'research-human-demo-clock', paused: demoPaused });
            return;
        }
        if (manual && m.type === 'advance') {
            run(m.ticks);
            return;
        }
        // In a completed solo round the village is a place to view the statue.
        // No new competitors start until the player opens the next round.
        if (!peer && m.type === 'walk' && m.scene === 'village' && m.memorial) {
            active = true;
            ending = true;
            aisle.command(m);
            return;
        }
        if (m.type === 'walk' && m.scene === 'ending') {
            ending = true;
        }
        if (m.type === 'walk' && ending) {
            if (m.scene === 'village') {
                ending = false;
            } else {
                aisle.command(m);
                return;
            }
        }
        if (m.type === 'start' || (m.type === 'walk' && m.scene === 'village')) {
            if (!active) {
                clockMs = epochNow();
                active = true;
            }
            if (driver.ended && !peer) {
                driver.close();
                driver = open();
                demoPaused = false;
                if (research) {
                    io.emit({ type: 'research-human-demo-clock', paused: false });
                }
            }
        }
        driver.command(m);
        if (pendingFork && m.type === 'walk' && m.scene === 'village') {
            const proof = pendingFork;
            pendingFork = null;
            clockMs = driver.replayResearchPrefix(proof, clockMs, epochNow());
            io.emit({ type: 'research-human-demo-clock', paused: true });
        }
    }
    driver.paint(clockMs);
    if (!manual) {
        clock.start();
    }
    return {
        command,
        close() {
            clock.stop();
            driver.close();
        },
    };
}
