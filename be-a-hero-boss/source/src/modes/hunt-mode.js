import { HuntScene } from '../scenes/hunt.js';
import { HuntUI } from '../ui/hunt-ui.js';
import { weaponNotice } from '../ui/arsenal.js';
import { canEquip } from '../sim/core.js';
import { REGIONS } from '../sim/world-map.js';
import { POWERS } from '../sim/offerings.js';

const materials = { fang: '잿빛 송곳니', shard: '부서진 검 조각', heart: '잉걸 심장' };
const sounds = { 'hunt-hit': 'hit', 'hunt-hurt': 'hurt', 'hunt-parry': 'parrySuccess' };
export class HuntMode {
    walking = false;
    #arrival = null;
    #choice = false;
    #active = false;
    #hintMs = 0;
    #region = '';
    constructor(game) {
        this.game = game;
        this.ui = new HuntUI((a) => this.command(a));
        this.scene = new HuntScene(game.stage, game.battle.scene);
        this.note = document.createElement('div');
        this.note.id = 'field-note';
        this.note.hidden = true;
        document.body.append(this.note);
        this.panel = document.createElement('div');
        this.panel.id = 'field-fall';
        this.panel.hidden = true;
        this.panel.dataset.gamekitUi = '';
        document.body.append(this.panel);
        game.contentEvents.addEventListener('confirmed', ({ detail }) => this.handle(detail));
    }
    get world() {
        return this.game.battle.match?.world;
    }
    get id() {
        return this.game.online?.init.id ?? 'player';
    }
    get self() {
        return this.world?.players.find((p) => p.id === this.id);
    }
    get choosing() {
        return this.#choice;
    }
    finishRound() {
        this.#choice = false;
        this.#arrival = null;
        this.panel.hidden = true;
        this.note.hidden = true;
    }
    get fighting() {
        return this.#active && !this.#choice && this.self?.place === 'field';
    }
    say(message) {
        this.note.textContent = message;
        this.note.hidden = false;
        this.#hintMs = 3000;
    }
    handle(event) {
        const { type, id } = event;
        if (type === 'world-offer') {
            // The opponent's next windup has its own live hint; a global village note
            // on top of that telegraph can hide the attack name on a phone.
            if (this.self?.place === 'castle' || this.self?.place === 'shadow') {
                return;
            }
            const { boss, shadow } = POWERS[event.item];
            this.say(`헌납 완료 · 마왕 ${boss} · 분신 ${shadow}`);
            return;
        }
        if (type === 'world-unlock') {
            this.say(
                event.option === 'shortcut'
                    ? '중앙 봉인이 풀렸습니다 · 숲과 폐허 사이 통로 개방'
                    : '폐허 북동쪽에 보물이 나타났습니다',
            );
            return;
        }
        if (type === 'world-treasure') {
            this.say(id === this.id ? '보물 획득 · 공격력 +' + event.bonus + '%' : '다른 용사가 보물을 가져갔습니다');
            return;
        }
        if (id !== this.id) {
            return;
        }
        if (type === 'world-busy') {
            this.say('다른 용사가 도전 중입니다. 자리가 나면 움직였다 다시 멈추세요.');
        }
        if (type === 'world-enter') {
            this.#arrival = 'hunt';
        }
        if (type === 'world-return') {
            this.#arrival = 'village';
            this.game.modes.village.returnRegion = event.region;
        }
        if (type === 'world-fall' && event.source === 'field') {
            this.game.records.addGrave({ cause: '사냥터에서 전사', timeMs: event.timeMs, bossHealth: 100 });
            this.#choice = true;
            this.game.controls.leaveBattle();
        }
        if (!this.#active) {
            return;
        }
        if (type === 'hunt-pickup') {
            this.say(materials[event.item] + ' 획득');
        }
        if (sounds[type]) {
            this.game.sound.handle({ ...event, type: sounds[type] });
        }
        this.scene.handle(event);
    }
    sync(dt, mode) {
        this.#hintMs -= dt * 1000;
        if (this.#hintMs <= 0) {
            this.note.hidden = true;
        }
        if (this.#arrival && this.self?.place === (this.#arrival === 'hunt' ? 'field' : 'village')) {
            const where = this.#arrival;
            this.#arrival = null;
            this.#choice = false;
            this.panel.hidden = true;
            this.game.go(where);
        }
        if (mode === 'village' && this.self?.pending && this.self.place === 'village') {
            this.#choice = true;
        }
        if (this.#choice && this.self?.pending) {
            const { shortcut, treasure } = this.world.open;
            const key = String(shortcut) + treasure;
            if (this.panel.hidden || this.panel.dataset.key !== key) {
                this.panel.dataset.key = key;
                this.panel.innerHTML =
                    '<section><small>용사의 유산</small><h2>다음 용사에게 남길 것</h2><p>모은 재료와 제작 장비, 강화 단계를 잃었습니다. 선택한 길이나 보물은 모두에게 열립니다.</p></section>';
                const add = (choice, label) => {
                    const button = document.createElement('button');
                    button.textContent = label;
                    button.onclick = () => this.game.submit({ type: 'world', intent: 'choose', option: choice });
                    this.panel.firstChild.append(button);
                };
                if (!shortcut) {
                    add('shortcut', '중앙 지름길 열기');
                }
                if (!treasure) {
                    add('treasure', '폐허에 보물 열기');
                }
                if (shortcut && treasure) {
                    this.panel.querySelector('p').textContent =
                        '모든 봉인이 풀렸습니다. 새 용사로 같은 판을 이어갑니다.';
                    add('shortcut', '새 용사로 돌아가기');
                }
                this.panel.hidden = false;
            }
        } else if (!this.self?.pending && !this.#arrival && mode === 'village') {
            this.#choice = false;
            this.panel.hidden = true;
        }
    }
    enter() {
        this.#active = true;
        this.scene.enter(this.world, this.id);
        this.ui.enter();
        this.game.controls.enterBattle();
        this.#region = this.self.region;
        this.say('금색 문 앞에서 잠시 멈추면 마을로 돌아갑니다');
    }
    exit() {
        this.#active = false;
        this.#hintMs = 0;
        this.note.hidden = true;
        this.ui.exit();
        this.scene.exit();
        this.game.controls.leaveBattle();
        this.game.battle.hud.arsenal.current = -1;
    }
    command(action) {
        if (!this.fighting) {
            return;
        }
        if (action === 'interact') {
            this.game.submit({ type: 'world', intent: 'interact' });
        }
        if (action === 'replay') {
            this.scene.faceTarget();
        }
        if (action.startsWith('weapon')) {
            const weapon = Number(action.at(-1)) - 1;
            const notice = weaponNotice(this.self, weapon);
            if (notice) {
                this.say(notice);
            } else if (!canEquip(this.self.battle.hero)) {
                this.say('동작이 끝나면 다시 교체하세요');
            } else {
                this.game.submit({ type: 'weapon', weapon });
            }
        }
        if (action.startsWith('air')) {
            this.game.submit({ type: 'variant', n: Number(action.at(-1)) });
        }
        if (action === 'pause' || action === 'cancel') {
            this.game.controls.leaveBattle();
        }
    }
    frame(dt) {
        if (!this.fighting) {
            return;
        }
        const p = this.self;
        if (p.region !== this.#region) {
            this.#region = p.region;
            this.say(REGIONS.find((r) => r.id === p.region).name + ' 진입');
        }
        this.scene.update(this.world, this.id, dt);
        this.ui.update(this.world, this.id, this.scene.project);
        this.game.controls.update();
    }
}
