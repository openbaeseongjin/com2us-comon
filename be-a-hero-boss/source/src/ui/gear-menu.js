import { GearPanel } from './gear-panel.js';

export class GearMenu {
    active = false;
    constructor(game) {
        this.game = game;
        this.panel = new GearPanel({
            submit: (action) => game.submit(action),
            close: () => this.close(),
        });
        this.button = document.createElement('button');
        this.button.type = 'button';
        this.button.id = 'open-gear';
        this.button.className = 'tool';
        this.button.hidden = true;
        this.button.innerHTML = '<span>I · </span>장비';
        this.button.onclick = () => this.open(false);
        document.body.append(this.button);
        addEventListener(
            'keydown',
            (event) => {
                if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) {
                    return;
                }
                if (this.active && event.target instanceof HTMLInputElement) {
                    event.stopPropagation();
                } else if (event.code === 'KeyI' && (this.active || this.available)) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    if (!event.repeat) {
                        if (this.active) {
                            this.close();
                        } else {
                            this.open(false);
                        }
                    }
                } else if (this.active) {
                    // Keep native dialog navigation, without sending combat commands underneath.
                    event.stopPropagation();
                }
            },
            true,
        );
    }
    get available() {
        const {
            current,
            modes: { village, hunt },
        } = this.game;
        const p = hunt.self;
        return (
            p &&
            ((current === village && village.walking && p.place === 'village') || (current === hunt && hunt.fighting))
        );
    }
    open(forge) {
        if (this.active || !this.available) {
            return;
        }
        const { modes, controls, walk } = this.game;
        this.active = true;
        this.forge = forge;
        walk.stop();
        if (modes.hunt.fighting) {
            controls.leaveBattle();
            this.game.submit({ type: 'input', value: { blockTravel: true, jumpCancel: true } });
        }
        this.panel.open(modes.hunt.self, forge);
    }
    close(resume = true) {
        if (!this.active) {
            return;
        }
        this.active = false;
        this.panel.hide();
        if (resume && this.game.modes.hunt.fighting) {
            this.game.submit({ type: 'input', value: {} });
            this.game.controls.enterBattle();
        }
    }
    update() {
        const { hunt, village } = this.game.modes;
        this.button.hidden = this.active || !this.available;
        if (!this.active) {
            return;
        }
        const p = hunt.self;
        if (!p || !['field', 'village'].includes(p.place) || (this.forge && village.scene.nearby?.id !== 'smith')) {
            this.close(false);
            return;
        }
        this.panel.update(p);
    }
}
