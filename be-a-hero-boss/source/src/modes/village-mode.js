// 마을에서 할 수 있는 일: 걷기, 말 걸기, 이름 바꾸기, 기록 보기, 도전하기.
import { clock } from '../records.js';
import { VillageScene } from '../scenes/village.js';
import { VillageUi } from '../ui/village-ui.js';
import { EXITS } from '../sim/village.js';

const FADE_RATE = 3;
/** 마우스 1픽셀에 도는 양. 사냥터와 같은 빠르기입니다. 한 번에 JUMP를 넘으면 브라우저의 좌표 급변으로 봅니다. */
const LOOK = { yaw: 0.00225, pitch: 0.076, jump: 170 };
const PITCH = { low: -9, high: 57 };
const STILL = { x: 0, y: 0 };
const NOTICES = {
    elder: {
        eyebrow: '마을지기',
        title: '길을 잃지 마시오.',
        body: '붉은 첨탑을 따라 내려가시오. 성문 앞에 잠시 멈추면 마왕에게 도전할 수 있소.\n길가 기념비에는 언젠가 영웅의 이름이 새겨질 것이오.',
    },
};

const clampPitch = (pitch) => Math.max(PITCH.low, Math.min(PITCH.high, pitch));

export class VillageMode {
    #fade = 1;
    #leavingFor = null;
    #looking = false;
    returnRegion = null;

    /** @param {import('../main.js').Game} game */
    constructor(game) {
        this.game = game;
        this.scene = new VillageScene(game.stage, game.records, game.walk, game.battle.scene);
        const canvas = game.stage.renderer.domElement;
        const options = { signal: game.stage.signal };
        let drag = null;
        canvas.addEventListener(
            'pointerdown',
            (e) => {
                if (game.current !== this || !this.walking || game.practice || document.pointerLockElement) {
                    return;
                }
                drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
            },
            options,
        );
        canvas.addEventListener(
            'pointermove',
            (e) => {
                if (e.pointerId !== drag?.id || game.current !== this || !this.walking) {
                    return;
                }
                if (document.pointerLockElement) {
                    drag = null;
                    return;
                }
                const rig = this.scene.rig;
                rig.targetYaw += (e.clientX - drag.x) * 0.005;
                rig.targetPitch = clampPitch(rig.targetPitch + (e.clientY - drag.y) * 0.13);
                drag.x = e.clientX;
                drag.y = e.clientY;
            },
            options,
        );
        canvas.addEventListener(
            'lostpointercapture',
            () => {
                drag = null;
            },
            options,
        );

        this.ui = new VillageUi(document.querySelector('#village'), this.scene.labels);
        const { prompt, rename, replay, newRound } = this.ui.parts.elements;
        prompt.addEventListener('click', () => this.command('interact'));
        rename.addEventListener('click', () => this.command('name'));
        replay.addEventListener('click', () => this.command('replay'));
        newRound.addEventListener('click', () => this.command('newRound'));
    }

    enter() {
        this.#fade = 1;
        this.#leavingFor = null;
        if (this.game.practice) {
            this.game.walk.enter('village');
            this.scene.enter();
            this.ui.shown = false;
            return;
        }
        if (this.game.online || this.game.records.data.nickname) {
            this.#startWalk();
        }
        const arrival = this.returnAt ?? EXITS.find((exit) => exit.region === this.returnRegion)?.arrival;
        this.returnAt = null;
        this.returnRegion = null;
        this.scene.enter(arrival, this.game.battle.match?.world.hunt.seed ?? this.game.battle.mapSeed);
        if (arrival) {
            this.#fade = 0;
        }
        this.ui.shown = true;
        if (!this.game.records.data.nickname) {
            this.#askName();
        }
    }

    #startWalk() {
        const { records, walk, online } = this.game;
        if (!online && records.data.champion) {
            this.game.battle.match = null;
        }
        walk.enter('village', records.data.graves.length, !online && !!records.data.champion);
    }

    exit() {
        this.#looking = false;
        this.game.controls.leaveBattle();
        this.scene.exit();
        this.game.walk.leave();
        this.ui.shown = false;
    }

    /** 가상 조이스틱을 쓸 수 있는 때인지 */
    get walking() {
        return !this.game.altar.active && !this.game.gear.active && !this.ui.busy && this.#leavingFor === null;
    }

    /** 화면에 고정된 마우스로 시점을 돌립니다. */
    rotate(dx, dy) {
        if (Math.abs(dx) > LOOK.jump || Math.abs(dy) > LOOK.jump) {
            return;
        }
        const { rig } = this.scene;
        rig.targetYaw += dx * LOOK.yaw * rig.sensitivity;
        rig.targetPitch = clampPitch(rig.targetPitch + dy * LOOK.pitch * rig.sensitivity);
    }

    /** 걷는 동안만 마우스를 고정하고, 창이 열리면 커서를 돌려줍니다. */
    #updatePointer() {
        const looking = this.walking && !this.game.online?.finished;
        if (looking === this.#looking) {
            return;
        }
        this.#looking = looking;
        if (looking) {
            this.game.controls.enterBattle();
        } else {
            this.game.controls.leaveBattle();
        }
    }

    status() {
        const { village, nearby } = this.scene;
        return village && { x: village.x, y: village.y, nearby: nearby?.id ?? null };
    }

    frame(dt) {
        const { game: GAME } = this;
        if (GAME.practice) {
            this.scene.update(dt, this.scene.relative(GAME.controls.move()), true);
            return;
        }
        if (
            !GAME.online &&
            GAME.battle.match?.challenge &&
            GAME.battle.match.challenge.playerId === GAME.battle.match.localId
        ) {
            this.ui.close();
            GAME.go('battle');
            return;
        }
        this.#updatePointer();
        const LEAVING = this.#leavingFor !== null;
        this.#fade = Math.min(1, Math.max(0, this.#fade + (LEAVING ? dt : -dt) * FADE_RATE));
        if (LEAVING && this.#fade === 1) {
            GAME.go(this.#leavingFor);
            return;
        }
        const seed = GAME.battle.match?.world.hunt.seed;
        if (seed !== undefined) {
            this.scene.setMap(seed);
        }
        const move = this.walking ? GAME.controls.move() : STILL;
        const relative = this.scene.relative(move);
        this.scene.update(
            dt,
            {
                x: relative.x,
                y: relative.y,
                fast: move.fast,
                blockTravel: !this.walking || document.hidden,
                lockBoss: !GAME.online && !!GAME.records.data.champion,
            },
            this.ui.busy,
            GAME.battle.match?.players,
            GAME.modes.hunt.self?.weapon,
            GAME.battle.match?.seat,
            GAME.battle.match?.world,
        );
        this.ui.update(this.scene, GAME.records, {
            adventurer: GAME.modes.hunt.self,
            occupied: !!GAME.battle.match?.challenge,
            offerings: GAME.battle.match?.world.offerings,
            online: !!GAME.online,
            fade: this.#fade,
            touch: GAME.controls.isTouch(),
            dt,
        });
    }

    command(action) {
        if (this.game.practice || !this.walking) {
            return;
        }
        const COMMANDS = {
            interact: () => this.#interact(),
            name: () => this.#askName(),
            newRound: () => {
                if (!this.game.online && this.game.records.data.champion) {
                    this.#openNewRound();
                }
            },
            replay: () => {
                if (!this.game.online) {
                    this.#leave('intro');
                }
            },
        };
        COMMANDS[action]?.();
    }

    #leave(place) {
        this.ui.close();
        this.#leavingFor = place;
    }

    #open(panel) {
        this.ui.open(panel, this.game.controls.isTouch());
    }

    /** 확인과 취소가 같은 일을 하는 창은 버튼을 하나만 보여 줍니다. */
    #backActions() {
        const run = () => this.ui.close();
        return [
            { label: '마을로 돌아가기 (Enter)', code: 'Enter', run },
            { label: '닫기 (Esc)', code: 'Escape', run, silent: true },
        ];
    }

    #askName() {
        const { records: RECORDS } = this.game;
        const { nickname: NICKNAME } = RECORDS.data;
        const ACTIONS = [{ label: '마을로 들어가기', code: 'Enter', run() {} }];
        if (NICKNAME) {
            ACTIONS.push({ label: '취소 (Esc)', code: 'Escape', run: () => this.ui.close() });
        }
        this.#open({
            eyebrow: 'ASHEN VILLAGE',
            title: '잿빛 마을에 온 낯선 용사여',
            body:
                NICKNAME || this.game.online
                    ? '도전자의 이름을 적어 주세요.'
                    : '세 용사보다 먼저 마왕을 쓰러뜨리세요.\n이름을 정하고 마을에 들어가면 경쟁이 시작됩니다.',
            entry: {
                value: NICKNAME,
                submit: (name) => {
                    RECORDS.rename(name);
                    this.ui.close();
                    if (!NICKNAME && !this.game.online) {
                        this.#startWalk();
                    }
                },
            },
            actions: ACTIONS,
        });
    }

    #interact() {
        const { nearby: NEARBY } = this.scene;
        if (!NEARBY || !NEARBY.action) {
            return;
        }
        const PANELS = {
            altar: () =>
                this.game.records.data.champion && !this.game.online ? this.#showGate() : this.game.altar.open(),
            smith: () =>
                this.game.records.data.champion && !this.game.online ? this.#showGate() : this.game.gear.open(true),
            graves: () => this.#showGraves(),
            monument: () => this.#showHeroes(),
        };
        if (PANELS[NEARBY.id]) {
            PANELS[NEARBY.id]();
        } else {
            this.#open({ ...NOTICES[NEARBY.id], actions: this.#backActions() });
        }
    }

    #showGate() {
        const { champion: HERO } = this.game.records.data;
        if (!HERO || this.game.online) {
            return;
        }
        const [BACK, CLOSE] = this.#backActions();
        this.#open({
            eyebrow: 'A HERO HAS RISEN',
            title: HERO.name + '의 동상이 세워졌습니다',
            body: [
                `${HERO.name} · 격파 시간 ${clock(HERO.seconds)} · 피격 ${HERO.hitsTaken}회 · 패링 ${HERO.parries}회`,
                '이 회차의 도전은 끝났습니다.',
                '새 회차를 열어도 이 영웅은 기록에 남습니다.',
            ].join('\n'),
            actions: [BACK, { label: '새 판 시작 (R)', code: 'KeyR', run: () => this.#openNewRound() }, CLOSE],
        });
    }

    #openNewRound() {
        this.game.records.beginNewRound();
        this.game.go('village');
    }

    showDefeat(name, elapsed) {
        const champion = this.game.records.data.champion;
        this.#open({
            eyebrow: '경쟁 종료 · 패배',
            title: name + ' 승리',
            body: [
                '다른 용사가 먼저 마왕을 쓰러뜨렸습니다.',
                `한 판 ${clock(elapsed)} · 마왕전 ${clock(champion.seconds)}`,
                `피격 ${champion.hitsTaken}회 · 패링 ${champion.parries}회`,
            ].join('\n'),
            actions: [
                { label: '새 판 시작 (Enter)', code: 'Enter', run: () => this.#openNewRound() },
                { label: '동상 보러 가기 (Esc)', code: 'Escape', run: () => this.ui.close() },
            ],
        });
    }

    #showGraves() {
        this.#open({
            eyebrow: '도전자의 묘지',
            title: '이곳에 잠든 이름들',
            rows: this.game.records.data.graves
                .map(({ name, date, seconds, cause, bossHealth }) => [
                    `† ${name}`,
                    `${date} · ${clock(seconds)} · ${cause}`,
                    cause === '사냥터에서 전사' ? '사냥터' : `보스 잔여 ${bossHealth}%`,
                ])
                .reverse(),
            empty: '아직 이곳에 잠든 도전자는 없습니다.',
            actions: this.#backActions(),
        });
    }

    #showHeroes() {
        const { champion: HERO, archivedChampions: PAST } = this.game.records.data;
        const [BACK, CLOSE] = this.#backActions();
        const REPLAY = { label: '승리 연출 보기 (V)', code: 'KeyV', run: () => this.#leave('ending') };
        this.#open({
            eyebrow: '영웅의 기념비',
            title: '마을이 기억하는 영웅',
            rows: [...PAST, ...(HERO ? [HERO] : [])]
                .map(({ name, date, testRound, seconds, test, hitsTaken, parries }) => [
                    `✦ ${name}`,
                    `${date} · 회차 ${testRound} · ${clock(seconds)}`,
                    test ? '테스트 즉시 클리어' : `피격 ${hitsTaken}회 · 패링 ${parries}회`,
                ])
                .reverse(),
            empty: '아직 영웅이 탄생하지 않았습니다.',
            actions: HERO ? [BACK, REPLAY, CLOSE] : [BACK, CLOSE],
        });
    }
}
