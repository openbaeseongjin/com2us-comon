import { bossInput } from '../../src/sim/boss-ai.js';

// Only the last visible battle is read. A held frame during hit-stop is not a new cue.
export function createBossPilot({ missEvery = 0 } = {}) {
    let previousTime = -1;
    let releases = 0;
    let active = false;
    return ({ hero: h, boss: b, timeMs, shadows }) => {
        const key = { aimBoss: true, moveX: 0, moveY: 0 };
        if (timeMs === previousTime) {
            return { ...key, heavyHeld: !!h.charging };
        }
        previousTime = timeMs;
        if (b.state === 'active' && !active) {
            releases++;
        }
        active = b.state === 'active';
        const miss = !!missEvery && (releases + Number(!active)) % missEvery === 0;
        // Preserve the exact movement vectors of the original benchmark.
        return bossInput({ hero: h, boss: b, shadows }, !miss, Math.hypot);
    };
}
