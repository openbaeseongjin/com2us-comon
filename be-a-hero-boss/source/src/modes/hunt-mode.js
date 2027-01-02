import { HuntScene } from '../scenes/hunt.js';
import { HuntUI } from '../ui/hunt-ui.js';

import { POWERS } from '../sim/offerings.js';
import { MATERIALS } from '../sim/gear.js';
import { SCALE } from '../sim/world-map.js';

const sounds = {
    'hunt-hit': 'hit',
    'hunt-hurt': 'hurt',
    'hunt-parry': 'parrySuccess',
    'hunt-guard': 'parrySuccess',
    leap: 'leap',
    leapLand: 'leapLand',
};
export class HuntMode {
    walking = false;
    #arrival = null;
    #active = false;
    #hintMs = 0;
    constructor(game) {
        this.game = game;
        this.ui = new HuntUI((a) => this.command(a));
        this.scene = new HuntScene(game.stage, game.battle.scene);
        this.note = document.createElement('div');
        this.note.id = 'field-note';
        this.note.hidden = true;
        document.body.append(this.note);
        game.contentEvents.addEventListener('confirmed', ({ detail }) => this.handle(detail));
        game.stage.signal.addEventListener('abort', () => game.sound.flight(null), { once: true });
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
    finishRound() {
        this.#arrival = null;
        this.note.hidden = true;
        this.#hintMs = 0;
    }
    get fighting() {
        return this.#active && this.self?.place === 'field';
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
            this.game.modes.village.returnAt = event.at;
        }
        if (type === 'world-fall' && event.source === 'field') {
            this.game.records.addGrave({ cause: '사냥터에서 전사', timeMs: event.timeMs, bossHealth: 100 });
        }
        if (!this.#active) {
            return;
        }
        if (type === 'hunt-pickup') {
            this.say(MATERIALS[event.item].name + ' 획득');
        }
        if (sounds[type]) {
            this.game.sound.handle({ ...event, type: sounds[type] });
        }
        this.scene.handle(event);
    }
    sync(dt) {
        if (
            this.#active &&
            this.self?.place === 'castle' &&
            this.game.battle.match?.challenge?.playerId === this.id &&
            !this.game.online
        ) {
            this.game.go('battle');
            return;
        }
        this.#hintMs -= dt * 1000;
        this.note.hidden = this.#hintMs <= 0 || ['castle', 'shadow'].includes(this.self?.place);
        if (this.#arrival && this.self?.place === (this.#arrival === 'hunt' ? 'field' : 'village')) {
            const where = this.#arrival;
            this.#arrival = null;
            const died = where === 'village' && !this.game.modes.village.returnRegion;
            this.game.go(where);
            if (died) {
                this.say('사냥터에서 쓰러졌습니다. 마을에서 맨손으로 다시 시작합니다.');
            }
        }
    }
    enter() {
        this.#active = true;
        this.scene.enter(this.world, this.id, !!this.game.online);
        this.ui.enter();
        this.game.controls.enterBattle();
    }
    exit() {
        this.#active = false;
        this.game.sound.flight(null);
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
        if (action === 'replay') {
            this.scene.faceTarget();
        }
        if (action.startsWith('air')) {
            this.game.submit({ type: 'variant', n: Number(action.at(-1)) });
        }
        if (action === 'pause' || action === 'cancel') {
            this.game.controls.freePointer();
        }
    }
    frame(dt) {
        const hero = this.fighting && this.self.battle?.hero;
        this.game.sound.flight(hero?.leapPower ? Math.hypot(hero.vx / SCALE, hero.vy / SCALE, hero.vz) : null);
        if (!this.fighting) {
            return;
        }
        this.scene.update(this.world, this.id, dt, this.game.battle.match.players);
        this.ui.update(this.world, this.id, this.scene.project, this.scene.cameraRig.yaw);
        this.game.controls.update();
    }
}
