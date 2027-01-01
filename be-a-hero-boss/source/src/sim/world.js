import { canEquip, createBattle, equip } from './core.js';
import {
    UNARMED,
    MATERIALS,
    changeGear,
    createGear,
    gearActionValid,
    gearStats,
    updateMaxHealth,
    validGear,
} from './gear.js';
import { createHunt, stepHunt, saveHunt, loadHunt, disposeHunt } from './hunt.js';
import { EXITS } from './village.js';
import { atCastle, regionAt, returnGate, GATE_WAIT_MS, villageToField, fieldToVillage } from './world-map.js';
import { statelessRandom, deterministicMath as M } from '../../vendor/gamekit/deterministic.js';
import { trackCombat } from './shadows.js';
import { settleLoot } from './shadow-loot.js';
import { emptyOfferings, validOffer, validOfferings, offerWeapons } from './offerings.js';

const materials = Object.keys(MATERIALS);
const emptyBag = () => Object.fromEntries(materials.map((key) => [key, 0]));
export function combatGear(p, slot, tick) {
    return { ...gearStats(p), hp: p.hp, weapon: p.weapon, critSeed: statelessRandom(slot.critSeed, tick) };
}
export function matchesGear(p, hero) {
    return (
        hero?.weapon === p.weapon &&
        Object.entries(gearStats(p)).every(([name, value]) => {
            if (p.place === 'castle' && (name === 'helm' || name === 'revive')) {
                return Number.isInteger(hero[name]) && hero[name] >= 0 && hero[name] <= value;
            }
            return hero[name] === value;
        })
    );
}
function syncGear(p) {
    const hero = p.battle.hero;
    if (hero.weapon !== p.weapon) {
        equip(hero, p.weapon);
    }
    Object.assign(hero, gearStats(p));
}
function enter(p, at, world, slot) {
    const { tick, hunt } = world;
    const battle = createBattle();
    equip(battle.hero, p.weapon);
    const { x, y, angle } = villageToField({ x: at.x, y: EXITS[0].y - 11, angle: at.angle }, hunt.seed);
    Object.assign(battle.hero, combatGear(p, slot, tick), { x, y, angle });
    Object.assign(p, { place: 'field', battle, input: {}, lastInput: tick, region: regionAt(x, y, hunt.seed) });
}
function lose(p, source, emit) {
    const timeMs = p.battle?.timeMs ?? 0;
    Object.assign(p, {
        place: 'dead',
        bag: emptyBag(),
        gear: createGear(),
        weapon: UNARMED,
        hp: 100,
        hpDebt: 0,
        input: {},
        battle: null,
    });
    emit({ type: 'world-fall', id: p.id, source, timeMs });
}
export function neutralField(p) {
    p.input = {};
    if (p.battle) {
        p.battle.queued = null;
        const h = p.battle.hero;
        h.leapMs = 0;
        h.charging = h.chargeMs = h.parryBufferMs = h.dodgeBufferMs = 0;
    }
}
function manageGear(p, actor, action, emit) {
    if (actor.state !== 'title') {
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
        p.blockTravel = !!v.blockTravel;
        const held = { ...v };
        for (const k of ['attackPressed', 'heavyPressed', 'parryPressed', 'jump', 'jumpCancel', 'dodge']) {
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
    p.altarTicks = p.place === 'village' && at?.nearby === 'altar' && !at.walk ? p.altarTicks + 1 : 0;
    if (p.place === 'shadow') {
        return;
    }
    const exit = EXITS[0];
    if (p.place === 'village' && slot.actor.state === 'title' && at) {
        if (!p.blockTravel && at.walk && at.angle < 0 && at.y <= exit.y && Math.abs(at.x - exit.x) <= exit.halfWidth) {
            slot.actor.command({ type: 'walk', id: slot.walkId });
            enter(p, at, world, slot);
            emit({ type: 'world-enter', id: p.id, region: p.region });
        }
        return;
    }
    if (p.place !== 'field' || !hero?.hp) {
        waitAt(p, null, dtMs);
        return;
    }
    const seed = world.hunt.seed;
    const gate = returnGate(hero, seed);
    const ready = !p.blockTravel && canEquip(hero) && !hero.z && !p.battle.queued;
    if (gate && ready) {
        const south = villageToField({ x: exit.x, y: exit.y, angle: M.PI / 2 }, seed).angle;
        const { moveX = 0, moveY = 0 } = p.input;
        if (moveX * M.cos(south) + moveY * M.sin(south) <= 0.001) {
            return;
        }
        const arrival = fieldToVillage({ x: hero.x, y: hero.y, angle: M.atan2(moveY, moveX) }, seed);
        arrival.x = M.max(exit.x - exit.halfWidth, M.min(exit.x + exit.halfWidth, arrival.x));
        arrival.y = exit.arrival.y;
        Object.assign(p, { hp: hero.hp, place: 'village', region: null, battle: null, input: {} });
        slot.actor.command({
            type: 'walk',
            id: slot.walkId,
            scene: 'village',
            at: { ...arrival, seed },
            graves: slot.graves,
        });
        emit({ type: 'world-return', id: p.id, region: gate.region, at: arrival });
        return;
    }
    // A lost draw is not a place in a queue. Re-arm only after moving.
    if (p.input.moveX || p.input.moveY || !atCastle(hero, seed)) {
        waitAt(p, null, dtMs);
        return;
    }
    if (p.waitMs >= GATE_WAIT_MS) {
        return;
    }
    const stopped = ready && world.tick - p.lastInput <= 10;
    if (waitAt(p, stopped ? 'boss' : null, dtMs)) {
        requestChallenge(slot);
    }
}
export const worldRule = {
    key: 'world',
    checkpoint: (world) => saveHunt(world.hunt),
    restore: (world, solver) => loadHunt(world.hunt, solver),
    dispose: (world) => disposeHunt(world.hunt),
    validate(value, ids, seed) {
        return (
            (!value?.solver ||
                (value.solver.bytes instanceof Uint8Array &&
                    value.solver.bytes.length > 0 &&
                    Array.isArray(value.solver.handles) &&
                    value.solver.handles.length <= ids.length + value.hunt.monsters.length)) &&
            value?.players?.length === ids.length &&
            validOfferings(value.offerings) &&
            value.hunt?.seed === seed &&
            value.players.every(
                (p, i) =>
                    p.id === ids[i] &&
                    Object.keys(p.bag ?? {}).length === materials.length &&
                    materials.every((k) => Number.isSafeInteger(p.bag?.[k]) && p.bag[k] >= 0) &&
                    validGear(p.gear, p.weapon) &&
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
            value.hunt.drops.every((drop) => materials.includes(drop?.item))
        );
    },
    create(ids, seed) {
        return {
            tick: 0,
            lastLoot: null,
            offerings: emptyOfferings(),
            hunt: createHunt(seed),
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
                battle: null,
                input: {},
                lastInput: 0,
                gate: null,
                waitMs: 0,
                altarTicks: 0,
                blockTravel: false,
            })),
        };
    },
    valid(action) {
        return gearActionValid(action) || validOffer(action);
    },
    step(world, commands, { tick, dtMs, emit, slots, requestChallenge }) {
        world.tick = tick;
        const { players, hunt } = world;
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
            }
        }
        if (offers.length) {
            offerWeapons(world, slots, offers, emit);
        }
        const hunters = players.filter((p) => p.place === 'field');
        for (const p of hunters) {
            syncGear(p);
        }
        stepHunt(hunt, hunters, tick, emit);
        for (const p of hunters) {
            trackCombat(world, p);
            const h = p.battle.hero;
            p.hp = h.hp;
            p.region = regionAt(h.x, h.y, hunt.seed);
            for (const k of ['attackPressed', 'heavyPressed', 'parryPressed', 'jump', 'jumpCancel', 'dodge']) {
                p.input[k] = false;
            }
            if (h.hp <= 0) {
                lose(p, 'field', emit);
                const slot = slots.get(p.id);
                slot.lifeId++;
                slot.epoch++;
                p.place = 'village';
                p.region = null;
                slot.actor.command({
                    type: 'walk',
                    id: slot.walkId,
                    scene: 'village',
                    at: { seed: hunt.seed },
                    graves: slot.graves,
                });
                emit({ type: 'world-return', id: p.id });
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
                lose(p, 'castle', emit);
            }
        }
        for (const p of players) {
            travel(p, slots.get(p.id), world, dtMs, emit, requestChallenge);
        }
    },
};
