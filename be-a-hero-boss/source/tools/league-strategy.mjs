/** Research-only full-race auxiliary outcomes. No gameplay rules or actions. */
import assert from 'node:assert/strict';
import { ITEMS, isEquipped, levelOf } from '../src/sim/gear.js';

export class LongHorizonOutcomes {
    static channels = ['growth', 'bossProgress'];
    #previous = [0, 0];
    #bossProgress = 0;
    #growthMode;
    #craftedThisLife = new Set();
    #equippedCrafted = false;

    constructor(growthMode = 'weapon-v1') {
        assert.ok(['weapon-v1', 'equipped-gear-v2'].includes(growthMode), 'Invalid growth objective');
        this.#growthMode = growthMode;
    }

    get growthMode() {
        return this.#growthMode;
    }

    #observeGear(view) {
        const player = view.content.world.players.find((p) => p.id === view.id);
        assert.ok(player);
        for (const event of view.events) {
            if (event.id !== view.id) {
                continue;
            }
            if (event.type === 'world-fall') {
                this.#craftedThisLife.clear();
            } else if (event.type === 'world-gear' && event.intent === 'forge') {
                this.#craftedThisLife.add(event.item);
            }
        }
        // Only a committed craft and actual subsequent equip count. Neither
        // repeated forge/equip nor a new life can pay the one-shot bonus twice.
        if (player.place !== 'dead') {
            this.#equippedCrafted ||= ITEMS.some(
                (item) => this.#craftedThisLife.has(item.id) && levelOf(player, item) >= 0 && isEquipped(player, item),
            );
        }
    }

    advance(metrics, view) {
        // Match-level progress, not a claim that its milestones share one life.
        // Terminal win stays separate and crafting is optional.
        if (this.#growthMode === 'equipped-gear-v2') {
            this.#observeGear(view);
        }
        const growth =
            0.15 * Math.max(0, Math.min(1, metrics.bestDamageFraction)) +
            0.2 * Number(metrics.kills > 0) +
            0.25 * Number(metrics.pickups > 0) +
            0.4 * Number(this.#growthMode === 'weapon-v1' ? metrics.weaponForges > 0 : this.#equippedCrafted);
        if (view.challenge?.playerId === view.id || metrics.won) {
            const maxHp = view.battle?.boss?.maxHp;
            if (Number.isFinite(maxHp) && maxHp > 0) {
                this.#bossProgress = Math.max(this.#bossProgress, Math.min(1, metrics.bossDamage / maxHp));
            }
        }
        const current = [growth, this.#bossProgress];
        const reward = current.map((value, i) => {
            assert.ok(Number.isFinite(value) && value >= this.#previous[i] - 1e-9 && value <= 1 + 1e-9);
            return Math.max(0, value - this.#previous[i]);
        });
        this.#previous = current;
        return reward;
    }

    totals() {
        return [...this.#previous];
    }
}

export class HuntProgress {
    static observe(m, targets, view) {
        const monsters = view.content.world.hunt.monsters;
        for (const event of view.events) {
            if (event.id !== view.id) {
                continue;
            }
            if (event.type === 'hunt-kill') {
                m.firstKillTick ??= view.tick;
            }
            if (event.type !== 'hunt-hit' || !(event.damage > 0)) {
                continue;
            }
            const target = monsters.find((monster) => monster.id === event.monster);
            assert.ok(target?.maxHp > 0, 'Missing confirmed hunt target');
            const record = targets.get(target.id) ?? { count: 0, damage: 0, tick: -Infinity };
            m.firstHitTick ??= view.tick;
            const elapsed = view.tick - record.tick;
            if (elapsed > 0 && elapsed <= 80) {
                m.sameTargetHit = true;
                m.repeatHits++;
            }
            record.tick = view.tick;
            record.count++;
            record.damage += event.damage;
            targets.set(target.id, record);
            m.maxHitsOnOne = Math.max(m.maxHitsOnOne, record.count);
            m.bestDamageFraction = Math.max(m.bestDamageFraction, Math.min(1, record.damage / target.maxHp));
        }
        // A rival can also finish this target. A respawn reuses the spawn ID.
        for (const id of targets.keys()) {
            if (!monsters.some((monster) => monster.id === id && monster.hp > 0)) {
                targets.delete(id);
            }
        }
    }
}
