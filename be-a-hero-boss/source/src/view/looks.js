// 장면마다의 빛, 안개, 카메라 범위입니다. 색은 화면에 보이는 값(sRGB), 각도는 Unity 판의 [pitch, yaw](도)입니다.

/** 가까이 다가가는 영상 장면의 카메라 범위 */
const FILM_LENS = { near: 0.15, far: 130 };
/** 그림자를 그리는 범위(m). 화면에 보이는 곳만 덮어 또렷하게 합니다. */
const WIDE_SHADOW = { reach: 26, strength: 0.85 };

/**
 * @typedef {object} Look
 * @property {{ color: number[], power: number, angles: number[] }} sun
 * @property {{ color: number[], power: number, angles: number[] }} rim
 * @property {number[]} sky
 * @property {number[]} equator
 * @property {number[]} ground
 * @property {{ color: number[], near: number, far: number }} fog
 * @property {{ near: number, far: number }} lens
 * @property {{ reach: number, strength: number }} shadow
 * @property {number} saturation
 */

/** @returns {Look} */
const look = (sun, rim, [sky, equator, ground], fog, options) => ({
    sun,
    rim,
    sky,
    equator,
    ground,
    fog,
    lens: { near: 0.5, far: 80 },
    shadow: { reach: 15, strength: 0.85 },
    saturation: 1.04,
    ...options,
});
const light = (color, power, angles) => ({ color, power, angles });
const mist = (color, near, far) => ({ color, near, far });

const NIGHT_AIR = [
    [0.36, 0.43, 0.46],
    [0.25, 0.28, 0.25],
    [0.12, 0.12, 0.1],
];

export const BATTLE = look(
    light([0.74, 0.84, 1], 1.75, [48, -38]),
    light([1, 0.72, 0.46], 0.55, [28, 150]),
    NIGHT_AIR,
    mist([0.075, 0.1, 0.095], 27, 62),
    { lens: FILM_LENS, shadow: { reach: 22, strength: 0.85 } },
);

export const VILLAGE = look(
    light([1, 0.86, 0.68], 1.9, [43, 38]),
    light([0.6, 0.74, 0.9], 0.55, [28, 150]),
    [
        [0.45, 0.49, 0.48],
        [0.33, 0.34, 0.29],
        [0.17, 0.16, 0.12],
    ],
    mist([0.2, 0.225, 0.19], 20, 46),
    { shadow: { reach: 20, strength: 0.72 }, saturation: 0.91 },
);

export const DUSK = look(
    light([1, 0.8, 0.56], 2.1, [34, 42]),
    light([0.6, 0.72, 0.9], 0.55, [28, 200]),
    [
        [0.46, 0.47, 0.45],
        [0.36, 0.33, 0.28],
        [0.17, 0.15, 0.12],
    ],
    mist([0.42, 0.33, 0.24], 18, 58),
    { lens: FILM_LENS, shadow: WIDE_SHADOW },
);

export const SIEGE = look(
    light([1, 0.42, 0.22], 0.75, [26, 165]),
    light([0.5, 0.55, 0.85], 0.6, [40, -30]),
    [
        [0.2, 0.16, 0.2],
        [0.22, 0.12, 0.1],
        [0.12, 0.06, 0.04],
    ],
    mist([0.2, 0.06, 0.035], 9, 38),
    { lens: FILM_LENS, shadow: { reach: 18, strength: 0.85 } },
);

export const MARCH = look(
    light([1, 0.62, 0.42], 1.8, [17, 158]),
    light([0.6, 0.68, 0.9], 0.85, [38, 18]),
    [
        [0.32, 0.29, 0.32],
        [0.28, 0.19, 0.17],
        [0.14, 0.1, 0.08],
    ],
    mist([0.33, 0.14, 0.08], 14, 78),
    { lens: FILM_LENS, shadow: WIDE_SHADOW },
);

export const MOURNING = look(
    light([0.66, 0.8, 1], 1.5, [24, 150]),
    light([0.7, 0.76, 0.9], 0.55, [42, 20]),
    [
        [0.32, 0.38, 0.44],
        [0.22, 0.26, 0.29],
        [0.1, 0.11, 0.12],
    ],
    mist([0.17, 0.22, 0.26], 12, 62),
    { lens: FILM_LENS, shadow: WIDE_SHADOW },
);

export const GARDEN = look(
    light([0.74, 0.84, 1], 1.75, [48, -38]),
    light([1, 0.72, 0.46], 0.7, [28, 150]),
    NIGHT_AIR,
    mist([0.075, 0.1, 0.095], 12, 38),
    { lens: FILM_LENS },
);

export const DAWN = look(
    light([1, 0.77, 0.5], 1.9, [21, 152]),
    light([0.66, 0.76, 0.95], 0.95, [36, 18]),
    [
        [0.4, 0.42, 0.47],
        [0.33, 0.29, 0.26],
        [0.14, 0.12, 0.1],
    ],
    mist([0.4, 0.31, 0.22], 14, 74),
    { lens: FILM_LENS, shadow: { reach: 18, strength: 0.85 } },
);

export const MORNING = look(
    light([1, 0.88, 0.7], 2.2, [40, 34]),
    light([0.6, 0.72, 0.9], 0.55, [28, 200]),
    [
        [0.48, 0.51, 0.52],
        [0.38, 0.36, 0.31],
        [0.18, 0.16, 0.12],
    ],
    mist([0.5, 0.46, 0.36], 20, 60),
    { lens: FILM_LENS },
);

export const OVERWORLD = look(
    light([1, 0.89, 0.74], 1.65, [42, 38]),
    light([0.65, 0.79, 1], 0.62, [30, 155]),
    [
        [0.48, 0.54, 0.61],
        [0.38, 0.41, 0.36],
        [0.22, 0.2, 0.16],
    ],
    mist([0.75, 0.82, 0.88], 54, 495),
    { lens: { near: 0.09, far: 2300 }, shadow: { reach: 19, strength: 0.8 } },
);
