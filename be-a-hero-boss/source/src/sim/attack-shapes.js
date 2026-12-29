import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import RAPIER from '../../vendor/rapier.js';

// Initialize the shared WASM module once, including standalone combat and replay tests.
await RAPIER.init();
export default RAPIER;

// Projection of the target's body onto the ground. The combat rules separately
// decide vertical reach (jump over wave, pass under an airborne target, etc.).
// Use local coordinates before converting to f32 so range does not depend on
// where the encounter happens. No query object or contact cache enters state.
const PX_PER_METRE = 40;
const TOUCH = 0.0001; // px; include tangent hits at the f32 boundary
const ZERO = { x: 0, y: 0, z: 0 };
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const center = { ...ZERO };
const endpoint = { ...ZERO };
const edge = new RAPIER.Segment(ZERO, endpoint);
const area = new RAPIER.Ball(1);
const body = new RAPIER.Ball(1);

function overlaps(x, y, reach, radius) {
    if (reach < 0) {
        return false;
    }
    center.x = x / PX_PER_METRE;
    center.z = y / PX_PER_METRE;
    area.radius = reach / PX_PER_METRE;
    body.radius = (radius + TOUCH) / PX_PER_METRE;
    return area.intersectsShape(ZERO, IDENTITY, body, center, IDENTITY);
}

export function diskHits(x, y, radius, target) {
    return overlaps(target.x - x, target.y - y, radius, target.radius);
}

// A swept sphere intersects a body iff the center segment intersects the
// expanded body. This includes both round caps and the entire travel interval.
function segmentHits(x, y, dx, dy, radius) {
    if (dx === 0 && dy === 0) {
        return overlaps(x, y, 0, radius);
    }
    center.x = x / PX_PER_METRE;
    center.z = y / PX_PER_METRE;
    endpoint.x = dx / PX_PER_METRE;
    endpoint.z = dy / PX_PER_METRE;
    body.radius = (radius + TOUCH) / PX_PER_METRE;
    return edge.intersectsShape(ZERO, IDENTITY, body, center, IDENTITY);
}

export function sweptHits(start, end, radius, target) {
    return segmentHits(
        target.x - start.x,
        target.y - start.y,
        end.x - start.x,
        end.y - start.y,
        radius + target.radius,
    );
}

export function sectorHits(origin, target, radius, halfAngle, angle) {
    if (!diskHits(origin.x, origin.y, radius, target)) {
        return false;
    }
    if (halfAngle >= M.PI) {
        return true;
    }
    // A center outside the arc can still clip its nearest radial edge.
    // This also handles reflex sectors without filling their blind spot.
    const x = target.x - origin.x,
        y = target.y - origin.y;
    const forward = x * M.cos(angle) + y * M.sin(angle);
    if (forward >= M.hypot(x, y) * M.cos(halfAngle)) {
        return true;
    }
    const side = y * M.cos(angle) - x * M.sin(angle);
    const bearing = side < 0 ? angle - halfAngle : angle + halfAngle;
    return segmentHits(x, y, radius * M.cos(bearing), radius * M.sin(bearing), target.radius);
}

// Test the moving annulus in relative space. Both endpoints strictly inside
// the hole means the whole linear sweep stays inside it (convexity). For a
// fast crossing with both endpoints outside, query the minimum of the
// squared center distance minus the squared, linearly expanding outer radius.
export function waveHits(origin, previous, currentRadius, thickness, target) {
    const x = target.x - origin.x,
        y = target.y - origin.y;
    const stationary = typeof previous === 'number';
    const x0 = stationary ? x : -previous.dx;
    const y0 = stationary ? y : -previous.dy;
    const r0 = stationary ? previous : previous.waveRadius;
    const width = thickness + target.radius;
    if (overlaps(x0, y0, r0 - width - 3 * TOUCH, 0) && overlaps(x, y, currentRadius - width - 3 * TOUCH, 0)) {
        return false;
    }
    if (overlaps(x0, y0, r0, width) || overlaps(x, y, currentRadius, width)) {
        return true;
    }
    const vx = x - x0,
        vy = y - y0,
        dr = currentRadius - r0;
    const a = vx * vx + vy * vy - dr * dr;
    if (a <= 0) {
        return false;
    }
    const t = ((r0 + width) * dr - x0 * vx - y0 * vy) / a;
    return t > 0 && t < 1 && overlaps(x0 + vx * t, y0 + vy * t, r0 + dr * t, width);
}
