import { deterministicMath as M } from '../vendor/gamekit/deterministic.js';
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
    KeyG: 'shadow',
    Space: 'jump',
    KeyC: 'sensitivity',
    Digit6: 'air1',
    Digit7: 'air2',
    Digit8: 'air3',
    Enter: 'confirm',
    NumpadEnter: 'confirm',
    KeyP: 'pause',
    Escape: 'cancel',
    KeyM: 'mute',
    KeyK: 'clear',
    KeyE: 'interact',
    KeyN: 'name',
    KeyV: 'replay',
    KeyR: 'newRound',
};
/** 조이스틱 중심에서 이 비율 안쪽은 멈춤으로 봅니다. */
const DEAD_ZONE = 0.18;
/** 전투 중에도 장면이 받는 명령입니다. 나머지는 전투 입력이 됩니다. */
const COMMANDS = new Set([
    'shadow',
    'interact',
    'confirm',
    'cancel',
    'pause',
    'mute',
    'clear',
    'replay',
    'sensitivity',
    'air1',
    'air2',
    'air3',
]);
const PRESS_FIELDS = {
    attack: 'attackPressed',
    heavy: 'heavyPressed',
    parry: 'parryPressed',
    dodge: 'dodge',
    shift: 'dodge',
    jump: 'jump',
};

/** 화면 왼쪽을 끌면 이동하는 가상 조이스틱입니다. */
function createStick(zone, base, knob, latency) {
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
        const LENGTH = M.hypot(x, y);
        if (LENGTH > 1) {
            x /= LENGTH;
            y /= LENGTH;
        }
        knob.style.transform = `translate(${x * REACH * 0.6}px, ${y * REACH * 0.6}px)`;
        const ACTIVE = LENGTH > DEAD_ZONE;
        if (ACTIVE && !VALUE.x && !VALUE.y) {
            latency?.stick(event.timeStamp);
        }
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

function createCameraInput(canvas, scene, isFighting, pause) {
    let active = false;
    canvas.addEventListener('contextmenu', (e) => {
        if (active) {
            e.preventDefault();
        }
    });
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
        if (active && e.pointerType === 'touch') {
            drag = [e.pointerId, e.clientX, e.clientY];
        }
    });
    canvas.addEventListener('pointermove', (e) => {
        if (drag && drag[0] === e.pointerId && isFighting()) {
            scene.rotate((e.clientX - drag[1]) * 2, (e.clientY - drag[2]) * 2);
            drag = [e.pointerId, e.clientX, e.clientY];
        }
    });
    for (const name of ['pointerup', 'pointercancel']) {
        canvas.addEventListener(name, (e) => {
            if (drag?.[0] === e.pointerId) {
                drag = null;
            }
        });
    }

    const lock = () => {
        if (!canvas.requestPointerLock || document.pointerLockElement || matchMedia('(pointer: coarse)').matches) {
            return;
        }
        canvas.requestPointerLock()?.catch(() => {
            prev = null;
        });
    };

    canvas.addEventListener(
        'pointerdown',
        (e) => {
            if (active && isFighting() && e.pointerType === 'mouse') {
                lock();
            }
        },
        true,
    );
    let blockedUntil = 0,
        prev = null;
    const clearMotion = () => {
        scene.stopTurn();
        drag = null;
        prev = null;
        blockedUntil = performance.now() + 90;
    };
    addEventListener('blur', clearMotion);
    addEventListener('focus', clearMotion);
    addEventListener('resize', clearMotion);
    document.addEventListener('visibilitychange', clearMotion);
    canvas.addEventListener('mouseleave', () => {
        prev = null;
    });
    document.addEventListener('mousemove', (e) => {
        if (
            !isFighting() ||
            document.hidden ||
            performance.now() < blockedUntil ||
            e.sourceCapabilities?.firesTouchEvents
        ) {
            prev = null;
            return;
        }
        if (document.pointerLockElement === canvas) {
            scene.rotate(e.movementX, e.movementY);
        } else if (!document.pointerLockElement && e.target === canvas) {
            if (prev) {
                scene.rotate(e.clientX - prev.x, e.clientY - prev.y);
            }
            prev = { x: e.clientX, y: e.clientY };
        } else {
            prev = null;
        }
    });
    document.addEventListener('pointerlockchange', () => {
        clearMotion();
        if (document.pointerLockElement === canvas && !active) {
            release();
        } else if (active && !document.pointerLockElement && isFighting()) {
            pause();
        }
    });
    canvas.addEventListener(
        'wheel',
        (e) => {
            if (!isFighting()) {
                return;
            }
            e.preventDefault();
            scene.zoom = Math.max(
                7.4,
                Math.min(13, scene.zoom + Math.max(-0.65, Math.min(0.65, e.deltaY * (e.deltaMode ? 0.13 : 0.006)))),
            );
        },
        { passive: false },
    );

    function activate(touch) {
        active = true;
        clearMotion();
        if (!touch) {
            lock();
        }
    }
    function release() {
        active = false;
        clearMotion();
        if (document.pointerLockElement === canvas) {
            document.exitPointerLock();
        }
    }
    return { activate, release };
}
/**
 * @param {object} options
 * @param {HTMLCanvasElement} options.canvas
 * @param {HTMLElement} options.touchLayer 터치 조작 버튼이 있는 요소
 * @param {() => boolean} options.isFighting
 * @param {() => boolean} options.isField
 * @param {import('./scenes/battle.js').BattleScene} options.scene
 * @param {(input: object) => void} options.send 전투 입력 보내기
 * @param {(action: string) => void} options.onCommand 확인, 취소, 말 걸기 같은 명령. 화면을 누르면 'tap'입니다.
 * @param {() => void} options.onGesture 소리를 켤 수 있는 실제 입력
 */
export function createControls({
    canvas,
    touchLayer,
    isFighting,
    isField,
    scene,
    send,
    onCommand,
    onGesture,
    latency,
}) {
    const STATE = new ActionState();
    const HELD = {};
    const CAMERA = createCameraInput(canvas, scene, isFighting, () => onCommand('cancel'));
    const STICK = createStick(
        touchLayer.querySelector('.stick-zone'),
        touchLayer.querySelector('.stick'),
        touchLayer.querySelector('.knob'),
        latency,
    );
    let touch = false;
    function setTouch(value) {
        if (touch !== value) {
            touch = value;
            document.body.classList.toggle('touch', value);
        }
    }
    setTouch(matchMedia('(pointer: coarse)').matches);

    const isHeld = (action) => STATE.sampleInto(action, HELD).held;
    // GameKit releases held keys on focus loss. Mark that release before its DOM handlers run.
    let jumpCancelled = false;
    function cancelJump() {
        jumpCancelled = isHeld('jump');
    }
    addEventListener('blur', cancelJump);
    addEventListener('pagehide', cancelJump);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            cancelJump();
        }
    });
    createDOMInput({
        target: canvas,
        state: STATE,
        keys: KEYS,
        pointerButtons: { 0: 'primary', 2: 'heavy' },
        touchAction: 'none',
        onPointer: ({ pointerType }) => setTouch(pointerType === 'touch'),
        onRelease: releaseTouch,
    });

    const move = () => ({
        x: Number(isHeld('right')) - Number(isHeld('left')) || STICK.value.x,
        y: Number(isHeld('down')) - Number(isHeld('up')) || STICK.value.y,
        fast: isHeld('shift'),
    });

    function sample() {
        const { x: moveX, y: moveY } = move();
        const value = { moveX, moveY, aimBoss: touch, heavyHeld: isHeld('heavy') };
        if (isField()) {
            value.jumpHeld = isHeld('jump');
        }
        return value;
    }
    function press(action) {
        if (Object.hasOwn(PRESS_FIELDS, action)) {
            send({ ...sample(), [PRESS_FIELDS[action]]: true });
        }
    }

    STATE.subscribe(({ action, kind }) => {
        if (kind === 'released') {
            if (isFighting()) {
                const value = sample();
                if (action === 'jump' && jumpCancelled && isField()) {
                    value.jumpCancel = true;
                }
                send(value);
            }
            if (action === 'jump') {
                jumpCancelled = false;
            }
            return;
        }
        onGesture();
        if (!isFighting() || COMMANDS.has(action)) {
            onCommand(action === 'primary' ? 'tap' : action);
        } else if (action === 'primary') {
            if (!touch) {
                press('attack');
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
            BUTTON.addEventListener(TYPE, () => {
                if (TYPE !== 'pointerup' && BUTTON.dataset.action === 'jump' && BUTTON.classList.contains('down')) {
                    cancelJump();
                }
                hold(false);
            });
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
            if (isFighting()) {
                send(sample());
            }
        },
        /** 걷기 입력. x는 오른쪽, y는 아래, fast는 달리기입니다. */
        move,
        enterBattle: () => CAMERA.activate(touch),
        leaveBattle: CAMERA.release,
        reset() {
            CAMERA.release();
            releaseTouch();
            STATE.releaseAll();
        },
        isTouch: () => touch,
    };
}
