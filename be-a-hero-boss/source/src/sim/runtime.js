import { fieldLayout } from './world-map.js';
import { createDeadlineScheduler } from '../../vendor/gamekit/simloop.js';
import { hashBytes } from '../../vendor/gamekit/deterministic.js';
import { createSessionDriver } from '../session/peer-driver.js';
import { soloSeats } from '../session/roster.js';
import { createWalkRuntime } from './navigation.js';
import { STEP_MS, TICK_TIME } from './frame.js';
import { WaitingPracticeRuntime } from './practice-runtime.js';

export const RESULT_DELAY_MS = { dead: 1100, won: 2200 };
const epochNow = () => performance.timeOrigin + performance.now();

// All playable sessions use the same tick pump, capture queue, GameKit
// rollback driver and simulation. The ending is a local scene after settlement.
export function createSimulationRuntime(
    io,
    { manual = false, latency = false, reportMatch = false, peer = null, inputDelayTicks, practice = false } = {},
) {
    // Probes and manual battle previews have no match to enter or win.
    if (!peer && (practice || latency || (manual && !reportMatch))) {
        return new WaitingPracticeRuntime(io, { manual, latency, diagnostic: !practice });
    }
    let round = 0,
        clockMs = epochNow(),
        active = manual || !!peer,
        ending = false;
    const aisle = createWalkRuntime(io);
    function open() {
        const seats = soloSeats('player');
        const room = peer ?? { id: seats[0].id, ids: seats.map((s) => s.id), matchId: 'local-' + ++round };
        // Only the session boundary chooses a map. Rejoining peers reconstruct it from the same match ID.
        const mapSeed = peer
            ? hashBytes(new TextEncoder().encode(room.matchId))
            : manual
              ? 1
              : crypto.getRandomValues(new Uint32Array(1))[0];
        if (reportMatch && !manual) {
            // Local worker-to-view event only; no terrain arrays in peer packets or tick history.
            const { H, wet, flow } = fieldLayout(mapSeed).terrain;
            io.emit({ type: 'terrain-ready', seed: mapSeed, baked: { H, wet, flow } });
        }
        return createSessionDriver(io, {
            ...room,
            mapSeed,
            local: !peer,
            manual,
            latency,
            reportMatch,
            inputDelayTicks,
        });
    }
    let driver = open();
    function run(due) {
        if (!active) {
            return;
        }
        const now = epochNow();
        if (!manual && Math.abs(now - clockMs - due * STEP_MS) > 2 * STEP_MS) {
            clockMs = now - due * STEP_MS;
        }
        for (let i = 0; i < due; i++) {
            clockMs += STEP_MS;
            if (ending) {
                aisle.tick(STEP_MS);
            } else {
                driver.run(clockMs);
            }
        }
    }
    const clock = createDeadlineScheduler({
        getIntervalMs: () => STEP_MS,
        maxBacklogTicks: TICK_TIME.ceilTicks(100),
        pulse(_timestamp, { due }) {
            run(due);
        },
    });
    function command(m) {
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
        if (m.type === 'walk' && m.scene === 'village') {
            if (!active) {
                clockMs = epochNow();
                active = true;
            }
            if (driver.ended && !peer) {
                driver.close();
                driver = open();
            }
        }
        driver.command(m);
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
