import { UNARMED } from '../sim/gear.js';
import { STEP_SECONDS } from '../sim/frame.js';
import { wantsChallenge } from '../sim/village-ai.js';

export const rivals = ['붉은 용사', '푸른 용사', '황금 용사'];

export class SoloRace {
    constructor(game) {
        this.game = game;
        this.panel = document.querySelector('#room');
    }

    update() {
        const game = this.game;
        if (game.online || game.latency) {
            return;
        }
        const { battle, modes, records, current } = game;
        const match = battle.match;
        if (!match || match.matchId === this.completed || records.data.champion) {
            this.panel.hidden = true;
            return;
        }
        const { winner, challenge, progress, world, localId } = match;
        const rivalId = winner?.playerId ?? challenge?.playerId;
        const seat = world.players.findIndex((p) => p.id === rivalId);
        const rival = rivals[seat - 1];
        if (this.round !== match.matchId) {
            this.round = match.matchId;
            this.previous = null;
            this.openUntil = 0;
        }
        if (!challenge && !winner && this.previous) {
            this.openUntil = match.tick + 4 / STEP_SECONDS;
            this.notice = `${this.previous} 패배 · 북문 입장 가능`;
        }
        this.previous = rival;
        if (winner && winner.playerId !== localId) {
            this.completed = match.matchId;
            this.panel.hidden = true;
            records.crown(progress, rival);
            modes.hunt.finishRound();
            modes.village.returnRegion = null;
            battle.match = null;
            game.go('village');
            modes.village.showDefeat(rival, winner.tick * STEP_SECONDS);
            return;
        }
        if ((current !== modes.village && current !== modes.hunt) || modes.village.ui.busy || modes.hunt.choosing) {
            this.panel.hidden = true;
            return;
        }
        let text = '';
        if (rival && progress) {
            const percent = Math.ceil((100 * progress.bossHp) / progress.bossMaxHp);
            text = `${rival} HP ${progress.hp} · 마왕 ${percent}%`;
        } else if (!challenge && match.tick < this.openUntil) {
            text = this.notice;
        } else if (!challenge) {
            const ready = world.players.findIndex(
                (p, i) => p.id !== localId && wantsChallenge(match.tick, i, match, p),
            );
            if (ready > 0) {
                text = `${rivals[ready - 1]} · 마왕전 준비 중`;
            } else if (current === modes.village) {
                const armed = world.players.filter((p) => p.id !== localId && p.weapon !== UNARMED).length;
                text = armed ? `무장한 경쟁자 ${armed}/3 · 북문 입장 가능` : 'AI 용사 3명과 경쟁 중';
            }
        }
        this.panel.hidden = !text;
        if (this.panel.textContent !== text) {
            this.panel.textContent = text;
        }
    }
}
