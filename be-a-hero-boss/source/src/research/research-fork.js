/** Strict local-only replay setup. The browser never accepts future actions as
 * new human gameplay; exact prefix rows and source identity stay auditable. */
export class ResearchFork {
    static validate(proof) {
        const hex = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
        if (
            !proof ||
            proof.schema !== 'bearo-manual-fork-prefix-v1' ||
            !hex(proof.sourceRawSha256) ||
            !hex(proof.nextPreStateSha256) ||
            !/^local-\d+$/.test(proof.matchId) ||
            !Number.isSafeInteger(proof.seed) ||
            !Number.isSafeInteger(proof.cutTick) ||
            proof.cutTick < 1 ||
            proof.cutTick > 8000 ||
            proof.exactPreStates !== proof.cutTick ||
            proof.exactAllInputs !== proof.cutTick ||
            !Number.isSafeInteger(proof.nextPreStateHash) ||
            proof.nextPreStateHash < 0 ||
            proof.nextPreStateHash > 0xffffffff ||
            !Array.isArray(proof.ids) ||
            proof.ids.length !== 4 ||
            new Set(proof.ids).size !== 4 ||
            !proof.ids.includes(proof.localId) ||
            !Array.isArray(proof.prefixInputs) ||
            proof.prefixInputs.length !== proof.cutTick ||
            !proof.prefixInputs.every(
                (frame) =>
                    Array.isArray(frame) && frame.length <= 64 && frame.every((a) => a && typeof a.type === 'string'),
            )
        ) {
            throw new Error('Invalid certified replay prefix');
        }
        return proof;
    }
}
