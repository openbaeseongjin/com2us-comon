import { POWERS } from '../sim/offerings.js';

// The move already telegraphed keeps its variant even if someone donates mid-swing.
export function attackLabel(actor) {
    const power = [null, POWERS.greatsword, POWERS.axe, POWERS.hammer, POWERS.spear][actor.variantId];
    if (!power || !['windup', 'active'].includes(actor.state)) {
        return '';
    }
    const name = actor.shadow ? power.shadow : power.boss;
    if (power === POWERS.greatsword) {
        return name + (actor.second ? ' 2타' : ' 1타');
    }
    if (power === POWERS.hammer && actor.second) {
        return '지진 충격파';
    }
    return name;
}
