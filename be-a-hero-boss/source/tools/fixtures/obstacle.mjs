import { fieldLayout, nearbyObstacles } from '../../src/sim/world-map.js';

// The approach stays clear of monsters and other trunks so a second contact
// cannot hide a missed collision with the obstacle under test.
export function isolatedObstacle(seed = 1) {
    const { obstacles, spawns } = fieldLayout(seed);
    const choice = obstacles.find(({ x, y, radius }) => {
        if (spawns.some((s) => Math.hypot(s.x - x, s.y - y) < radius + 470)) {
            return false;
        }
        for (const other of nearbyObstacles(x, y, radius + 270, seed)) {
            const dx = other.x - x,
                dy = other.y - y;
            if (!dx && !dy) {
                continue;
            }
            if (Math.hypot(dx, dy) < radius + other.radius + 240) {
                return false;
            }
        }
        return true;
    });
    if (!choice) {
        throw new Error('No isolated tree or rock for seed ' + seed);
    }
    return { ...choice, left: choice.x - choice.radius, right: choice.x + choice.radius };
}
