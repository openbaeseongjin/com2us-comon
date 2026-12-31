/** Local-only training evidence. Never supplies simulation input. */
export class HumanDemoRecorder {
    #episodes = new Map();
    #runId = crypto.randomUUID();

    constructor(product) {
        this.product = Object.freeze({ ...product });
    }

    static enabled(location) {
        return (
            ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) &&
            new URLSearchParams(location.search).get('humanDemo') === '1'
        );
    }

    receive(row) {
        let episode = this.#episodes.get(row.matchId);
        if (!episode) {
            episode = { identity: row.identity, lines: [], lastTick: -1, winner: null };
            this.#episodes.set(row.matchId, episode);
        }
        if (row.preTick !== episode.lastTick && !(episode.lastTick === -1 && row.preTick === 0)) {
            throw new Error('Non-contiguous confirmed demonstration at ' + row.preTick);
        }
        if (row.tick !== row.preTick + 1) {
            throw new Error('Unexpected demonstration tick');
        }
        episode.lastTick = row.tick;
        episode.winner = row.winner;
        episode.lines.push(JSON.stringify(row) + '\n');
    }

    status() {
        return [...this.#episodes].map(([matchId, episode]) => ({
            matchId,
            seed: episode.identity.seed,
            ticks: episode.lines.length,
            lastTick: episode.lastTick,
            winner: episode.winner,
            truncated: !episode.winner,
        }));
    }

    archive(matchId = [...this.#episodes.keys()].at(-1)) {
        const EPISODE = this.#episodes.get(matchId);
        if (!EPISODE) {
            throw new Error('No recorded episode');
        }
        const HEADER = {
            type: 'header',
            schema: 'bearo-human-demo-v1',
            runId: this.#runId,
            product: this.product,
            ...EPISODE.identity,
        };
        const FOOTER = {
            type: 'footer',
            ticks: EPISODE.lines.length,
            lastTick: EPISODE.lastTick,
            winner: EPISODE.winner,
            truncated: !EPISODE.winner,
        };
        return new Blob([JSON.stringify(HEADER) + '\n', ...EPISODE.lines, JSON.stringify(FOOTER) + '\n'], {
            type: 'application/x-ndjson',
        });
    }

    download(matchId = [...this.#episodes.keys()].at(-1)) {
        const URL_VALUE = URL.createObjectURL(this.archive(matchId));
        const LINK = document.createElement('a');
        LINK.href = URL_VALUE;
        LINK.download = 'bearo-human-demo-' + this.#runId + '-' + matchId + '.jsonl';
        LINK.click();
        setTimeout(() => URL.revokeObjectURL(URL_VALUE), 1000);
    }

    expose() {
        const API = Object.freeze({
            status: () => this.status(),
            archive: (matchId) => this.archive(matchId),
            download: (matchId) => this.download(matchId),
        });
        Object.defineProperty(globalThis, 'bearoDemo', { value: API, configurable: false });
        console.info('Research demo active: bearoDemo.status(), bearoDemo.download(matchId).');
    }
}
