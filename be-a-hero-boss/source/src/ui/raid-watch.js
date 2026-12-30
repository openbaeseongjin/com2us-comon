import { RaidCamera } from '../view/raid-camera.js';
import { rivals } from './solo-race.js';

const colors = [0x85e9a0, 0xff7378, 0x75cfff, 0xffd354];
const meter = '<div><span></span><b></b><i></i></div>';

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
        this.panel = document.createElement('aside');
        this.panel.id = 'raid-watch';
        this.panel.hidden = true;
        this.panel.setAttribute('aria-label', '마왕전 실시간 관전');
        this.panel.innerHTML = '<canvas aria-hidden="true"></canvas><header>' + meter + meter + '</header>';
        this.canvas = this.panel.firstChild;
        this.meters = this.panel.lastChild.children;
        game.stage.signal.addEventListener('abort', () => this.panel.remove(), { once: true });
    }
    update(match, watching) {
        this.panel.hidden = !watching;
        if (!watching) {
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
        const name = this.game.online ? seat + 1 + '번 용사' : rivals[seat - 1];
        health(this.meters[0], name, arena.hero, false);
        health(this.meters[1], '마왕', arena.boss, true);
        this.panel.classList.toggle('danger', arena.boss.hp <= arena.boss.maxHp * 0.25);
        this.camera ??= new RaidCamera(this.game.stage, this.canvas);
        this.camera.draw(arena, challenge.id, colors[seat]);
    }
}
