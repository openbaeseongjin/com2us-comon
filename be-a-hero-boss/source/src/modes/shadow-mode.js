import { shadowBlock } from '../sim/shadows.js';
import { standings } from '../sim/shadow-loot.js';

// A new camera on the ongoing fight. Never start, pause or leave the challenger's session.
export class ShadowMode {
    walking = false;
    constructor(game) {
        this.game = game;
        this.scene = game.battle.scene;
    }
    // Use the same eligibility check for the live view, G and a click.
    get joinReason() {
        const { current, modes, battle, altar, gear } = this.game;
        const world = battle.match?.world;
        if (!world) {
            return '경기 준비 중';
        }
        const blocked = shadowBlock(world, modes.hunt.self);
        if (blocked) {
            return blocked;
        }
        if (current === modes.hunt && current.fighting) {
            return '';
        }
        if (current === modes.village) {
            if (altar.hold || altar.pending) {
                return '헌납 중';
            }
            if (modes.village.ui.busy) {
                return '마을 창을 닫아 주세요';
            }
            if (current.walking || gear.active || altar.active) {
                return '';
            }
        }
        return '화면 전환 중';
    }
    toggle() {
        const { current, battle, online, latency } = this.game;
        const m = battle.match;
        if (!m?.challenge || m.winner || online?.finished || latency || m.localId === m.challenge.playerId) {
            return;
        }
        const leaving = current === this;
        if (!leaving && this.joinReason) {
            return;
        }
        this.game.submit({ type: 'shadow', intent: leaving ? 'leave' : 'join', challengeId: m.challenge.id });
    }
    sync() {
        const { current, battle, modes, online } = this.game;
        const m = battle.match,
            p = modes.hunt.self;
        if (!m || !p || m.winner || online?.finished) {
            return;
        }
        if (p.place === 'shadow' && m.arena?.shadows.some((s) => s.id === m.localId)) {
            if (current !== this) {
                this.origin = current === modes.village ? current.status() : null;
                this.game.go('shadow');
            }
        } else if (current === this) {
            modes.village.returnAt = this.origin;
            this.game.go(p.place === 'field' ? 'hunt' : 'village');
            const result = p.shadowResult;
            if (result) {
                const reason = { dead: '분신 소멸', timeout: '활동 종료', stopped: '도전자 사망', leave: '용사 복귀' };
                const pending =
                    m.arena &&
                    m.challenge?.id === p.lastShadowId &&
                    standings(m.arena).find((entry) => entry.id === p.id);
                modes.hunt.say(
                    pending
                        ? `${reason[result.reason]} · 누적 피해 ${pending.damage} · 정산 대기`
                        : `${reason[result.reason]} · ${result.hits}회 적중 · 피해 ${result.damage}`,
                );
            }
        }
    }
    get view() {
        const m = this.game.battle.match;
        if (!m?.arena) {
            return null;
        }
        return {
            ...m.arena,
            state: 'playing',
            tick: m.tick,
            shadowId: m.localId,
            challengerSeat: m.world.players.findIndex((p) => p.id === m.challenge.playerId),
        };
    }
    enter() {
        this.scene.enter();
        const view = this.view;
        this.lastEvent = view.nextEvent - 1;
        this.scene.reset(view);
        this.game.controls.enterBattle();
    }
    exit() {
        this.game.controls.leaveBattle();
        this.scene.exit();
    }
    command(action) {
        if (action === 'replay' && this.view) {
            this.scene.faceBoss(this.view);
        }
        if (action === 'pause' || action === 'cancel') {
            this.game.controls.freePointer();
        }
    }
    send(input) {
        const m = this.game.battle.match;
        if (m?.challenge && !m.winner && !this.game.online?.finished) {
            const { moveX, moveY, attackPressed, heavyPressed, dodge } = this.scene.relative(input);
            this.game.submit({
                type: 'shadow',
                intent: 'control',
                challengeId: m.challenge.id,
                // Walk relative to the camera. Only a new strike locks onto
                // the challenger; its warning cannot follow a later dodge.
                value: {
                    moveX,
                    moveY,
                    aimBoss: true,
                    ...(attackPressed && { attackPressed }),
                    ...(heavyPressed && { heavyPressed }),
                    ...(dodge && { dodge }),
                },
            });
        }
    }
    frame(dt) {
        const view = this.view;
        if (!view || this.game.online?.finished) {
            return;
        }
        for (const event of view.events) {
            if (event.id <= this.lastEvent) {
                continue;
            }
            this.lastEvent = event.id;
            this.scene.handle(event, view, view);
            this.game.sound.handle(event);
        }
        this.scene.update(view, dt, dt, null);
        this.game.controls.update();
    }
}
