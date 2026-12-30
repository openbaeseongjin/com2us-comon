import { WorldPolicySpace } from '../src/sim/policy/world-space.js';

// An option repeats a legal *request*, not a packet. Re-resolve navigation,
// aim, item level, and legality against the current observation every tick.
export class Options {
    static spans = Object.freeze([1, 8, 24, 64, 96, 160]);
    static read(view, state) {
        const { spatial, legal } = WorldPolicySpace.prepareRagged(view, state);
        const actions = legal.filter((r) => r.factors[4] === 0);
        const phase = view.content.world.players.find((p) => p.id === view.id).place;
        return { phase, actions, spatial };
    }
    static match(space, option) {
        if (!option || space.phase !== option.phase) {
            return undefined;
        }
        if (option.delegate) {
            return option;
        }
        return space.actions.find((r) => r.factors.every((v, i) => v === option.factors[i]));
    }
    static make(space, row, span) {
        return row ? { phase: space.phase, factors: row.factors, span } : { phase: space.phase, delegate: true, span };
    }
    static spansFor(row) {
        return !row || ['move', 'input', 'shadow'].includes(row.command?.type) ? this.spans : [1];
    }
}
