import { ITEMS, UNARMED } from '../sim/gear.js';
import { TICK_RATE } from '../sim/frame.js';
import { castleGate, SCALE } from '../sim/world-map.js';

// Announce transitions, never replay a backlog when a spectator joins or resumes.
export class RaceEvents {
    update(match) {
        const { matchId, tick, localId, world, challenge, arena, winner } = match;
        const fresh = this.round !== matchId;
        if (fresh) {
            this.round = matchId;
            this.armed = new Set();
            this.arrived = new Set();
            this.challenger = -1;
            this.challengeId = null;
        } else if (tick <= this.tick) {
            return null;
        }
        const silent = fresh || tick - this.tick > 4 * TICK_RATE || winner;
        this.tick = tick;
        let equipment = null;
        let arrival = null;
        for (const [seat, player] of world.players.entries()) {
            if (player.id === localId) {
                continue;
            }
            if (player.weapon !== UNARMED && !this.armed.has(seat)) {
                this.armed.add(seat);
                equipment ??= { seat, text: ITEMS[player.weapon].name + ' 장착' };
            }
            // The approach gives advance warning before the short entry hold.
            // Re-arm well outside it so pacing at the door won't spam notices.
            if (player.place === 'field') {
                const hero = player.battle.hero;
                const gate = castleGate(world.hunt.seed);
                const metres = Math.hypot(hero.x - gate.x, hero.y - gate.y) / SCALE;
                if (metres <= 20 && !hero.z && !this.arrived.has(seat)) {
                    this.arrived.add(seat);
                    arrival ??= { seat, text: '마왕성 성문 도착' };
                } else if (metres > 60) {
                    this.arrived.delete(seat);
                }
            } else if (player.place === 'village' || player.place === 'dead') {
                this.arrived.delete(seat);
            }
        }

        // A change of challenger supersedes all same-tick field notices.
        const previous = this.challenger;
        const entered = challenge && challenge.id !== this.challengeId;
        this.challengeId = challenge?.id;
        this.challenger = challenge ? world.players.findIndex((p) => p.id === challenge.playerId) : -1;
        if (!challenge || entered) {
            this.warned = false;
        }
        if (challenge && challenge.playerId !== localId) {
            const seat = this.challenger;
            if (!this.warned && arena.boss.hp <= arena.boss.maxHp * 0.25) {
                this.warned = true;
                return silent ? null : { seat, text: '마왕 체력 25% 이하' };
            }
            if (entered) {
                return silent ? null : { seat, text: '마왕전 입장' };
            }
        }
        if (silent || this.warned) {
            return null;
        }
        // A predicted win can close the arena before the network confirms the winner.
        const former = world.players[previous];
        if (!challenge && former && former.id !== localId && ['dead', 'village'].includes(former.place)) {
            return { seat: previous, text: '패배 · 마왕성 도전 가능' };
        }
        return arrival ?? equipment;
    }
}
