import { canEquip, createBattle, equip } from './core.js';
import {
    UNARMED,
    MATERIALS,
    materialValue,
    changeGear,
    createGear,
    gearActionValid,
    gearStats,
    gearValue,
    updateMaxHealth,
    validGear,
} from './gear.js';
import { createHunt, stepHunt, saveHunt, loadHunt, disposeHunt } from './hunt.js';
import { EXITS } from './village.js';
import { GATES, nearbyField, regionAt, returnGate, GATE_WAIT_MS } from './world-map.js';
import { statelessRandom } from '../../vendor/gamekit/deterministic.js';
import { trackCombat } from './shadows.js';
import { settleLoot } from './shadow-loot.js';
import { emptyOfferings, validOffer, validOfferings, offerWeapons } from './offerings.js';

const materials = Object.keys(MATERIALS);
const emptyBag = () => Object.fromEntries(materials.map((key) => [key, 0]));
export function combatGear(p, slot, tick) {
    return { ...gearStats(p), hp: p.hp, weapon: p.weapon, critSeed: statelessRandom(slot.critSeed, tick) };
}
export function matchesGear(p, hero) {
    return hero?.weapon === p.weapon && Object.entries(gearStats(p)).every(([name, value]) => hero[name] === value);
}
function syncGear(p) {
    const hero = p.battle.hero;
    if (hero.weapon !== p.weapon) {
        equip(hero, p.weapon);
    }
    Object.assign(hero, gearStats(p));
}
function enter(p, gate, tick, slot) {
    const battle = createBattle();
    equip(battle.hero, p.weapon);
    Object.assign(battle.hero, combatGear(p, slot, tick), { x: gate.x, y: gate.y - 100, angle: -Math.PI / 2 });
    Object.assign(p, { place: 'field', battle, input: {}, lastInput: tick, region: gate.region });
}
function lose(p, source, open, emit) {
    const timeMs = p.battle?.timeMs ?? 0;
    const value = materialValue(p.bag) + gearValue(p);
    Object.assign(p, {
        place: 'dead',
        pending: true,
        loss: value,
        bag: emptyBag(),
        gear: createGear(),
        weapon: UNARMED,
        blessing: 0,
        hp: 100,
        hpDebt: 0,
        input: {},
        battle: null,
    });
    emit({ type: 'world-fall', id: p.id, source, value, timeMs });
    // Hunting has already resolved this tick. Only later kills gain the bonus.
    if (!open.soul) {
        open.soul = true;
        emit({ type: 'world-unlock', id: p.id, option: 'soul' });
    }
}
function choose(p, option, world, emit) {
    if (!p.pending) {
        return;
    }
    const { open } = world;
    if (!open[option]) {
        open[option] = true;
        if (option === 'treasure') {
            open.bonus = 10 + Math.min(10, p.loss);
        }
        emit({ type: 'world-unlock', id: p.id, option });
    } else if (!open.shortcut || !open.treasure) {
        return;
    }
    p.pending = false;
}
export function neutralField(p) {
    p.input = {};
    if (p.battle) {
        p.battle.queued = null;
        const h = p.battle.hero;
        h.charging = h.chargeMs = h.parryBufferMs = h.dodgeBufferMs = 0;
    }
}
function manageGear(p, actor, action, emit) {
    if (p.pending || actor.state !== 'title') {
        return;
    }
    if (action.intent === 'forge') {
        if (p.place !== 'village' || actor.location?.nearby !== 'smith') {
            return;
        }
    } else if (p.place !== 'village' && !(p.place === 'field' && p.battle.hero.hp && canEquip(p.battle.hero))) {
        return;
    }
    const before = gearStats(p).maxHp;
    if (!changeGear(p, action)) {
        return;
    }
    updateMaxHealth(p, before);
    emit({ type: 'world-gear', id: p.id, item: action.item, intent: action.intent });
}
function controls(p, action, tick) {
    if (action.type === 'variant') {
        p.battle.variant = action.n;
    } else {
        const v = action.value;
        const held = { ...v };
        for (const k of ['attackPressed', 'heavyPressed', 'parryPressed', 'jump', 'dodge']) {
            held[k] = !!(v[k] || p.input[k]);
        }
        p.input = held;
        p.lastInput = tick;
    }
}
// A stop is measured on the common clock. A push against a wall is still movement.
function waitAt(p, gate, dtMs) {
    if (gate !== p.gate) {
        p.gate = gate;
        p.waitMs = 0;
    }
    if (!gate || p.waitMs >= GATE_WAIT_MS) {
        return false;
    }
    p.waitMs = Math.min(GATE_WAIT_MS, p.waitMs + dtMs);
    return p.waitMs === GATE_WAIT_MS;
}
function travel(p, slot, world, dtMs, emit, requestChallenge) {
    const hero = p.battle?.hero;
    const at = slot.actor.location;
    p.altarTicks = p.place === 'village' && !p.pending && at?.nearby === 'altar' && !at.walk ? p.altarTicks + 1 : 0;
    if (p.place === 'village' && !p.pending && slot.actor.state === 'title' && at) {
        const exit = EXITS.find((g) => g.id === at.nearby);
        const stopped = exit && !at.walk && !p.blockTravel && (!p.lockBoss || exit.id !== 'boss');
        if (!waitAt(p, stopped ? exit.id : null, dtMs)) {
            return;
        }
        if (exit.id === 'boss') {
            requestChallenge(slot);
            return;
        }
        slot.actor.command({ type: 'walk', id: slot.walkId });
        enter(
            p,
            GATES.find((g) => g.region === exit.region),
            world.tick,
            slot,
        );
        emit({ type: 'world-enter', id: p.id, region: p.region });
    } else if (p.place === 'field' && hero?.hp) {
        const gate = returnGate(hero);
        const stopped =
            gate &&
            !p.input.moveX &&
            !p.input.moveY &&
            !hero.reaction &&
            !hero.air &&
            !hero.dodgeMs &&
            !hero.attack &&
            !hero.charging &&
            !hero.parryMs;
        if (!waitAt(p, stopped ? 'return-' + gate.region : null, dtMs)) {
            return;
        }
        const exit = EXITS.find((e) => e.region === gate.region);
        Object.assign(p, { hp: hero.hp, place: 'village', region: null, battle: null, input: {} });
        slot.actor.command({ type: 'walk', id: slot.walkId, scene: 'village', at: exit.arrival, graves: slot.graves });
        emit({ type: 'world-return', id: p.id, region: gate.region });
    } else {
        waitAt(p, null, dtMs);
    }
}
export const worldRule = {
    key: 'world',
    checkpoint: (world) => saveHunt(world.hunt),
    restore: (world, solver) => loadHunt(world.hunt, solver),
    dispose: (world) => disposeHunt(world.hunt),
    validate(value, ids) {
        return (
            (!value?.solver ||
                (value.solver.bytes instanceof Uint8Array &&
                    value.solver.bytes.length > 0 &&
                    Array.isArray(value.solver.handles) &&
                    value.solver.handles.length <= ids.length + value.hunt.monsters.length)) &&
            value?.players?.length === ids.length &&
            validOfferings(value.offerings) &&
            typeof value.open?.soul === 'boolean' &&
            value.players.every(
                (p, i) =>
                    p.id === ids[i] &&
                    Object.keys(p.bag ?? {}).length === materials.length &&
                    materials.every((k) => Number.isSafeInteger(p.bag?.[k]) && p.bag[k] >= 0) &&
                    validGear(p.gear, p.weapon) &&
                    (value.open.soul || (!p.bag.soul && p.gear.levels.wolfStone < 0)) &&
                    Number.isSafeInteger(p.hpDebt) &&
                    p.hpDebt >= 0 &&
                    (p.hpDebt === 0 || p.hp === 1) &&
                    ['village', 'castle', 'field', 'dead', 'shadow'].includes(p.place) &&
                    (p.place === 'shadow' ? ['field', 'village'].includes(p.shadowFrom) : p.shadowFrom === null) &&
                    [p.shadowReadyTick, p.combatUntil, p.lastShadowId, p.altarTicks].every(
                        (n) => Number.isSafeInteger(n) && n >= 0,
                    ) &&
                    ((p.place !== 'field' && p.shadowFrom !== 'field') || matchesGear(p, p.battle?.hero)),
            ) &&
            Array.isArray(value.hunt?.monsters) &&
            Array.isArray(value.hunt?.drops) &&
            value.hunt.drops.every(
                (drop) => materials.includes(drop?.item) && (value.open.soul || drop.item !== 'soul'),
            )
        );
    },
    create(ids) {
        return {
            tick: 0,
            lastLoot: null,
            offerings: emptyOfferings(),
            open: { soul: false, shortcut: false, treasure: false, claimed: false, bonus: 0 },
            hunt: createHunt(),
            players: ids.map((id) => ({
                id,
                place: 'village',
                shadowFrom: null,
                shadowResult: null,
                shadowReadyTick: 0,
                lastShadowId: 0,
                combatUntil: 0,
                region: null,
                hp: 100,
                hpDebt: 0,
                weapon: UNARMED,
                gear: createGear(),
                bag: emptyBag(),
                blessing: 0,
                loss: 0,
                pending: false,
                battle: null,
                input: {},
                lastInput: 0,
                gate: null,
                waitMs: 0,
                altarTicks: 0,
                blockTravel: false,
                lockBoss: false,
            })),
        };
    },
    valid(action) {
        return action.intent === 'choose'
            ? ['shortcut', 'treasure'].includes(action.option)
            : action.intent === 'interact' || gearActionValid(action) || validOffer(action);
    },
    step(world, commands, { tick, dtMs, emit, slots, requestChallenge }) {
        world.tick = tick;
        const { open, players, hunt } = world;
        for (const p of players) {
            const slot = slots.get(p.id);
            const { actor } = slot;
            if (p.place === 'castle' && actor.state === 'title') {
                p.place = 'village';
            }
            if (p.place === 'dead' && actor.state === 'title' && p.region === null) {
                p.place = 'village';
            }
            if (p.place === 'field' && tick - p.lastInput > 10) {
                neutralField(p);
            }
        }
        const offers = [];
        for (const { id, action } of commands) {
            const p = players.find((v) => v.id === id),
                slot = slots.get(id);
            if (action.type !== 'world') {
                if (p.place === 'field') {
                    controls(p, action, tick);
                }
            } else if (action.intent === 'offer') {
                offers.push({ id, action });
            } else if (gearActionValid(action)) {
                manageGear(p, slot.actor, action, emit);
            } else if (action.intent === 'choose') {
                if (!p.pending) {
                    continue;
                }
                choose(p, action.option, world, emit);
                if (p.pending) {
                    continue;
                }
                if (p.place === 'dead' && p.region) {
                    slot.lifeId++;
                    slot.epoch++;
                    p.place = 'village';
                    p.region = null;
                    slot.actor.command({ type: 'walk', id: slot.walkId, scene: 'village', graves: slot.graves });
                    emit({ type: 'world-return', id });
                }
            } else if (action.intent === 'interact' && p.place === 'field') {
                const hero = p.battle.hero;
                if (hero.reaction || hero.air || hero.attack) {
                    continue;
                }
                const near = nearbyField(hero, open);
                if (near === 'treasure') {
                    open.claimed = true;
                    p.blessing += open.bonus;
                    emit({ type: 'world-treasure', id, bonus: open.bonus });
                }
            }
        }
        if (offers.length) {
            offerWeapons(world, slots, offers, emit);
        }
        const hunters = players.filter((p) => p.place === 'field');
        for (const p of hunters) {
            syncGear(p);
        }
        stepHunt(hunt, hunters, tick, emit, open);
        for (const p of hunters) {
            trackCombat(world, p);
            const h = p.battle.hero;
            p.hp = h.hp;
            p.region = regionAt(h.x, h.y);
            for (const k of ['attackPressed', 'heavyPressed', 'parryPressed', 'jump', 'dodge']) {
                p.input[k] = false;
            }
            if (h.hp <= 0) {
                lose(p, 'field', open, emit);
                for (const other of players) {
                    if (other.place === 'castle') {
                        const arena = slots.get(other.id).actor.arena;
                        arena.contributions = arena.contributions.filter((e) => e.id !== p.id);
                    }
                }
            }
        }
        // Resolve simultaneous field deaths before paying surviving contributors.
        for (const p of players) {
            if (p.place !== 'castle') {
                continue;
            }
            const { actor } = slots.get(p.id);
            if (actor.state === 'dead') {
                settleLoot(world, slots, p, actor.arena, emit);
                lose(p, 'castle', open, emit);
            }
        }
        for (const p of players) {
            travel(p, slots.get(p.id), world, dtMs, emit, requestChallenge);
        }
    },
};
