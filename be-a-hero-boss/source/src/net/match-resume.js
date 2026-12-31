import { createSave, localStorageAdapter } from '../../vendor/gamekit/save.js';
import { resetRoomResume } from '../../vendor/gamekit/transport.js';

// The game pointer contains match/seat metadata only. GameKit owns the
// authenticated room signing identity and validates its persisted credentials.
export class MatchResume {
    #save;
    #adapter;
    #value = null;
    static async open(adapter = localStorageAdapter()) {
        const state = new MatchResume();
        state.#adapter = adapter;
        state.#save = createSave({
            adapter,
            key: 'comon:match-resume',
            version: 1,
            create: () => ({ match: null }),
            validate: ({ match }) => {
                if (match === null) {
                    return;
                }
                if (!MatchResume.valid(match)) {
                    throw new TypeError('invalid match resume pointer');
                }
            },
        });
        state.#value = (await state.#save.load()).match;
        return state;
    }
    static valid(p) {
        return (
            !!p &&
            typeof p.version === 'string' &&
            p.version.length < 128 &&
            typeof p.namespace === 'string' &&
            p.namespace.length < 128 &&
            /^\d{4}$/.test(p.room) &&
            typeof p.matchId === 'string' &&
            p.matchId.length > 0 &&
            /^[A-Za-z0-9_-]{1,116}$/.test(p.sessionId) &&
            Number.isInteger(p.playerCount) &&
            p.playerCount >= 2 &&
            p.playerCount <= 4 &&
            Array.isArray(p.ids) &&
            p.ids.length === p.playerCount &&
            new Set(p.ids).size === p.ids.length &&
            p.ids.every((id) => /^[0-9a-f]{64}$/.test(id)) &&
            p.ids.includes(p.localPlayerId)
        );
    }
    static fromRoom({ version, namespace, room, matchId, playerCount }, metadata) {
        const { sessionId, initialHostId, localPlayerId, players } = metadata;
        const value = {
            version,
            namespace,
            room,
            matchId: matchId ?? sessionId,
            sessionId,
            playerCount,
            ids: [initialHostId, ...players.filter((peer) => peer !== initialHostId)],
            localPlayerId,
        };
        if (!MatchResume.valid(value)) {
            throw new Error('경기 참가자 정보가 올바르지 않습니다.');
        }
        return value;
    }
    static key({ room, namespace }) {
        return 'comon:fixed:' + namespace + ':' + room;
    }
    get adapter() {
        return this.#adapter;
    }
    get value() {
        return this.#value && structuredClone(this.#value);
    }
    async store(value) {
        if (!MatchResume.valid(value)) {
            throw new TypeError('invalid match resume pointer');
        }
        await this.#save.update((data) => {
            data.match = structuredClone(value);
        });
        this.#value = structuredClone(value);
    }
    async abandon() {
        const value = this.#value;
        if (!value) {
            return;
        }
        await resetRoomResume(
            { adapter: this.#adapter, key: MatchResume.key(value) },
            {
                namespace: value.namespace,
                room: value.room,
                fixedGroup: true,
            },
        );
        await this.#save.update((data) => {
            data.match = null;
        });
        this.#value = null;
    }
    async clear() {
        await this.#save.update((data) => {
            data.match = null;
        });
        this.#value = null;
    }
}
