// 전투 이벤트의 효과음과 영상의 음악입니다. 음높이·길이·크기는 원본 Unity 판의 합성음과 같습니다.
import { AudioPlayer, audioDefaults } from '../vendor/gamekit/audio.js';
import { fileUrl } from './files.js';

/** 음악의 길이(초). 압축 파일 끝에 붙는 짧은 침묵을 잘라 이어질 때 끊기지 않게 합니다. */
const MUSIC_SECONDS = { intro: 67, walk: 48, crown: 28 };
const MUSIC_RATE = 44100;

/** 원본 표의 음량은 재생할 때 4배가 됩니다. */
const VOLUME_SCALE = 4;
const tone = (hz, end, seconds, volume, type, delay = 0) => ({
    kind: 'tone',
    hz,
    end,
    ms: Math.round(seconds * 1000),
    gain: volume * VOLUME_SCALE,
    type,
    delay: Math.round(delay * 1000),
});
const TRIANGLE = 'triangle';
const SINE = 'sine';

const RECIPES = {
    yellow: [tone(620, 780, 0.11, 0.045, TRIANGLE), tone(850, 1150, 0.1, 0.038, SINE, 0.09)],
    red: [tone(100, 65, 0.2, 0.075, TRIANGLE), tone(85, 55, 0.23, 0.045, TRIANGLE, 0.075)],
    release: [tone(105, 45, 0.21, 0.075, TRIANGLE)],
    swing: [tone(460, 100, 0.13, 0.035, TRIANGLE)],
    swingHeavy: [tone(240, 100, 0.13, 0.035, TRIANGLE)],
    hit: [tone(220, 65, 0.12, 0.077, TRIANGLE), tone(820, 290, 0.07, 0.03, SINE)],
    hitHeavy: [tone(145, 65, 0.12, 0.12, TRIANGLE), tone(820, 290, 0.07, 0.03, SINE)],
    hurt: [tone(115, 35, 0.36, 0.12, TRIANGLE)],
    dodge: [tone(460, 170, 0.12, 0.032, SINE)],
    leap: [
        { kind: 'noise', hz: 3200, ms: 115, gain: 0.49 },
        tone(175, 49, 0.25, 0.094, TRIANGLE),
        { kind: 'noise', hz: 620, ms: 340, gain: 0.56, delay: 25 },
    ],
    leapLand: [
        { kind: 'noise', hz: 1800, ms: 175, gain: 0.55 },
        tone(125, 42, 0.23, 0.09, TRIANGLE),
        tone(79, 38, 0.3, 0.05, SINE, 0.04),
        { kind: 'noise', hz: 370, ms: 470, gain: 0.48, delay: 46 },
    ],
    parry: [tone(750, 420, 0.09, 0.045, TRIANGLE)],
    parrySuccess: [
        tone(1700, 1050, 0.15, 0.095, TRIANGLE),
        tone(980, 510, 0.24, 0.065, TRIANGLE),
        tone(180, 85, 0.17, 0.08, SINE),
    ],
    evade: [tone(570, 840, 0.13, 0.043, SINE)],
    phase: [tone(100, 180, 0.3, 0.07, TRIANGLE), tone(160, 95, 0.36, 0.06, TRIANGLE, 0.14)],
    victory: [tone(196, 294, 0.28, 0.07, SINE), tone(392, 440, 0.42, 0.065, SINE, 0.22)],
};

// A broad rush below the helmet and two independent gusts at the ears.
const WIND = {
    category: 'sfx',
    layers: [
        { kind: 'noise', hz: 490, lowCutHz: 75, gain: 0.64, lfos: [{ hz: 3.3, depth: 0.21 }] },
        {
            kind: 'noise',
            type: 'bandpass',
            hz: 950,
            gain: 0.22,
            offsetMs: 359,
            pan: -0.62,
            lfos: [{ hz: 2.1, depth: 0.35 }],
        },
        {
            kind: 'noise',
            type: 'bandpass',
            hz: 1260,
            gain: 0.19,
            offsetMs: 811,
            pan: 0.62,
            lfos: [{ hz: 2.7, depth: 0.35 }],
        },
    ],
};

function soundOf(event) {
    if (event.type === 'warning') {
        return event.parryable ? 'yellow' : 'red';
    }
    if ((event.type === 'swing' || event.type === 'hit') && event.heavy) {
        return `${event.type}Heavy`;
    }
    return event.type;
}

async function decodeMusic(name) {
    const RESPONSE = await fetch(fileUrl(`assets/${name}.aac`));
    if (!RESPONSE.ok) {
        throw new Error(`음악을 받지 못했습니다: ${name} ${RESPONSE.status}`);
    }
    // 소리를 켤 수 있는 첫 클릭 전에도 풀어 둘 수 있게, 재생하지 않는 장치를 씁니다.
    const DECODER = new OfflineAudioContext(2, 1, MUSIC_RATE);
    const WHOLE = await DECODER.decodeAudioData(await RESPONSE.arrayBuffer());
    const LENGTH = Math.min(WHOLE.length, Math.round(MUSIC_SECONDS[name] * WHOLE.sampleRate));
    const CUT = DECODER.createBuffer(WHOLE.numberOfChannels, LENGTH, WHOLE.sampleRate);
    for (let channel = 0; channel < WHOLE.numberOfChannels; channel++) {
        CUT.copyToChannel(WHOLE.getChannelData(channel).subarray(0, LENGTH), channel);
    }
    return CUT;
}

export function createSound({ muted }) {
    const MUSIC = {};
    let playing = null;
    let wind = null;
    let windLevel = 0;
    const PLAYER = new AudioPlayer({
        volume: 1,
        headroom: 1,
        maxVoices: 16,
        categories: { ...audioDefaults.categories, music: { volume: 1, max: 1, gapMs: 0, priority: 1 } },
        compressor: { threshold: -6, knee: 6, ratio: 4 },
        synthesis: { attackMs: 12, minGain: 0.003, noiseMs: 4200 },
        sounds: Object.fromEntries(
            Object.entries(RECIPES).map(([name, layers]) => [name, { category: 'sfx', layers }]),
        ),
        beds: {
            wind: WIND,
            ...Object.fromEntries(
                Object.keys(MUSIC_SECONDS).map((name) => [
                    name,
                    { category: 'music', layers: [{ kind: 'buffer', bufferId: name, gain: 1 }] },
                ]),
            ),
        },
    });
    PLAYER.setMuted(muted);
    return {
        handle(event) {
            const NAME = soundOf(event);
            if (Object.hasOwn(RECIPES, NAME)) {
                const leap = NAME === 'leap' || NAME === 'leapLand';
                PLAYER.play(NAME, leap ? 0.28 + 0.72 * Math.sqrt(event.power) : 1);
            }
        },
        // Drive one continuous sound from the current flight, including rollback corrections.
        flight(speed) {
            if (speed == null) {
                wind?.stop(65);
                wind = null;
                return;
            }
            const level = Math.min(1, (speed / 220) ** 1.5);
            if (!wind) {
                wind = PLAYER.startBed('wind', { level, fadeMs: 55 });
            } else if (level !== windLevel) {
                wind.setLevel(level, 60);
            }
            windLevel = level;
        },
        /** 음악을 미리 풀어 둡니다. 못 받은 곡은 소리 없이 지나갑니다. */
        loadMusic: () =>
            Promise.all(
                Object.keys(MUSIC_SECONDS).map(async (name) => {
                    try {
                        MUSIC[name] = await decodeMusic(name);
                    } catch (error) {
                        console.warn('음악 없이 진행합니다', error);
                    }
                }),
            ),
        startMusic(name) {
            if (!MUSIC[name]) {
                return;
            }
            PLAYER.setBuffer(name, MUSIC[name]);
            const HANDLE = PLAYER.startBed(name, { level: 1, fadeMs: 0 });
            playing = HANDLE && { name, handle: HANDLE, startedAt: PLAYER.context.currentTime };
        },
        stopMusic(fadeMs) {
            playing?.handle.stop(fadeMs);
            playing = null;
        },
        /** 곡이 흐른 시간(초). 소리가 멈춰 있으면 null입니다. */
        musicTime(name) {
            const RUNNING = playing?.name === name && PLAYER.context.state === 'running';
            return RUNNING ? PLAYER.context.currentTime - playing.startedAt : null;
        },
        /** 탭이 보이지 않는 동안 음악도 멈춰 그림과 어긋나지 않게 합니다. */
        setHidden(hidden) {
            const CHANGE = hidden ? PLAYER.context?.suspend() : PLAYER.context?.resume();
            CHANGE?.catch((error) => console.warn('소리 상태를 바꾸지 못했습니다', error));
        },
        /** 첫 소리가 늦지 않도록 실제 클릭·키 입력 안에서 부릅니다. */
        unlock: () => PLAYER.unlock(),
        setMuted: (value) => PLAYER.setMuted(value),
        snapshot: () => PLAYER.snapshot(),
    };
}
