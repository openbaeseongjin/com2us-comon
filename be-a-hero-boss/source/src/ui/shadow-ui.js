import { RaidWatch } from './raid-watch.js';
import { STEP_MS } from '../sim/frame.js';
import { shadowBlock } from '../sim/shadows.js';
import { ITEMS, MATERIALS } from '../sim/gear.js';
import { lootPool, standings } from '../sim/shadow-loot.js';
import { rivals } from './solo-race.js';
import { POWERS } from '../sim/offerings.js';
import { attackLabel } from '../view/offer-cue.js';

const itemNames = new Map(ITEMS.map(({ id, name }) => [id, name]));
function preview(challenger) {
    const pool = lootPool(challenger);
    if (!pool.length) {
        return '도전자 착용 장비 없음';
    }
    const first = pool[0];
    return `도전자 · ${itemNames.get(first.item)} +${first.originalLevel}${pool.length > 1 ? ' 외 ' + (pool.length - 1) + '개' : ''}`;
}
function rewardText(reward) {
    if (!reward) {
        return '받은 전리품 없음';
    }
    if (reward.material) {
        return `중복 장비 · ${MATERIALS[reward.material].name} ${reward.amount}개 획득`;
    }
    const name = itemNames.get(reward.item);
    return reward.previousLevel < 0
        ? `${name} +${reward.level} 획득`
        : `${name} +${reward.previousLevel} → +${reward.level}`;
}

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
        this.watch = new RaidWatch(game);
        const toggle = () => game.toggleShadow();
        const invite = (this.invite = document.createElement('button'));
        invite.id = 'shadow-join';
        invite.type = 'button';
        invite.dataset.gamekitUi = '';
        invite.innerHTML = key('G') + '<span><strong></strong><small></small></span>';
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
        <footer>${key('WASD')} 이동 ${key('좌클릭')} <span></span> ${key('우클릭')} <span></span> ${key('F')} <span></span>
        ${key('Shift')} <span></span> ${key('V')} 조준</footer>
        <button type="button" class="pad jump shadow-aim">조준</button>`;
        hud.querySelector('#shadow-return').onclick = toggle;
        hud.querySelector('.shadow-aim').onclick = () => game.current.command('replay');
        this.self = hud.querySelector('.shadow-self');
        this.contribution = document.createElement('div');
        this.contribution.className = 'shadow-contribution';
        this.self.append(this.contribution);
        this.target = hud.querySelector('.shadow-target');
        this.clock = hud.querySelector('.shadow-clock');
        this.hints = hud.querySelectorAll('footer span');
        this.pads = ['attack', 'heavy', 'parry', 'dodge'].map((action) => document.querySelector('#touch .' + action));
        this.loot = document.createElement('div');
        this.loot.id = 'shadow-loot';
        this.loot.hidden = true;
        this.loot.setAttribute('role', 'status');
        this.loot.innerHTML = '<span></span><strong></strong>';
        document.body.append(hud, this.loot);
        game.contentEvents.addEventListener('confirmed', ({ detail }) => {
            if (detail.type === 'shadow-loot') {
                this.settle(detail);
            }
        });
    }

    settle({ challengerId, entries }) {
        const { battle, modes, online } = this.game;
        const local = modes.hunt.id;
        if (challengerId === local) {
            const transfers = entries
                .filter((entry) => entry.reward)
                .map(({ id, reward }) => {
                    const seat = battle.match.world.players.findIndex((p) => p.id === id);
                    const recipient = online ? `${seat + 1}번 용사` : rivals[seat - 1];
                    const item = `${itemNames.get(reward.item)} +${reward.originalLevel}`;
                    const received = reward.material
                        ? `${MATERIALS[reward.material].name} ${reward.amount}개`
                        : `+${reward.level}`;
                    return `${item} → ${recipient} (${received})`;
                });
            battle.hud.shadowLoot = transfers.join('\n');
            return;
        }
        const mine = entries.find(({ id }) => id === local);
        if (mine) {
            text(
                this.loot.querySelector('span'),
                `분신 기여 ${mine.rank}위 · 누적 피해 ${mine.damage} (${mine.percent}%)`,
            );
            text(this.loot.querySelector('strong'), rewardText(mine.reward));
            this.unread = true;
        }
    }

    update() {
        const { modes, current, battle, online, gear, latency } = this.game;
        const m = battle.match;
        const playing = m?.challenge && !m.winner && !online?.finished && !latency;
        const challenger = playing && m.challenge.playerId === m.localId;
        this.watch.update(m, !!(playing && m.arena && !challenger && current !== modes.shadow));
        const p = modes.hunt.self;
        const canRead =
            !gear.active &&
            !modes.village.ui.busy &&
            !modes.hunt.choosing &&
            (current === modes.village || current === modes.hunt);
        if (this.unread && canRead) {
            this.unread = false;
            this.until = performance.now() + 3000;
        }
        this.loot.hidden = !canRead || !(performance.now() < this.until);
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
            text(this.invite.querySelector('strong'), reason ? '분신 · ' + reason : '분신으로 개입');
            text(
                this.invite.querySelector('small'),
                preview(m.world.players.find((other) => other.id === m.challenge.playerId)),
            );
        }
        const shadows = m?.arena?.shadows ?? [];
        const alert = challenger && current === modes.battle && battle.fighting && shadows.length;
        this.warning.hidden = !alert;
        if (alert) {
            const arriving = shadows.some((s) => s.spawning);
            this.warning.classList.toggle('summoning', arriving);
            const imminent = shadows
                .filter((s) => s.state === 'windup' && s.hp > 0 && !s.reaction)
                .sort((a, b) => a.timerMs - b.timerMs)[0];
            const action = imminent && (attackLabel(imminent) || (imminent.shieldMs > 0 ? '방패 돌진' : ''));
            const hint = action || (arriving ? '소환 중' : shadows.some((s) => s.shieldMs > 0) ? '정면 방어' : '');
            text(this.warning, `분신 ${shadows.length}체${hint ? ' · ' + hint : ''}`);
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
        const mine = standings(m.arena).find((entry) => entry.id === m.localId);
        text(
            this.contribution,
            mine
                ? `누적 피해 ${mine.damage} · 기여 ${mine.percent}% · ${mine.rank}위`
                : '누적 피해 0 · 기여 0% · 순위 없음',
        );
        health(this.self, actor);
        health(this.target, hero);
        text(this.self.querySelector('small'), `강인도 ${actor.poise} / ${actor.maxPoise}`);
        text(this.target.querySelector('small'), `마왕 체력 ${Math.ceil((100 * boss.hp) / boss.maxHp)}%`);
        const remaining = ((actor.spawning ? actor.spawnUntil : actor.endTick) - m.tick) * STEP_MS;
        text(this.clock.querySelector('span'), actor.spawning ? '소환 중' : '남은 시간');
        text(this.clock.querySelector('b'), seconds(remaining) + '초');
        this.clock.classList.toggle('urgent', !actor.spawning && remaining <= 5000);
        const { normal, heavy, special } = m.arena.offerings;
        const skill = POWERS[special]?.shadow ?? '돌진';
        const dash = actor.rushCooldownMs > 0 ? skill + ' ' + seconds(actor.rushCooldownMs) : skill;
        const dodge = actor.dodgeCooldownMs > 0 ? '구르기 ' + seconds(actor.dodgeCooldownMs) : '구르기';
        const labels = [POWERS[normal]?.shadow ?? '베기', POWERS[heavy]?.shadow ?? '강타', dash, dodge];
        this.hints.forEach((span, i) => text(span, labels[i]));
        this.saved ??= this.pads.map((pad) => pad.textContent);
        this.labels = labels.map((label) => label.replaceAll(' ', '\n'));
        this.pads.forEach((pad, i) => text(pad, this.labels[i]));
    }
}
