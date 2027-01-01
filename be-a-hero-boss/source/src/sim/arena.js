// Ground coordinates use 40 px/m. Keep the local origin stable for view
// transforms and the village; the playable boundary is the circle.
export const ARENA = Object.freeze({ width: 1120, height: 760, x: 560, y: 408, radius: 600 });
export const WARDEN_SCALE = 2.5;
export const WARDEN_HALF_HEIGHT = 1.75 * WARDEN_SCALE;
export const WARDEN_RADIUS = 70;
export const BOSS_HEALTH = 7200;
export const BOSS_POISE = 260;
export const WARDEN_SPEED = 145;
export const WARDEN_MASS = 480;
export const BOSS_SPAWN_Y = ARENA.y - 260;
export const HERO_SPAWN_Y = ARENA.y + 260;
