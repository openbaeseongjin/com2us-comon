// Start a recorded sword combat scenario with the same owned weapon on each replica.
export function equipSword(session, id) {
    const state = session.save();
    const player = state.match.content.world.players.find((p) => p.id === id);
    player.gear.levels.sword = 0;
    player.weapon = 0;
    session.load(state);
}
