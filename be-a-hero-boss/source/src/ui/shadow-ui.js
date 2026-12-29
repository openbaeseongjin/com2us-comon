import { STEP_MS } from '../sim/frame.js';
import { shadowBlock } from '../sim/shadows.js';

const seconds = (ms) => (Math.ceil(Math.max(0, ms) / 100) / 10).toFixed(1);
function text(element, value) {
    if (element.textContent !== value) {
        element.textContent = value;
    }
}
function health(element, actor) {
    text(element.querySelector('b'), actor.hp + ' / ' + actor.maxHp);
    element.querySelector('.bar').style.setProperty('--value', actor.hp / actor.maxHp);
}
const key = (label) => `<kbd>${label}</kbd>`;
const meter = (name, title) => `<section class="shadow-meter ${name}">
    <div class="row"><strong>${title}</strong><b></b></div>
    <div class="bar"></div><small></small>
</section>`;

export class ShadowUI {
    constructor(game) {
        this.game = game;
        const toggle = () => game.toggleShadow();
        const invite = (this.invite = document.createElement('button'));
        invite.id = 'shadow-join';
        invite.type = 'button';
        invite.dataset.gamekitUi = '';
        invite.innerHTML = key('G') + '<span></span>';
        invite.hidden = true;
        invite.onclick = toggle;
        this.village = document.querySelector('#village');
        this.field = document.querySelector('#hunt-ui .hunt-profile');
        const warning = (this.warning = document.createElement('span'));
        warning.className = 'shadow-warning';
        warning.setAttribute('role', 'status');
        warning.hidden = true;
        document.querySelector('#hud .boss .row strong').after(warning);
        const hud = (this.hud = document.createElement('div'));
        hud.className = 'screen';
        hud.id = 'shadow-hud';
        hud.hidden = true;
        hud.dataset.gamekitUi = '';
        hud.innerHTML = `<header>
            ${meter('shadow-self', '내 분신')}
            <section class="shadow-clock"><span></span><b></b>
                <button type="button" id="shadow-return">${key('G')}용사 복귀</button>
            </section>
            ${meter('shadow-target', '도전자')}
        </header>
        <footer>${key('WASD')} 이동 ${key('좌클릭')} 베기 ${key('우클릭')} 강타 ${key('F')} <span></span>
        ${key('Shift')} <span></span> ${key('V')} 조준</footer>
        <button type="button" class="pad jump shadow-aim">조준</button>`;
        hud.querySelector('#shadow-return').onclick = toggle;
        hud.querySelector('.shadow-aim').onclick = () => game.current.command('replay');
        this.self = hud.querySelector('.shadow-self');
        this.target = hud.querySelector('.shadow-target');
        this.clock = hud.querySelector('.shadow-clock');
        this.hints = hud.querySelectorAll('footer span');
        this.pads = ['attack', 'heavy', 'parry', 'dodge'].map((action) => document.querySelector('#touch .' + action));
        document.body.append(hud);
    }

    update() {
        const { modes, current, battle, online, gear, latency } = this.game;
        const m = battle.match;
        const playing = m?.challenge && !m.winner && !online?.finished && !latency;
        const challenger = playing && m.challenge.playerId === m.localId;
        const p = modes.hunt.self;
        const offer =
            playing &&
            !challenger &&
            p &&
            !gear.active &&
            ((current === modes.hunt && modes.hunt.fighting) || (current === modes.village && modes.village.walking));
        this.invite.hidden = !offer;
        if (offer) {
            const parent = current === modes.hunt ? this.field : this.village;
            if (this.invite.parentNode !== parent) {
                parent.append(this.invite);
            }
            const reason = shadowBlock(m.world, p);
            this.invite.disabled = !!reason;
            text(this.invite.querySelector('span'), reason ? '분신 · ' + reason : '분신으로 개입');
        }
        const shadows = m?.arena?.shadows ?? [];
        const alert = challenger && current === modes.battle && battle.fighting && shadows.length;
        this.warning.hidden = !alert;
        if (alert) {
            const arriving = shadows.some((s) => s.spawning);
            this.warning.classList.toggle('summoning', arriving);
            text(this.warning, `분신 ${shadows.length}체${arriving ? ' · 소환 중' : ''}`);
        }
        const actor = playing && current === modes.shadow && shadows.find((s) => s.id === m.localId);
        this.hud.hidden = !actor;
        if (!actor) {
            if (this.saved) {
                this.pads.forEach((pad, i) => {
                    if (pad.textContent === this.labels[i]) {
                        text(pad, this.saved[i]);
                    }
                });
                this.saved = null;
            }
            return;
        }
        const { hero, boss } = m.arena;
        health(this.self, actor);
        health(this.target, hero);
        text(this.self.querySelector('small'), `강인도 ${actor.poise} / ${actor.maxPoise}`);
        text(this.target.querySelector('small'), `마왕 체력 ${Math.ceil((100 * boss.hp) / boss.maxHp)}%`);
        const remaining = ((actor.spawning ? actor.spawnUntil : actor.endTick) - m.tick) * STEP_MS;
        text(this.clock.querySelector('span'), actor.spawning ? '소환 중' : '남은 시간');
        text(this.clock.querySelector('b'), seconds(remaining) + '초');
        this.clock.classList.toggle('urgent', !actor.spawning && remaining <= 5000);
        const dash = actor.rushCooldownMs > 0 ? '돌진 ' + seconds(actor.rushCooldownMs) : '돌진';
        const dodge = actor.dodgeCooldownMs > 0 ? '구르기 ' + seconds(actor.dodgeCooldownMs) : '구르기';
        text(this.hints[0], dash);
        text(this.hints[1], dodge);
        this.saved ??= this.pads.map((pad) => pad.textContent);
        this.labels = ['베기', '강타', dash.replace(' ', '\n'), dodge.replace(' ', '\n')];
        this.pads.forEach((pad, i) => text(pad, this.labels[i]));
    }
}
