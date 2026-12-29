import { deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { channels, heads } from './weapon-weights.generated.js';

// Hidden centers, inverse widths, bias and row-major output matrix.
const networks = heads.map(([width, encoded]) => {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    const data = new DataView(bytes.buffer);
    const weights = new Float32Array(bytes.length / 4);
    for (let i = 0; i < weights.length; i++) {
        weights[i] = data.getFloat32(i * 4, true);
    }
    return { width, weights };
});

export function sampleWeapon(index, phase, out = new Float32Array(channels)) {
    const { width, weights } = networks[index];
    const t = Math.max(0, Math.min(1, phase));
    let offset = width * 2;
    for (let j = 0; j < channels; j++) {
        out[j] = weights[offset++];
    }
    for (let i = 0; i < width; i++) {
        const a = M.tanh((t - weights[i]) * weights[width + i]);
        for (let j = 0; j < channels; j++) {
            out[j] += a * weights[offset++];
        }
    }
    return out;
}
