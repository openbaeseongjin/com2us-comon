import { closest, distance } from '../field-route.js';
import { ITEMS, UNARMED, isEquipped, levelOf, price, ready } from '../gear.js';
import { HUNT_TYPES } from '../hunt.js';
import { offeringFor, shouldReturn, wantedMaterials, wantsChallenge } from '../village-ai.js';
import { PolicySpace } from './space.js';

const MATERIALS = ['fang', 'shard', 'heart'];

function villageGoal(tick, seat, view, p) {
    // This reproduces ONLY the V0 teacher's private goal for clean imitation
    // labels at shared street corners. It is never consulted in inference.
    if (offeringFor(view, p)) {
        return 4;
    }
    const item = ITEMS.find((candidate) => {
        const level = levelOf(p, candidate);
        const empty = candidate.slot === 'weapon' ? p.weapon === UNARMED : !p.gear.worn[candidate.slot];
        return ((empty && level < 0) || isEquipped(p, candidate)) && ready(p, price(candidate, level));
    });
    if (item) {
        return 3;
    }
    return wantsChallenge(tick, seat, view, p) ? 5 : seat % 2 ? 2 : 1;
}

function huntingGoal(tick, seat, view, p, action) {
    const h = p.battle.hero;
    const { value } = action;
    const world = view.content.world;
    if (Number.isFinite(value.heading)) {
        return -1;
    }
    if (shouldReturn(p) || wantsChallenge(tick, seat, view, p) || offeringFor(view, p)) {
        return 6;
    }
    const wanted = wantedMaterials(p);
    const need = (key) => !wanted.length || wanted.includes(key);
    const { monsters, drops } = world.hunt;
    const drop = closest(
        h,
        drops.filter((d) => need(d.item) && distance(h, d) < 165),
    );
    if (drop) {
        return 11 + MATERIALS.indexOf(drop.item);
    }
    const active = monsters.filter((m) => m.hp > 0);
    const target =
        closest(
            h,
            active.filter((m) => need(HUNT_TYPES[m.kind].item)),
        ) ?? closest(h, active);
    return target ? 8 + MATERIALS.indexOf(HUNT_TYPES[target.kind].item) : -1;
}

/** V2-only imitation adapter; runtime policy never imports this class. */
export class PolicyTeacher {
    static label(view, state, action, options = PolicySpace.choicesV2(view, state)) {
        const p = view.content.world.players.find((v) => v.id === view.id);
        const seat = view.content.world.players.indexOf(p);
        const tick = view.content.world.tick;
        let preferred = -1;
        if (p.place === 'village' && action?.type === 'move') {
            preferred = villageGoal(tick, seat, view, p);
        } else if (p.place === 'field' && action?.type === 'input') {
            preferred = huntingGoal(tick, seat, view, p, action);
        }
        const candidate = options.find((o) => o.id === preferred)?.command;
        if (candidate?.type === 'move') {
            if (Math.abs(candidate.x - action.x) < 1e-6 && Math.abs(candidate.y - action.y) < 1e-6) {
                return preferred;
            }
        } else if (candidate?.type === 'input') {
            const same = ['moveX', 'moveY'].every(
                (key) => Math.abs((candidate.value[key] || 0) - (action.value[key] || 0)) < 1e-6,
            );
            const flags = ['attackPressed', 'heavyPressed', 'heavyHeld', 'parryPressed', 'jump', 'dodge'];
            if (same && flags.every((key) => Boolean(candidate.value[key]) === Boolean(action.value[key]))) {
                return preferred;
            }
        }
        // A hidden material is not a legal target feature in V2. Project this
        // demonstration onto the corresponding generic minimap marker, even
        // when the teacher's invisible goal would have been elsewhere.
        if (p.place === 'field' && preferred >= 8 && preferred <= 13) {
            const generic = preferred <= 10 ? 1 : 2;
            if (options.some((row) => row.id === generic)) {
                return generic;
            }
        }
        // Combat and unusual inputs use V1 geometric projection; all labels
        // are still legal candidates, not arbitrary teacher commands.
        let choices = options;
        if (p.place === 'field' && action?.type === 'input' && Number.isFinite(action.value.heading)) {
            const tactical = options.filter((row) => row.id >= 63);
            if (tactical.length) {
                // The teacher is already facing a local opponent, not picking a
                // distant minimap destination; never turn that idle into travel.
                choices = tactical;
            }
        }
        return PolicySpace.teacherIndex(view, state, action, choices);
    }
}
