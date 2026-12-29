// 마을에서 할 수 있는 일: 걷기, 말 걸기, 이름 바꾸기, 기록 보기, 도전하기.
import { REGIONS } from '../sim/world-map.js';
import { powerOf } from '../sim/world.js';
import { clock } from '../records.js';
import { VillageScene } from '../scenes/village.js';
import { VillageUi } from '../ui/village-ui.js';

const FADE_RATE = 3;
const STILL = { x: 0, y: 0 };
const NOTICES = {
    elder: {
        eyebrow: '마을지기',
        title: '길을 잃지 마시오.',
        body: '북쪽은 파수꾼의 정원이고 동쪽은 사냥터로 이어지는 길이오.\n광장 한가운데에는 언젠가 영웅의 이름이 새겨질 것이오.',
    },
    smith: {
        eyebrow: '대장장이',
        title: '검을 벼릴 날을 기다리며',
        body: '새 장비를 만들고 강화할 작업대를 준비하고 있네.\n지금은 처음부터 지급받은 검으로 도전할 수 있소.',
    },
};

export class VillageMode {
    #fade = 1;
    #leavingFor = null;

    /** @param {import('../main.js').Game} game */
    constructor(game) {
        this.game = game;
        this.scene = new VillageScene(game.stage, game.records, game.walk);
        this.ui = new VillageUi(document.querySelector('#village'), this.scene.labels);
        const { prompt, rename, replay } = this.ui.parts.elements;
        prompt.addEventListener('click', () => this.command('interact'));
        rename.addEventListener('click', () => this.command('name'));
        replay.addEventListener('click', () => this.command('replay'));
    }

    enter() {
        this.#fade = 1;
        this.#leavingFor = null;
        this.game.walk.enter('village', this.game.records.data.graves.length);
        this.scene.enter();
        this.ui.shown = true;
        if (!this.game.records.data.nickname) {
            this.#askName();
        }
    }

    exit() {
        this.game.walk.leave();
        this.ui.shown = false;
    }

    /** 가상 조이스틱을 쓸 수 있는 때인지 */
    get walking() {
        return !this.game.modes.hunt.choosing && !this.ui.busy && this.#leavingFor === null;
    }

    status() {
        const { village, nearby } = this.scene;
        return village && { x: village.x, y: village.y, nearby: nearby?.id ?? null };
    }

    frame(dt) {
        const { game: GAME } = this;
        const LEAVING = this.#leavingFor !== null;
        this.#fade = Math.min(1, Math.max(0, this.#fade + (LEAVING ? dt : -dt) * FADE_RATE));
        if (LEAVING && this.#fade === 1) {
            GAME.go(this.#leavingFor);
            return;
        }
        this.scene.update(
            dt,
            this.walking ? GAME.controls.move() : STILL,
            this.ui.busy,
            GAME.battle.match?.players?.filter((p) => p.id !== GAME.battle.match.localId),
        );
        this.ui.update(this.scene, GAME.records, {
            adventurer: GAME.modes.hunt.self,
            fade: this.#fade,
            touch: GAME.controls.isTouch(),
            dt,
        });
    }

    command(action) {
        if (!this.walking) {
            return;
        }
        const COMMANDS = {
            interact: () => this.#interact(),
            name: () => this.#askName(),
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
            body: '도전자의 이름을 적어 주세요.\n역사에 남을 이름입니다.',
            entry: {
                value: NICKNAME,
                submit: (name) => {
                    RECORDS.rename(name);
                    this.ui.close();
                },
            },
            actions: ACTIONS,
        });
    }

    #interact() {
        const { nearby: NEARBY } = this.scene;
        if (!NEARBY) {
            return;
        }
        const PANELS = {
            hunt: () => this.#showFields(),
            boss: () => this.#showGate(),
            graves: () => this.#showGraves(),
            monument: () => this.#showHeroes(),
        };
        if (PANELS[NEARBY.id]) {
            PANELS[NEARBY.id]();
        } else {
            this.#open({ ...NOTICES[NEARBY.id], actions: this.#backActions() });
        }
    }

    #showFields() {
        const world = this.game.battle.match?.world;
        if (!world) {
            return;
        }
        const take = (region) => () => {
            this.ui.close();
            this.game.submit({ type: 'world', intent: 'enter', region });
        };
        this.#open({
            eyebrow: '동쪽 관문',
            title: '어디서 사냥할까?',
            body:
                '숲과 폐허는 북쪽과 남쪽 길로 연결됩니다. 사냥터가 강해지면 옆 지역으로 옮겨 보세요.\n' +
                (world.open.shortcut ? '중앙 지름길이 열렸습니다.' : '중앙 지름길은 용사가 죽을 때 열 수 있습니다.') +
                ' 마을로 돌아올 땐 금색 문 앞에서 E를 누르세요.',
            actions: [
                ...REGIONS.map(({ name, id }, index) => ({
                    label: name + ' · Lv.' + world.hunt.regions[id].level + ' (' + (index + 1) + ')',
                    code: 'Digit' + (index + 1),
                    run: take(id),
                })),
                { label: '마을에 남기 (Esc)', code: 'Escape', run: () => this.ui.close() },
            ],
        });
    }

    #showGate() {
        const { champion: HERO } = this.game.records.data;
        const p = this.game.modes.hunt.self;
        if (!HERO || this.game.online) {
            this.#open({
                eyebrow: 'THE FIRST GUARDIAN',
                title: '잊힌 자의 정원',
                body:
                    (p ? '현재 체력 ' + p.hp + ' / 100　·　추가 공격력 +' + powerOf(p) + '%\n' : '') +
                    '잿빛 파수꾼이 기다리고 있습니다.\n돌진과 잿불 낙인은 두 배의 피해를 줍니다.\n체력이 0이 되면 묘지에 이름이 남습니다.',
                actions: [
                    {
                        label: '파수꾼에게 도전 (Enter)',
                        code: 'Enter',
                        run: () => {
                            if (this.game.online) {
                                this.ui.close();
                                this.game.battle.host.send({ type: 'start' });
                            } else {
                                this.#leave('battle');
                            }
                        },
                    },
                    { label: '마을에 남기 (Esc)', code: 'Escape', run: () => this.ui.close() },
                ],
            });
            return;
        }
        const [BACK, CLOSE] = this.#backActions();
        this.#open({
            eyebrow: 'A HERO HAS RISEN',
            title: '마을은 당신을 기억할 것이다',
            body: [
                `${HERO.name} · 격파 시간 ${clock(HERO.seconds)} · 피격 ${HERO.hitsTaken}회 · 패링 ${HERO.parries}회`,
                '이 회차의 도전은 끝났습니다.',
                '새 회차를 열어도 이 영웅은 기록에 남습니다.',
            ].join('\n'),
            actions: [BACK, { label: '개발용 새 도전 회차 (R)', code: 'KeyR', run: () => this.#openNewRound() }, CLOSE],
        });
    }

    #openNewRound() {
        this.game.records.beginNewRound();
        this.scene.refresh();
        this.ui.close();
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
