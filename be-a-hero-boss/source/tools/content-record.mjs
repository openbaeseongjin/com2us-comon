/** Capture the exact prefix support selected in the engine, never re-derive legality in Python. */
export function recordStep({ result, memory }) {
    const { selection, observation, rasters, ctx } = result;
    const factors = selection?.factors ?? [0, null, 0, null, 0, 0];
    const { self, tokens, mask, keys, links } = observation;
    const step = {
        observation: { self: [...self], tokens: [...tokens], mask: [...mask], keys, links: [...links] },
        factors,
        legal: selection?.scores.map((s) => s.keys) ?? factors.map((x) => [x]),
        actor: !!selection,
        logProb: selection?.logProb ?? 0,
        entropy: selection?.entropy ?? 0,
        value: ctx.value,
        hidden: [...memory.hidden],
        nextHidden: [...ctx.nextHidden],
    };
    if (rasters) {
        for (const name of ['global', 'local']) {
            const { data, mask } = rasters[name];
            const quarters = Uint8Array.from(data, (x) => x * 4);
            if (!quarters.every((v, i) => v / 4 === data[i])) {
                throw new Error('Non-quarter raster');
            }
            step[name] = { quarters: Buffer.from(quarters).toString('base64'), mask: [...mask] };
        }
    }
    return step;
}
