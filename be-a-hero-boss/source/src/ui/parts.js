// 화면 요소를 이름으로 찾아, 값이 바뀐 것만 고칩니다.

export class Parts {
    #values = new Map();

    /** @param {HTMLElement} root 안쪽의 data-part 요소를 모두 씁니다. */
    constructor(root) {
        this.elements = Object.fromEntries(
            [...root.querySelectorAll('[data-part]')].map((element) => [element.dataset.part, element]),
        );
    }

    /** @param {string} property 'text', 'hidden' 또는 CSS 속성 이름 */
    set(name, property, value) {
        const KEY = `${name}.${property}`;
        if (this.#values.get(KEY) === value) {
            return;
        }
        this.#values.set(KEY, value);
        const PART = this.elements[name];
        if (property === 'text') {
            PART.textContent = value;
        } else if (property === 'hidden') {
            PART.hidden = value;
        } else {
            PART.style.setProperty(property, value);
        }
    }

    /** 진하기를 바꿉니다. 거의 보이지 않으면 아예 뺍니다. */
    fade(name, alpha) {
        const SHOWN = alpha > 0.01;
        this.set(name, 'hidden', !SHOWN);
        if (SHOWN) {
            this.set(name, 'opacity', alpha.toFixed(3));
        }
    }
}

/** 3D 자리를 화면 좌표(CSS 픽셀)로 옮깁니다. 카메라 뒤면 null입니다. */
export function toScreen(point, camera) {
    const AT = point.clone().project(camera);
    if (AT.z > 1) {
        return null;
    }
    return { x: ((AT.x + 1) / 2) * innerWidth, y: ((1 - AT.y) / 2) * innerHeight };
}
