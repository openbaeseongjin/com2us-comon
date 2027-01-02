// 이름, 무덤, 영웅의 기록입니다. 이 브라우저에만 저장되고 어디로도 보내지 않습니다.
import { createSave, localStorageAdapter } from '../vendor/gamekit/save.js';

const KEY = 'bearo-html';
// 제품 버전과 별개로 저장 데이터 마이그레이션에만 사용한다.
const SAVE_SCHEMA = 2;
export const NAME_LIMIT = 16;
const NAMELESS = '용사';
const NOTICES = {
    unreadable: '기록을 읽지 못해 이번에는 저장하지 않습니다. 이전 기록은 지우지 않았습니다.',
    unsaved: '기록을 저장하지 못했습니다. 다른 탭에서 게임을 켜 두었는지 확인하세요.',
};

const createEmpty = () => ({
    nickname: '',
    muted: false,
    introSeen: false,
    /** 조작 안내창을 접어 두었는지 */
    guideHidden: false,
    testRound: 1,
    /** @type {{ name: string, date: string, cause: string, seconds: number, bossHealth: number }[]} */
    graves: [],
    /** @type {null | { name: string, date: string, seconds: number, hitsTaken: number, parries: number, testRound: number, test: boolean }} */
    champion: null,
    archivedChampions: [],
});

const isRecord = (value) => typeof value?.name === 'string' && typeof value.date === 'string' && value.seconds >= 0;

function validate(data) {
    const VALID =
        typeof data.nickname === 'string' &&
        typeof data.muted === 'boolean' &&
        typeof data.introSeen === 'boolean' &&
        Number.isSafeInteger(data.testRound) &&
        [data.graves, data.archivedChampions].every((list) => Array.isArray(list) && list.every(isRecord)) &&
        (data.champion === null || isRecord(data.champion));
    if (!VALID) {
        throw new TypeError('저장 기록의 형식이 다릅니다');
    }
}

const pad = (n) => String(n).padStart(2, '0');
function today(now = new Date()) {
    const DAY = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-');
    return `${DAY} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function clock(seconds) {
    return `${pad(Math.floor(seconds / 60))}:${pad(Math.floor(seconds % 60))}`;
}

export class Records {
    data = createEmpty();
    /** 마을에서 잠깐 보여 줄 알림 */
    notice = null;
    #save = null;

    static async open() {
        const RECORDS = new Records();
        try {
            const SAVE = createSave({
                adapter: localStorageAdapter(),
                key: KEY,
                version: SAVE_SCHEMA,
                create: createEmpty,
                validate,
                // 1판은 보스전만 있던 때의 기록입니다. 소리 설정만 이어 씁니다.
                migrate: { 1: ({ muted }) => ({ ...createEmpty(), muted: Boolean(muted) }) },
            });
            RECORDS.data = structuredClone(await SAVE.load());
            RECORDS.#save = SAVE;
        } catch (error) {
            // 저장이 막힌 브라우저에서도 게임은 할 수 있습니다.
            console.warn('기록을 읽지 못해 이번에는 저장하지 않습니다', error);
            RECORDS.notice = NOTICES.unreadable;
        }
        return RECORDS;
    }

    get displayName() {
        return this.data.nickname || NAMELESS;
    }

    get championName() {
        return this.data.champion?.name ?? this.displayName;
    }

    #update(change) {
        Object.assign(this.data, change);
        this.#save
            ?.update((data) => Object.assign(data, structuredClone(change)))
            .catch((error) => {
                console.warn('기록을 저장하지 못했습니다', error);
                this.notice = NOTICES.unsaved;
            });
    }

    rename(name) {
        this.#update({ nickname: name });
    }

    setMuted(muted) {
        this.#update({ muted });
    }

    setGuideHidden(guideHidden) {
        this.#update({ guideHidden });
    }

    markIntroSeen() {
        if (!this.data.introSeen) {
            this.#update({ introSeen: true });
        }
    }

    addGrave({ cause, timeMs, bossHealth }) {
        const GRAVE = { name: this.displayName, date: today(), cause, seconds: timeMs / 1000, bossHealth };
        this.#update({ graves: [...this.data.graves, GRAVE] });
    }

    crown({ timeMs, hitsTaken, parries, instant = false }, name = this.displayName) {
        if (this.data.champion) {
            return;
        }
        const { testRound } = this.data;
        const NAME = { name, date: today() };
        this.#update({
            champion: { ...NAME, seconds: timeMs / 1000, hitsTaken, parries, testRound, test: instant },
        });
    }

    /** 다시 도전할 수 있게 합니다. 시험용 즉시 클리어는 기록에 남기지 않습니다. */
    beginNewRound() {
        const { champion, archivedChampions, testRound } = this.data;
        if (!champion) {
            return;
        }
        if (champion.test) {
            this.#update({ champion: null });
            this.notice = '테스트 클리어를 지우고 다시 도전할 수 있게 했습니다.';
        } else {
            this.#update({
                champion: null,
                archivedChampions: [...archivedChampions, champion],
                testRound: testRound + 1,
            });
            this.notice = '이전 영웅 기록을 보관하고 새 도전 회차를 열었습니다.';
        }
    }
}
