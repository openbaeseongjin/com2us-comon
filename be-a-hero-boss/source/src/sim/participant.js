import { deterministicMath } from '../../vendor/gamekit/deterministic.js';
import { createWalkRuntime } from './navigation.js';
import { InputProbe } from './input-probe.js';
import { createPhysics } from './physics.js';
import { canEquip, createBattle, stepBattle, equip } from './core.js';
import { UNARMED } from './gear.js';
import { STEP_MS, TICK_TIME, TRAIL_SIZE, TRAIL_TICKS, fillTrail, pushTrail, writeFrame } from './frame.js';

/** 온전한 틱은 시뮬레이션을 멈추고, 남은 시간은 화면에만 반영한다. */
const HIT_STOP_MS = { light: 32, heavy: 65, parry: 100 };
const PRESSES = ['attackPressed', 'heavyPressed', 'parryPressed', 'jump', 'dodge'];

// One participant's controls and battle state. Only the match advances time.
export function createParticipant(io, { latency = false, clockMs = 0 } = {}) {
    const probe = latency ? new InputProbe() : null;
    let physics;
    const walking = createWalkRuntime(io);
    let battle = createBattle();
    let variant = 1;
    let selection = UNARMED;
    let state = 'title';
    let stateTimeMs = 0;
    let hitStopMs = 0;
    let sequence = 0;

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

    function publish(timestamp = clockMs, trail = TRAIL) {
        io.publish((bytes) => {
            writeFrame(bytes, { sequence, sampleTimeMs: timestamp, state, stateTimeMs, hitStopMs, battle, trail });
            probe?.write(bytes, timestamp - clockMs);
        });
    }

    function clearPresses() {
        for (const NAME of PRESSES) {
            input[NAME] = false;
        }
    }

    function start({ gear } = {}) {
        physics?.free();
        physics = undefined;
        battle = createBattle();
        if (gear) {
            selection = gear.weapon;
            Object.assign(battle.hero, gear);
        }
        equip(battle.hero, selection);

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
        stepBattle(battle, AIM ? { ...input, ...AIM } : input, dtMs, (physics ??= createPhysics()));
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

    function tick(dtMs, sampleTimeMs) {
        sequence++;
        clockMs = sampleTimeMs;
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
        if (state === 'paused') {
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
        physics?.free();
        physics = undefined;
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
        weapon({ weapon, power }) {
            const h = battle.hero;
            if (!Number.isInteger(weapon) || weapon < 0 || weapon > UNARMED || weapon === selection) {
                return;
            }
            if (state !== 'playing' || !canEquip(h) || hitStopMs) {
                report([], { weaponBlocked: true });
                return;
            }
            selection = weapon;
            equip(h, selection);
            h.power = power;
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
                    if (hitStopMs < STEP_MS) {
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
    };
    fillTrail(TRAIL, clockMs, battle);
    return {
        tick,
        publish,
        get location() {
            return walking.sample();
        },
        get weapon() {
            return selection;
        },
        get arena() {
            return battle;
        },
        get progress() {
            return {
                hp: battle.hero.hp,
                bossHp: battle.boss.hp,
                bossMaxHp: battle.boss.maxHp,
                timeMs: battle.timeMs,
                hitsTaken: battle.hitsTaken,
                parries: battle.parries,
            };
        },
        get state() {
            return state;
        },

        // Render time is local. Preserve the spacing of the replayed samples while
        // presenting a corrected frame at the receiver's wall-clock time.
        presentPeer(now) {
            const stride = TRAIL_SIZE / TRAIL_TICKS;
            const delta = now - clockMs;
            const trail = TRAIL.slice();
            for (let i = 0; i < TRAIL_SIZE; i += stride) {
                trail[i] += delta;
            }
            publish(now, trail);
        },
        save() {
            return {
                ...structuredClone({
                    battle,
                    variant,
                    selection,
                    state,
                    stateTimeMs,
                    hitStopMs,
                    input,
                    nextAttack,
                    lastHurt,
                }),
                navigation: walking.save(),
                physics: physics?.save() ?? null,
            };
        },
        load(saved, tick, time) {
            const { physics: scene, navigation, ...values } = saved;
            const restored = scene ? createPhysics(scene) : undefined;
            physics?.free();
            physics = restored;
            ({ battle, variant, selection, state, stateTimeMs, hitStopMs, input, nextAttack, lastHurt } =
                structuredClone(values));
            walking.load(navigation);
            sequence = tick;
            clockMs = time;
            probe?.reset();
            fillTrail(TRAIL, clockMs, battle);
        },
        syncClock(now) {
            clockMs = now;
            fillTrail(TRAIL, clockMs, battle);
        },
        command(message) {
            if (!Object.hasOwn(COMMANDS, message.type)) {
                throw new Error('알 수 없는 명령: ' + message.type);
            }
            COMMANDS[message.type](message);
        },
        snapshot() {
            return structuredClone({
                state,
                stateTimeMs,
                hitStopMs,
                selection,
                variant,
                walk: walking.sample(),
                battle: state === 'title' ? null : battle,
                nextAttack,
                input,
            });
        },
        neutral() {
            // A transfer or timeout must not count as releasing a charged attack.
            battle.hero.charging = battle.hero.chargeMs = 0;
            battle.hero.dodgeBufferMs = battle.hero.parryBufferMs = 0;
            input = {};
            nextAttack = null;
            walking.stop();
        },
        dispose() {
            physics?.free();
        },
    };
}
