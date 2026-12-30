import { shadowHeavyPattern } from '../sim/shadow-combat.js';
import { RaidWatch } from './raid-watch.js';
import { STEP_MS } from '../sim/frame.js';
import { ITEMS, MATERIALS } from '../sim/gear.js';
import { lootPool, standings } from '../sim/shadow-loot.js';
import { rivals } from './solo-race.js';
import { POWERS } from '../sim/offerings.js';
import { attackLabel } from '../view/offer-cue.js';

const itemNames = new Map(ITEMS.map(({ id, name }) => [id, name]));
function preview(challenger) {
    const pool = lootPool(challenger);
    if (!pool.length) {
        return '착용 장비 없음';
    }
    const first = pool[0];
    return `${itemNames.get(first.item)} +${first.originalLevel}${pool.length > 1 ? ' 외 ' + (pool.length - 1) + '개' : ''}`;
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
        <footer>
            <div class="shadow-combo"><span>평타</span><span>평타</span><span>스매시</span></div>
            <div class="shadow-keys">${key('좌클릭')} 평타 ${key('우클릭')} 스매시 ${key('Shift')} 구르기</div>
        </footer>`;
        hud.querySelector('#shadow-return').onclick = toggle;
        this.combo = hud.querySelector('.shadow-combo');
        this.self = hud.querySelector('.shadow-self');
        this.contribution = document.createElement('div');
        this.contribution.className = 'shadow-contribution';
        this.self.append(this.contribution);
        this.target = hud.querySelector('.shadow-target');
        this.clock = hud.querySelector('.shadow-clock');
        this.pads = ['attack', 'heavy', 'dodge'].map((action) => document.querySelector('#touch .' + action));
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
        const watch = playing && m.arena && !challenger && current !== modes.shadow;
        this.watch.update(watch ? m : null, watch ? modes.shadow.joinReason : '', preview);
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
                    pad.classList.remove('finish-ready', 'on-cooldown');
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
        const rush = shadowHeavyPattern(actor, hero) === 'rush';
        const finishing = actor.finisher && actor.pattern === 'smash' && ['windup', 'active'].includes(actor.state);
        const finish = !rush && actor.chain === 2;
        const link = actor.chain > 0 || finishing;
        const normalName = POWERS[normal]?.shadow ?? (actor.chain === 1 ? '되베기' : '베기');
        const rushName = POWERS[special]?.shadow ?? '돌진';
        const smashName = POWERS[heavy]?.shadow ?? '내려찍기';
        const specialName = rush ? rushName : finish ? '마무리' : smashName;
        const wait = rush && actor.rushCooldownMs > 0;
        const dodge = actor.dodgeCooldownMs > 0 ? '구르기\n' + seconds(actor.dodgeCooldownMs) : '구르기';
        const detail = wait ? '돌진 ' + seconds(actor.rushCooldownMs) + '초' : specialName;
        const steps = this.combo.children;
        // Long range uses the same smash control. Don't suggest slashing air.
        this.combo.classList.toggle('closing', rush && !finishing);
        text(steps[0], normal ? POWERS[normal].shadow : '평타');
        text(steps[1], normal === 'greatsword' ? '2타' : '평타');
        text(steps[2], finishing ? '마무리 내려찍기' : '스매시 · ' + detail);
        steps[0].classList.toggle('linked', link);
        steps[1].classList.toggle('linked', actor.chain === 2 || finishing);
        steps[2].classList.toggle('linked', finish || finishing);
        this.pads[1].classList.toggle('finish-ready', finish);
        this.pads[1].classList.toggle('on-cooldown', wait);
        this.pads[2].classList.toggle('on-cooldown', actor.dodgeCooldownMs > 0);
        this.saved ??= this.pads.map((pad) => pad.textContent);
        this.labels = [
            '평타' + (normal || actor.chain === 1 ? '\n' + normalName : ''),
            '스매시\n' + (wait ? seconds(actor.rushCooldownMs) : specialName),
            dodge,
        ];
        this.pads.forEach((pad, i) => text(pad, this.labels[i]));
    }
}
