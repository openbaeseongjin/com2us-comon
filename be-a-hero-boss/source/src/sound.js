// 전투 이벤트의 효과음입니다. 음높이·길이·크기는 원본 Unity 판의 합성음과 같습니다.
import { AudioPlayer } from '../vendor/gamekit/audio.js';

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

function soundOf(event) {
    if (event.type === 'warning') {
        return event.parryable ? 'yellow' : 'red';
    }
    if ((event.type === 'swing' || event.type === 'hit') && event.heavy) {
        return `${event.type}Heavy`;
    }
    return event.type;
}

export function createSound({ muted }) {
    const PLAYER = new AudioPlayer({
        volume: 1,
        headroom: 1,
        maxVoices: 16,
        compressor: { threshold: -6, knee: 6, ratio: 4 },
        synthesis: { attackMs: 12, minGain: 0.003 },
        sounds: Object.fromEntries(
            Object.entries(RECIPES).map(([name, layers]) => [name, { category: 'sfx', layers }]),
        ),
    });
    PLAYER.setMuted(muted);
    return {
        handle(event) {
            const NAME = soundOf(event);
            if (Object.hasOwn(RECIPES, NAME)) {
                PLAYER.play(NAME);
            }
        },
        /** 첫 소리가 늦지 않도록 실제 클릭·키 입력 안에서 부릅니다. */
        unlock: () => PLAYER.unlock(),
        setMuted: (value) => PLAYER.setMuted(value),
        snapshot: () => PLAYER.snapshot(),
    };
}
