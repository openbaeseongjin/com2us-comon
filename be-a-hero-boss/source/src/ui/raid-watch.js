import { RaidCamera } from '../view/raid-camera.js';
import { rivalName, seatColors } from './rival-labels.js';

const colors = seatColors.map((color) => parseInt(color.slice(1), 16));
const meter = '<span><span></span><b></b><i></i></span>';

function health(row, name, actor, percent) {
    const ratio = Math.max(0, Math.min(1, actor.hp / actor.maxHp));
    const label = percent ? Math.ceil(100 * ratio) + '%' : Math.ceil(actor.hp).toString();
    if (row.firstChild.textContent !== name) {
        row.firstChild.textContent = name;
    }
    if (row.children[1].textContent !== label) {
        row.children[1].textContent = label;
        row.lastChild.style.transform = 'scaleX(' + ratio + ')';
    }
}

export class RaidWatch {
    constructor(game) {
        this.game = game;
        this.panel = document.createElement('button');
        this.panel.type = 'button';
        this.panel.id = 'raid-watch';
        this.panel.dataset.gamekitUi = '';
        this.panel.hidden = true;
        this.panel.innerHTML = `<canvas aria-hidden="true"></canvas>
            <span class="watch-gear"></span>
            <span class="watch-health">${meter}${meter}</span>
            <span class="watch-action"><kbd>G</kbd><strong></strong></span>`;
        this.canvas = this.panel.firstChild;
        this.meters = this.panel.querySelector('.watch-health').children;
        this.action = this.panel.querySelector('strong');
        this.equipment = this.panel.querySelector('.watch-gear');
        this.panel.onclick = (event) => {
            // The surrounding gear dialog also delegates its item buttons.
            event.stopPropagation();
            if (
                !this.panel.disabled &&
                game.battle.match?.challenge?.id === this.challenge &&
                game.current !== game.modes.shadow
            ) {
                game.toggleShadow();
            }
        };
        game.stage.signal.addEventListener('abort', () => this.panel.remove(), { once: true });
    }
    update(match, reason, preview) {
        this.panel.hidden = !match;
        if (!match) {
            this.challenge = null;
            if (this.camera) {
                this.camera.challenge = null;
            }
            return;
        }
        // A modal dialog lives in the browser top layer. Dock the feed
        // beneath its scrollable item list without covering any buttons.
        const parent = document.querySelector('.gear-panel[open] .gear-list') ?? document.body;
        if (this.panel.parentNode !== parent) {
            parent.append(this.panel);
            // Rebuilding the dialog scrolls the selection before the live feed
            // claims its space. Recheck just once after docking.
            if (parent !== document.body) {
                parent.querySelector('.gear-scroll [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
            }
        }
        const { arena, world, challenge } = match;
        const seat = world.players.findIndex((p) => p.id === challenge.playerId);
        const name = rivalName(seat, this.game.online);
        if (this.challenge !== challenge.id) {
            this.challenge = challenge.id;
            this.equipment.textContent = preview(world.players[seat]);
        }
        const action = reason || '분신으로 개입';
        if (this.action.textContent !== action) {
            this.action.textContent = action;
            this.panel.disabled = !!reason;
        }
        health(this.meters[0], name, arena.hero, false);
        health(this.meters[1], '마왕', arena.boss, true);
        this.panel.classList.toggle('danger', arena.boss.hp <= arena.boss.maxHp * 0.25);
        this.camera ??= new RaidCamera(this.game.stage, this.canvas);
        this.camera.draw(arena, challenge.id, colors[seat]);
    }
}
