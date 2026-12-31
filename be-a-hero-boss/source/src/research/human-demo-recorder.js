import { ResearchFork } from './research-fork.js';

/** Local-only training evidence. Never supplies simulation input. */
export class HumanDemoRecorder {
    #episodes = new Map();
    #runId = crypto.randomUUID();
    #panel = null;
    #paused = false;
    #fork = null;
    #restored = null;

    constructor(product) {
        this.product = Object.freeze({ ...product });
    }

    static enabled(location) {
        return (
            ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) &&
            new URLSearchParams(location.search).get('humanDemo') === '1'
        );
    }

    static pace(location) {
        if (!HumanDemoRecorder.enabled(location)) {
            return 1;
        }
        const PACE = Number(new URLSearchParams(location.search).get('demoPace') ?? 1);
        return Number.isSafeInteger(PACE) && PACE >= 1 && PACE <= 40 ? PACE : 1;
    }

    static roundOffset(location) {
        if (!HumanDemoRecorder.enabled(location)) {
            return 0;
        }
        const offset = Number(new URLSearchParams(location.search).get('demoRoundOffset') ?? 0);
        return Number.isSafeInteger(offset) && offset >= 0 && offset <= 1000000 ? offset : 0;
    }

    mount(sendClock) {
        const PANEL = document.createElement('aside');
        PANEL.setAttribute('aria-label', 'Local research recorder');
        Object.assign(PANEL.style, {
            position: 'fixed',
            top: '8px',
            left: '8px',
            zIndex: '2147483647',
            background: '#111e',
            color: '#fff',
            border: '1px solid #888',
            padding: '8px',
            borderRadius: '6px',
            font: '12px system-ui',
            display: 'flex',
            gap: '6px',
            alignItems: 'center',
            flexWrap: 'wrap',
            maxWidth: 'calc(100vw - 16px)',
        });
        const LABEL = document.createElement('span');
        LABEL.textContent = 'Research · ' + this.product.pace + '× slower · awaiting game';
        const FORK = document.createElement('input');
        FORK.type = 'file';
        FORK.accept = 'application/json,.json';
        FORK.setAttribute('aria-label', 'Load verified replay prefix');
        const FORK_LABEL = document.createElement('span');
        FORK_LABEL.textContent = 'Optional fork prefix (before starting)';
        FORK.onchange = async () => {
            try {
                if (this.#episodes.size || this.#restored) {
                    throw new Error('Start a fresh local round before importing a prefix');
                }
                const proof = ResearchFork.validate(JSON.parse(await FORK.files[0].text()));
                for (const key of ['version', 'sourceBase', 'gameKit', 'pace']) {
                    if (proof.product[key] !== this.product[key]) {
                        throw new Error('Replay prefix product mismatch: ' + key);
                    }
                }
                const matchId = 'local-' + (HumanDemoRecorder.roundOffset(location) + 1);
                if (proof.matchId !== matchId) {
                    throw new Error('Replay prefix requires match ' + proof.matchId);
                }
                this.#fork = proof;
                FORK_LABEL.textContent = 'Ready to replay ' + proof.cutTick + ' ticks; suffix is direct play';
                FORK.disabled = true;
            } catch (error) {
                this.#fork = null;
                FORK_LABEL.textContent = error.message;
            }
            releaseFocus();
        };
        const SELECT = document.createElement('select');
        SELECT.setAttribute('aria-label', 'Recorded episode');
        const DOWNLOAD = document.createElement('button');
        DOWNLOAD.textContent = 'Download JSONL';
        DOWNLOAD.disabled = true;
        DOWNLOAD.onclick = () => this.download(SELECT.value);
        const PAUSE = document.createElement('button');
        PAUSE.textContent = 'Pause clock';
        PAUSE.disabled = true;
        PAUSE.onclick = () => sendClock(this.#paused ? 'resume' : 'pause');
        const STEP = document.createElement('button');
        STEP.textContent = 'Step 1 tick';
        STEP.disabled = true;
        STEP.onclick = () => sendClock('step');
        // Research chrome must never keep DOM focus instead of the game.
        // Native select needs focus while open; returning to gameplay releases it.
        const releaseFocus = () => {
            if (PANEL.contains(document.activeElement)) {
                document.activeElement.blur();
            }
        };
        for (const BUTTON of [DOWNLOAD, PAUSE, STEP]) {
            BUTTON.addEventListener('pointerdown', (event) => event.preventDefault());
            BUTTON.addEventListener('click', releaseFocus);
        }
        SELECT.addEventListener('change', releaseFocus);
        document.addEventListener(
            'pointerdown',
            (event) => {
                if (!PANEL.contains(event.target)) {
                    releaseFocus();
                }
            },
            true,
        );
        PANEL.append(LABEL, SELECT, DOWNLOAD, PAUSE, STEP, FORK_LABEL, FORK);
        document.body.append(PANEL);
        this.#panel = { LABEL, SELECT, DOWNLOAD, PAUSE, STEP, FORK_LABEL, FORK };
    }

    get fork() {
        return this.#fork;
    }

    restored(event) {
        this.#restored = event;
        this.#fork = null;
        this.#panel.FORK_LABEL.textContent = 'Verified fork at ' + event.tick + ' ticks; resume for direct play';
        this.#panel.FORK.disabled = true;
    }

    clock(paused) {
        this.#paused = paused;
        this.#updatePanel();
    }

    #updatePanel() {
        if (!this.#panel) {
            return;
        }
        const { LABEL, SELECT, DOWNLOAD, PAUSE, STEP } = this.#panel;
        const STATUS = this.status();
        for (const episode of STATUS) {
            let option = [...SELECT.options].find((item) => item.value === episode.matchId);
            if (!option) {
                option = document.createElement('option');
                option.value = episode.matchId;
                SELECT.append(option);
                SELECT.value = episode.matchId;
            }
            option.textContent =
                episode.matchId + ' · ' + episode.ticks + ' ticks' + (episode.winner ? ' · finished' : '');
        }
        const LATEST = STATUS.at(-1);
        LABEL.textContent = 'Research · ' + this.product.pace + '× slower · ' + (this.#paused ? 'paused' : 'running');
        DOWNLOAD.disabled = !LATEST;
        PAUSE.disabled = !LATEST || !!LATEST.winner;
        PAUSE.textContent = this.#paused ? 'Resume clock' : 'Pause clock';
        STEP.disabled = !LATEST || !this.#paused || !!LATEST.winner;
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
        this.#updatePanel();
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
