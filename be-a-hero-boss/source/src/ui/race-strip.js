import { castleGate, villageGate } from '../sim/world-map.js';
import { weaponIcon } from './arsenal.js';
import { seatColors, rivalName } from './rival-labels.js';
import { RaceEvents } from './race-events.js';

export function progressOf(p, gate, length) {
    if (p.place === 'castle') {
        return 1;
    }
    const hero = p.battle?.hero;
    if (!hero || (p.place !== 'field' && p.shadowFrom !== 'field')) {
        return 0;
    }
    return Math.max(0, 1 - Math.hypot(hero.x - gate.x, hero.y - gate.y) / length);
}

// Keep badges legible in a pack. Only the dots on the rail indicate distance.
export function spread(points, width, gap) {
    const order = points.map((at, seat) => ({ at, seat })).sort((a, b) => a.at - b.at);
    let left = 0;
    for (const item of order) {
        item.x = Math.max(left, item.at);
        left = item.x + gap;
    }
    let right = width;
    const result = [];
    for (const item of order.reverse()) {
        result[item.seat] = Math.min(right, item.x);
        right = result[item.seat] - gap;
    }
    return result;
}

export class RaceStrip {
    constructor() {
        this.events = new RaceEvents();
        this.root = document.createElement('div');
        this.root.id = 'race-strip';
        this.root.hidden = true;
        this.root.innerHTML =
            '<section><span>마을</span><div></div><span>마왕성</span></section><output hidden></output>';
        this.rail = this.root.querySelector('div');
        this.notice = this.root.querySelector('output');
        this.badges = seatColors.map((color) => {
            const badge = document.createElement('div');
            badge.style.color = color;
            badge.innerHTML = '<i></i><b><span></span><svg viewBox="0 0 32 32"><path/></svg></b>';
            this.rail.append(badge);
            return badge;
        });
        document.body.append(this.root);
        new ResizeObserver(([entry]) => {
            this.width = entry.contentRect.width;
        }).observe(this.rail);
    }
    update(game) {
        const { current, modes, battle, online } = game;
        const match = battle.match;
        const visible =
            match &&
            !match.winner &&
            !online?.finished &&
            !game.latency &&
            (current === modes.hunt || (current === modes.village && !modes.village.ui.busy));
        const event = match && !game.latency ? this.events.update(match) : null;
        if (this.root.hidden === !!visible) {
            this.root.hidden = !visible;
        }
        if (!visible) {
            this.until = 0;
            return;
        }
        const { world, localId } = match;
        const { players, hunt } = world;
        if (event) {
            this.notice.style.setProperty('--accent', seatColors[event.seat]);
            this.notice.textContent = rivalName(event.seat, online) + ' · ' + event.text;
            this.until = performance.now() + 3000;
        }
        const showing = performance.now() < this.until;
        if (this.notice.hidden === showing) {
            this.notice.hidden = !showing;
        }
        const width = this.width;
        if (!width || (this.tick === match.tick && this.drawWidth === width && this.matchId === match.matchId)) {
            return;
        }
        this.tick = match.tick;
        this.matchId = match.matchId;
        this.drawWidth = width;
        const gate = castleGate(hunt.seed),
            start = villageGate(hunt.seed);
        const length = Math.hypot(start.x - gate.x, start.y - gate.y);
        const points = players.map((p) => progressOf(p, gate, length) * width);
        const xs = spread(points, width, Math.min(44, width / 3));
        players.forEach((p, seat) => {
            const badge = this.badges[seat];
            const self = p.id === localId;
            const label = self ? '나' : online ? String(seat + 1) : ['', '적', '청', '금'][seat];
            const status = { shadow: '분신', dead: '†', castle: '⚔' }[p.place];
            const key = label + ':' + p.weapon + ':' + p.place;
            if (badge.dataset.key !== key) {
                badge.dataset.key = key;
                badge.classList.toggle('mine', self);
                badge.querySelector('span').textContent = status ?? label;
                badge.setAttribute(
                    'aria-label',
                    (self ? '나' : rivalName(seat, online)) + (status ? ' ' + status : ''),
                );
                badge.querySelector('path').setAttribute('d', weaponIcon(p.weapon));
            }
            const dx = points[seat] - xs[seat];
            badge.style.transform = 'translateX(' + xs[seat] + 'px)';
            const line = badge.firstChild;
            line.style.height = Math.hypot(dx, 9) + 'px';
            line.style.transform = 'rotate(' + Math.atan2(-dx, 9) + 'rad)';
        });
    }
}
