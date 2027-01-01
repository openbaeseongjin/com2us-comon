import { STEP_SECONDS } from '../sim/frame.js';
import { rivalName } from './rival-labels.js';

export class SoloRace {
    constructor(game) {
        this.game = game;
    }

    update() {
        const game = this.game;
        if (game.online || game.latency) {
            return;
        }
        const { battle, modes, records } = game;
        const match = battle.match;
        if (!match || match.matchId === this.completed || records.data.champion) {
            return;
        }
        const { winner, progress, world, localId } = match;
        if (winner && winner.playerId !== localId) {
            const rival = rivalName(
                world.players.findIndex((p) => p.id === winner.playerId),
                false,
            );
            this.completed = match.matchId;
            records.crown(progress, rival);
            modes.hunt.finishRound();
            modes.village.returnRegion = null;
            battle.match = null;
            game.go('village');
            modes.village.showDefeat(rival, winner.tick * STEP_SECONDS);
            return;
        }
    }
}
