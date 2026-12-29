// 전투의 유일한 실행부입니다. Worker(기본)와 인라인 폴백이 같은 이 파일을 실행합니다.
// 렌더·DOM·소리는 여기서 부르지 않고, 표본(io.publish)과 이벤트(io.emit)만 내보냅니다.
import { deterministicMath } from '../../vendor/gamekit/deterministic.js';
import { createDeadlineScheduler } from '../../vendor/gamekit/simloop.js';
import { createWalkRuntime } from './navigation.js';
import { InputProbe } from './input-probe.js';
import { createPhysics } from './physics.js';
import { createBattle, stepBattle, equip } from './core.js';
import { STEP_MS, TICK_TIME, TRAIL_SIZE, fillTrail, pushTrail, writeFrame } from './frame.js';

/** 온전한 틱은 시뮬레이션을 멈추고, 남은 시간은 화면에만 반영한다. */
const HIT_STOP_MS = { light: 32, heavy: 65, parry: 100 };
/** 결과 화면이 나오기까지 걸리는 시간. 그 전에는 확인 입력을 받지 않습니다. */
export const RESULT_DELAY_MS = { dead: 1100, won: 2200 };
/** 밀린 시간을 한 번에 따라잡는 한도(100ms). 그보다 길게 멈추면 버립니다. */
const MAX_CATCH_UP_MS = 100;
const PRESSES = ['attackPressed', 'heavyPressed', 'parryPressed', 'jump', 'dodge'];

const epochNow = () => performance.timeOrigin + performance.now();

export function createSimulationRuntime(io, { manual = false, latency = false } = {}) {
    const probe = latency ? new InputProbe() : null;
    const physics = createPhysics();
    const walking = createWalkRuntime(io);
    let battle = createBattle();
    let variant = 1;
    let selection = 0;
    let state = 'title';
    let stateTimeMs = 0;
    let hitStopMs = 0;
    let sequence = 0;
    let remainder = 0;
    let clockMs = epochNow();
    let input = {};
    // 공격 하나만 보관한다. 타격 정지 중에도 유효 시간이 흐른다.
    const bufferMs = 140;
    let nextAttack = null;
    const moving = (value) => Boolean(value.moveX || value.moveY);
    let lastHurt = null;
    const TRAIL = new Float64Array(TRAIL_SIZE);

    function setState(next) {
        probe?.reset();
        nextAttack = null;
        state = next;
        stateTimeMs = 0;
    }

    function publish() {
        io.publish((bytes) => {
            writeFrame(bytes, { sequence, sampleTimeMs: clockMs, state, stateTimeMs, hitStopMs, battle, trail: TRAIL });
            probe?.write(bytes);
        });
    }

    function clearPresses() {
        for (const NAME of PRESSES) {
            input[NAME] = false;
        }
    }

    function start() {
        battle = createBattle();
        equip(battle.hero, selection);
        remainder = 0;
        battle.variant = variant;
        input = {};
        hitStopMs = 0;
        lastHurt = null;
        fillTrail(TRAIL, clockMs, battle);
        setState('playing');
        io.emitFrameBoundary({ type: 'reset' });
        publish();
    }

    function report(events, extra) {
        const { hero: HERO, boss: BOSS } = battle;
        io.emit({
            type: 'battle',
            events,
            hero: { x: HERO.x, y: HERO.y },
            boss: { x: BOSS.x, y: BOSS.y, targetX: BOSS.targetX, targetY: BOSS.targetY },
            ...extra,
        });
    }

    function result(extra) {
        return {
            timeMs: battle.timeMs,
            hitsTaken: battle.hitsTaken,
            parries: battle.parries,
            bossHealth: Math.ceil((battle.boss.hp / battle.boss.maxHp) * 100),
            cause: lastHurt,
            ...extra,
        };
    }

    function step(dtMs) {
        const AIM = input.aimBoss
            ? { aimX: battle.boss.x, aimY: battle.boss.y }
            : !Number.isFinite(input.heading)
              ? null
              : {
                    aimX: battle.hero.x + deterministicMath.sin(input.heading) * 300,
                    aimY: battle.hero.y - deterministicMath.cos(input.heading) * 300,
                };

        const h = battle.hero;
        const queued = h.charging ? null : nextAttack;
        nextAttack = null;
        if (queued) {
            input[queued.key] = true;
        }
        const previous = h.attack;
        const before = probe && { x: h.x, y: h.y, walk: h.walk };
        stepBattle(battle, AIM ? { ...input, ...AIM } : input, dtMs, physics);
        probe?.step(battle, input, before, clockMs);
        if (
            queued &&
            previous &&
            !h.charging &&
            !moving(input) &&
            !h.dodgeMs &&
            !h.parryMs &&
            !h.tiredMs &&
            battle.status === 'fighting' &&
            !battle.events.some((e) => e.type === 'swing' || e.type === 'hurt')
        ) {
            nextAttack = queued;
        }
        clearPresses();
        if (!battle.events.length) {
            return;
        }
        let ended = null;
        for (const EVENT of battle.events) {
            if (EVENT.type === 'impact') {
                hitStopMs = Math.max(hitStopMs, 65);
            } else if (EVENT.type === 'hit') {
                hitStopMs = Math.max(
                    hitStopMs,
                    EVENT.move === 4 ? 112 : EVENT.heavy ? HIT_STOP_MS.heavy : HIT_STOP_MS.light,
                );
            } else if (EVENT.type === 'parrySuccess') {
                hitStopMs = HIT_STOP_MS.parry;
            } else if (EVENT.type === 'hurt') {
                lastHurt = EVENT.source;
                nextAttack = null;
                hitStopMs = Math.max(hitStopMs, HIT_STOP_MS.heavy);
            } else if (EVENT.type === 'death') {
                setState('dead');
                ended = result({ won: false });
            } else if (EVENT.type === 'victory') {
                setState('won');
                ended = result({ won: true });
            }
        }
        report(battle.events, ended ? { result: ended } : null);
    }

    function tick() {
        sequence++;
        // 표본 시각은 보간용이다. 판정은 프레임 지연과 무관한 정수 ms로 진행한다.
        const dtMs = TICK_TIME.fires(remainder, 1);
        remainder = TICK_TIME.every(remainder, 1);
        clockMs += STEP_MS;
        walking.tick(dtMs);
        stateTimeMs += dtMs;
        if (state === 'playing') {
            if (nextAttack) {
                nextAttack.remaining = TICK_TIME.advance(nextAttack.remaining);
                if (TICK_TIME.done(nextAttack.remaining)) {
                    nextAttack = null;
                }
            }
            if (hitStopMs >= dtMs) {
                hitStopMs = Math.max(0, hitStopMs - dtMs);
            } else {
                hitStopMs = 0;
                step(dtMs);
            }
        } else {
            hitStopMs = Math.max(0, hitStopMs - dtMs);
        }
        pushTrail(TRAIL, clockMs, battle);
    }

    const SCHEDULER = createDeadlineScheduler({
        getIntervalMs: () => STEP_MS,
        maxBacklogTicks: TICK_TIME.ceilTicks(MAX_CATCH_UP_MS),
        pulse(_timestampMs, { due }) {
            for (let i = 0; i < due; i++) {
                tick();
            }
            // 타이머가 늦게 와도 표본 시각이 실제 시각에서 벗어나지 않게 맞춥니다.
            const DRIFT = epochNow() - clockMs;
            if (Math.abs(DRIFT) > MAX_CATCH_UP_MS) {
                clockMs += DRIFT;
                fillTrail(TRAIL, clockMs, battle);
            }
            publish();
        },
    });

    /** 시험용 키(K): 보스를 바로 쓰러뜨립니다. 기록에는 instant로 표시합니다. */
    function instantClear() {
        if (state !== 'playing' || battle.status !== 'fighting') {
            return;
        }
        battle.boss.hp = 0;
        battle.status = 'won';
        setState('won');
        report([{ type: 'victory', x: battle.boss.x, y: battle.boss.y }], {
            result: result({ won: true, instant: true }),
        });
    }

    function pause() {
        if (state === 'playing') {
            setState('paused');
        }
    }

    function confirm() {
        if (state === 'title') {
            start();
        } else if (state === 'paused') {
            // 멈추기 전에 예약된 공격·회피·패링이 다시 시작하자마자 나가지 않게 지웁니다.
            if (battle.hero.charging) {
                battle.hero.charging = battle.hero.chargeMs = 0;
            }
            battle.hero.dodgeBufferMs = 0;
            battle.hero.parryBufferMs = 0;
            input = {};
            setState('playing');
        }
    }

    /** 마을이나 엔딩으로 떠납니다. 다음 도전까지 전투는 멈춰 있습니다. */
    function leave() {
        input = {};
        hitStopMs = 0;
        setState('title');
    }

    const COMMANDS = {
        walk: walking.command,
        variant({ n }) {
            if ([1, 2, 3].includes(n)) {
                variant = n;
                battle.variant = n;
            }
        },
        weapon({ weapon }) {
            const h = battle.hero;
            if (!Number.isInteger(weapon) || weapon < 0 || weapon >= 5 || weapon === selection) {
                return;
            }
            if (
                state !== 'playing' ||
                h.attack ||
                h.recoveryMs ||
                h.charging ||
                h.reaction ||
                h.hurtMs ||
                h.air ||
                h.landingMs ||
                h.dodgeMs ||
                h.parryMs ||
                h.parryRecoveryMs ||
                h.shoulderMs ||
                hitStopMs
            ) {
                report([], { weaponBlocked: true });
                return;
            }
            selection = weapon;
            equip(h, selection);
            nextAttack = null;
            clearPresses();
            publish();
        },
        input({ value, trace }) {
            if (state !== 'playing') {
                return;
            }
            if (battle.hero.reaction) {
                nextAttack = null;
                input = { ...value };
                clearPresses();
                return;
            }
            probe?.receive(value, trace);
            const KEPT = Object.fromEntries(PRESSES.map((name) => [name, Boolean(input[name] || value[name])]));
            KEPT.attackPressed = KEPT.heavyPressed = false;
            if (moving(value)) {
                nextAttack = null;
            }
            if (battle.hero.charging || KEPT.jump || KEPT.dodge || KEPT.parryPressed) {
                nextAttack = null;
            } else if (value.attackPressed || value.heavyPressed) {
                const key = value.heavyPressed ? 'heavyPressed' : 'attackPressed';
                if (moving(value)) {
                    if (hitStopMs < TICK_TIME.fires(remainder, 1)) {
                        KEPT[key] = true;
                    }
                } else {
                    nextAttack = { key, remaining: TICK_TIME.start(bufferMs) };
                }
            } else if (moving(value) && moving(input)) {
                for (const key of ['attackPressed', 'heavyPressed']) {
                    KEPT[key] = input[key];
                }
            }
            input = { ...value, ...KEPT };
        },
        start,
        leave,
        confirm,
        pause,
        clear: instantClear,
        // 아래 둘은 고정 장면 확인(manual)에서만 씁니다.
        arrange({ hero, boss, playing }) {
            Object.assign(battle.hero, hero);
            Object.assign(battle.boss, boss);
            setState(playing ? 'playing' : state);
            fillTrail(TRAIL, clockMs, battle);
            publish();
        },
        advance({ ticks }) {
            for (let i = 0; i < ticks; i++) {
                tick();
            }
            publish();
        },
    };
    const MANUAL_ONLY = new Set(['arrange', 'advance']);

    fillTrail(TRAIL, clockMs, battle);
    publish();
    if (!manual) {
        SCHEDULER.start();
    }

    return {
        command(value) {
            if (!Object.hasOwn(COMMANDS, value.type) || (MANUAL_ONLY.has(value.type) && !manual)) {
                throw new Error(`알 수 없는 명령: ${value.type}`);
            }
            COMMANDS[value.type](value);
        },
        close() {
            SCHEDULER.stop();
            physics.free();
        },
    };
}
