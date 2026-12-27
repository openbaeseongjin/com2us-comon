// 오프닝과 엔딩의 글자입니다. 위아래 검은 띠, 자막, 제목, 무덤의 이름을 그립니다.
import { ease } from '../view/space.js';
import { Parts, toScreen } from './parts.js';

const BAR = 104;
const NAME_HEIGHT = 1.3;

export class FilmUi {
    #names = [];
    #listeners = new AbortController();

    /** @param {HTMLElement} root index.html의 #film */
    constructor(root) {
        this.root = root;
        this.parts = new Parts(root);
        this.onSkip = () => {};
        this.onPrompt = () => {};
        const { signal } = this.#listeners;
        this.parts.elements.skip.addEventListener('click', () => this.onSkip(), { signal });
        this.parts.elements.prompt.addEventListener('click', () => this.onPrompt(), { signal });
    }

    dispose() {
        this.#listeners.abort();
        this.shown = false;
        this.parts.elements.names.replaceChildren();
        this.#names.length = 0;
    }

    set shown(value) {
        this.root.hidden = !value;
    }

    /** @param {'opening' | 'hero'} kind 제목 화면의 모양 */
    reset(kind) {
        this.parts.elements.card.dataset.kind = kind;
        this.bars(1);
        this.black(1);
        this.caption(null, 0);
        this.card(null);
        this.banner(null, 0);
        this.prompt(null);
        this.skip(null);
        this.help(null);
        this.names([]);
        this.parts.elements.caption.classList.remove('high');
    }

    /** @param {number} amount 0이면 검은 띠가 모두 열립니다. */
    bars(amount) {
        this.parts.set('barTop', 'height', `calc(${(BAR * amount).toFixed(1)} * var(--u))`);
        this.parts.set('barBottom', 'height', `calc(${(BAR * amount).toFixed(1)} * var(--u))`);
    }

    black(alpha) {
        this.parts.fade('black', alpha);
    }

    caption(text, alpha) {
        this.parts.fade('caption', text ? alpha : 0);
        if (text) {
            this.parts.set('caption', 'text', text);
        }
    }

    skip(text) {
        this.parts.set('skip', 'hidden', !text);
        if (text) {
            this.parts.set('skip', 'text', text);
        }
    }

    prompt(text) {
        this.parts.set('prompt', 'hidden', !text);
        if (text) {
            this.parts.set('prompt', 'text', text);
        }
    }

    help(text) {
        this.parts.set('help', 'hidden', !text);
        if (text) {
            this.parts.set('help', 'text', text);
        }
    }

    /** 왕좌에 앉은 영웅의 이름 */
    banner(name, alpha) {
        this.parts.fade('banner', name ? alpha : 0);
        if (name) {
            this.parts.set('bannerName', 'text', name);
        }
    }

    /** @param {{ title: string, below: string, above?: string, action?: string, first: number, second: number } | null} card */
    card(card) {
        this.parts.set('card', 'hidden', !card);
        if (!card) {
            return;
        }
        for (const NAME of ['above', 'title', 'below', 'action']) {
            this.parts.set(NAME, 'text', card[NAME] ?? '');
        }
        for (const NAME of ['title', 'action']) {
            this.parts.set(NAME, 'opacity', card.first.toFixed(3));
        }
        this.parts.set('line', 'transform', `scaleX(${card.first.toFixed(3)})`);
        for (const NAME of ['above', 'below']) {
            this.parts.set(NAME, 'opacity', card.second.toFixed(3));
        }
    }

    /** 지금까지 쓰러진 도전의 이름. 가장 최근 것이 왕좌에 가깝습니다. */
    names(graves, stones = [], camera = null) {
        while (this.#names.length < graves.length) {
            const EL = document.createElement('p');
            EL.append(document.createElement('strong'), document.createElement('span'));
            this.parts.elements.names.append(EL);
            this.#names.push(EL);
        }
        this.#names.forEach((el, i) => {
            const GRAVE = graves[i];
            const STONE = stones[i];
            const VISIBLE = GRAVE && STONE.alpha > 0.02;
            const POINT = VISIBLE && STONE.position.clone();
            const AT = POINT && toScreen(POINT.setY(POINT.y + NAME_HEIGHT), camera);
            el.hidden = !AT;
            if (!AT) {
                return;
            }
            const [TITLE, CAUSE] = el.children;
            if (TITLE.textContent !== `† ${GRAVE.name}`) {
                TITLE.textContent = `† ${GRAVE.name}`;
            }
            if (CAUSE.textContent !== GRAVE.cause) {
                CAUSE.textContent = GRAVE.cause;
            }
            el.style.opacity = STONE.alpha.toFixed(2);
            el.style.transform = `translate(${AT.x.toFixed(1)}px, ${AT.y.toFixed(1)}px) translate(-50%, -62%)`;
        });
    }

    /** 장면 사이의 부드러운 어둠과 자막을 한 번에 맞춥니다. */
    playShot({ local, left, caption, cut, sharp }) {
        const IN = 1 - ease(local / (sharp ? 0.08 : 0.45));
        const OUT = cut ? 0 : 1 - ease(left / 0.4);
        this.black(Math.max(IN, OUT));
        this.caption(caption, ease((local - 0.35) / 0.6) * ease((left - 0.1) / 0.5));
    }
}
