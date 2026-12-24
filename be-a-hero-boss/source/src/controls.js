// 키보드·마우스·터치를 하나의 전투 입력으로 모읍니다. 장치 이벤트 정리는 게임킷 input이 맡습니다.
import { ActionState, createDOMInput } from '../vendor/gamekit/input.js';

const KEYS = {
    KeyW: 'up',
    ArrowUp: 'up',
    KeyS: 'down',
    ArrowDown: 'down',
    KeyA: 'left',
    ArrowLeft: 'left',
    KeyD: 'right',
    ArrowRight: 'right',
    ShiftLeft: 'shift',
    ShiftRight: 'shift',
    KeyF: 'parry',
    Space: 'dodge',
    Enter: 'confirm',
    KeyP: 'pause',
    Escape: 'pause',
    KeyM: 'mute',
    KeyK: 'clear',
};
/** 조이스틱 중심에서 이 비율 안쪽은 멈춤으로 봅니다. */
const DEAD_ZONE = 0.18;
const PRESS_FIELDS = { attack: 'attackPressed', heavy: 'heavyPressed', parry: 'parryPressed', dodge: 'dodge' };

/** 화면 왼쪽을 끌면 이동하는 가상 조이스틱입니다. */
function createStick(zone, base, knob) {
    const VALUE = { x: 0, y: 0 };
    let pointerId = null;
    let center = null;

    function release() {
        pointerId = null;
        VALUE.x = VALUE.y = 0;
        knob.style.transform = '';
        base.classList.remove('active');
        base.style.removeProperty('left');
        base.style.removeProperty('top');
    }

    function move(event) {
        const REACH = base.offsetWidth / 2;
        let [x, y] = [(event.clientX - center.x) / REACH, (event.clientY - center.y) / REACH];
        const LENGTH = Math.hypot(x, y);
        if (LENGTH > 1) {
            x /= LENGTH;
            y /= LENGTH;
        }
        knob.style.transform = `translate(${x * REACH * 0.6}px, ${y * REACH * 0.6}px)`;
        const ACTIVE = LENGTH > DEAD_ZONE;
        VALUE.x = ACTIVE ? x : 0;
        VALUE.y = ACTIVE ? y : 0;
    }

    zone.addEventListener('pointerdown', (event) => {
        if (pointerId !== null) {
            return;
        }
        event.preventDefault();
        pointerId = event.pointerId;
        zone.setPointerCapture(pointerId);
        // 손가락이 닿은 자리가 중심이 됩니다.
        const RECT = zone.getBoundingClientRect();
        base.style.left = `${event.clientX - RECT.left}px`;
        base.style.top = `${event.clientY - RECT.top}px`;
        base.classList.add('active');
        center = { x: event.clientX, y: event.clientY };
        move(event);
    });
    zone.addEventListener('pointermove', (event) => {
        if (event.pointerId === pointerId) {
            move(event);
        }
    });
    for (const TYPE of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        zone.addEventListener(TYPE, (event) => {
            if (event.pointerId === pointerId) {
                release();
            }
        });
    }
    return { value: VALUE, release };
}

/**
 * @param {object} options
 * @param {HTMLCanvasElement} options.canvas
 * @param {HTMLElement} options.touchLayer 터치 조작 버튼이 있는 요소
 * @param {() => boolean} options.isPlaying
 * @param {(pointer: { u: number, v: number }) => { x: number, y: number } | null} options.aimAt
 * @param {(input: object) => void} options.send 전투 입력 보내기
 * @param {Record<'confirm'|'pause'|'mute'|'clear'|'gesture', () => void>} options.on
 */
export function createControls({ canvas, touchLayer, isPlaying, aimAt, send, on }) {
    const STATE = new ActionState();
    const HELD = {};
    const POINTER = {};
    const STICK = createStick(
        touchLayer.querySelector('.stick-zone'),
        touchLayer.querySelector('.stick'),
        touchLayer.querySelector('.knob'),
    );
    let touch = false;
    // 화면을 넘기려고 누른 클릭이 곧바로 공격이 되지 않게, 한 번 뗀 뒤부터 공격으로 씁니다.
    let armed = false;

    function setTouch(value) {
        if (touch !== value) {
            touch = value;
            document.body.classList.toggle('touch', value);
        }
    }
    setTouch(matchMedia('(pointer: coarse)').matches);

    const DEVICE = createDOMInput({
        target: canvas,
        state: STATE,
        keys: KEYS,
        pointerButtons: { 0: 'primary', 2: 'parry' },
        touchAction: 'none',
        onPointer: ({ pointerType }) => setTouch(pointerType === 'touch'),
        onRelease: releaseTouch,
    });

    const isHeld = (action) => STATE.sampleInto(action, HELD).held;

    function sample() {
        const PRIMARY = armed && !touch && isHeld('primary');
        const SHIFT = isHeld('shift');
        const VALUE = {
            moveX: Number(isHeld('right')) - Number(isHeld('left')) || STICK.value.x,
            moveY: Number(isHeld('down')) - Number(isHeld('up')) || STICK.value.y,
            attack: (PRIMARY && !SHIFT) || isHeld('attack'),
            heavy: (PRIMARY && SHIFT) || isHeld('heavy'),
            aimBoss: touch,
        };
        const AIM = !touch && DEVICE.sampleLatestPointerInto(POINTER) ? aimAt(POINTER) : null;
        return AIM ? { ...VALUE, aimX: AIM.x, aimY: AIM.y } : VALUE;
    }

    function press(action) {
        if (Object.hasOwn(PRESS_FIELDS, action)) {
            send({ ...sample(), [PRESS_FIELDS[action]]: true });
        }
    }

    const COMMANDS = {
        confirm: on.confirm,
        pause: on.pause,
        mute: on.mute,
        clear: on.clear,
    };

    STATE.subscribe(({ action, kind }) => {
        if (kind === 'released') {
            armed ||= action === 'primary';
            if (isPlaying()) {
                send(sample());
            }
            return;
        }
        on.gesture();
        if (Object.hasOwn(COMMANDS, action)) {
            COMMANDS[action]();
        } else if (!isPlaying()) {
            if (action === 'primary') {
                armed = false;
                on.confirm();
            }
        } else if (action === 'primary') {
            if (DEVICE.sampleLatestPointerInto(POINTER) && POINTER.pointerType !== 'touch') {
                armed = true;
                press(isHeld('shift') ? 'heavy' : 'attack');
            }
        } else {
            press(action);
            if (!Object.hasOwn(PRESS_FIELDS, action)) {
                send(sample());
            }
        }
    });

    const BUTTONS = [...touchLayer.querySelectorAll('[data-action]')];
    const sourceOf = (button) => `touch:${button.dataset.action}`;
    for (const BUTTON of BUTTONS) {
        const hold = (down) => {
            BUTTON.classList.toggle('down', down);
            STATE.set(BUTTON.dataset.action, sourceOf(BUTTON), down);
        };
        BUTTON.addEventListener('pointerdown', (event) => {
            event.preventDefault();
            BUTTON.setPointerCapture(event.pointerId);
            hold(true);
        });
        for (const TYPE of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            BUTTON.addEventListener(TYPE, () => hold(false));
        }
    }

    function releaseTouch() {
        STICK.release();
        for (const BUTTON of BUTTONS) {
            BUTTON.classList.remove('down');
            STATE.releaseSource(sourceOf(BUTTON));
        }
    }

    return {
        /** 매 화면마다 이동과 조준을 새로 보냅니다. */
        update() {
            if (isPlaying()) {
                send(sample());
            }
        },
        /** 마우스가 가리키는 화면 위치. 터치이거나 아직 움직이지 않았으면 null입니다. */
        pointer: () => (!touch && DEVICE.sampleLatestPointerInto(POINTER) ? POINTER : null),
        isTouch: () => touch,
    };
}
