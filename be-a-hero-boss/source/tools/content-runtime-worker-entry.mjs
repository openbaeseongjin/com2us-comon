import { createSessionHost } from '../src/session/inputs.js';
import { ContentPolicyController as C } from '../src/sim/policy/content-controller.js';
import { createValueCodec } from '../vendor/gamekit/deterministic.js';
globalThis.onmessage = async ({ data }) => {
    globalThis.postMessage({ progress: 'received' });
    const { manifest, matchId, seats, bytes, steps } = data;
    const codec = createValueCodec(),
        game = createSessionHost({ matchId, seats, policyController: new C(manifest, { seed: 43 }) });
    const hashes = [],
        times = [];
    try {
        const checkpoint = codec.decode(Uint8Array.from(globalThis.atob(bytes), (c) => c.charCodeAt(0)));
        if (!game.validate(checkpoint)) {
            throw new Error('Worker checkpoint invalid');
        }
        game.load(checkpoint);
        globalThis.postMessage({ progress: 'loaded' });
        for (let i = 0; i < steps && !game.ended; i++) {
            const t = performance.now();
            game.step();
            times.push(performance.now() - t);
            const hash = await globalThis.crypto.subtle.digest('SHA-256', codec.encode(game.save()));
            hashes.push(Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join(''));
        }
        globalThis.postMessage({ hashes, times });
    } catch (e) {
        globalThis.postMessage({ error: e.message });
    } finally {
        game.close();
    }
};
globalThis.postMessage({ ready: true });
