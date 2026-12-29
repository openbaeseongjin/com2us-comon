// Frame windows are in milliseconds. Damage is per impact, step is signed (negative retreats).
// A light attack links only after its active window has opened, even on the 50 ms simulation tick.
function move(name, durationMs, startMs, endMs, radius, halfAngle, cost, damage, step, hits = 1) {
    return Object.freeze({ name, durationMs, startMs, endMs, radius, halfAngle, cost, damage, step, hits });
}

const circle = Math.PI;
const sword = {
    light: [
        move('가로베기', 245, 50, 155, 82, 1.15, 0, 16, 20),
        move('되베기', 250, 50, 170, 86, 1.25, 0, 17, 18),
        move('짧은 찌르기', 275, 65, 185, 99, 0.61, 0, 19, 25),
        move('올려베기', 310, 85, 210, 87, 1.12, 0, 24, 23),
    ],
    smash: [
        move('방패 치기', 360, 90, 215, 76, 0.94, 12, 39, 4),
        move('방패 돌진', 390, 85, 250, 83, 0.92, 14, 46, 77),
        move('후퇴 베기', 435, 55, 245, 109, 1.8, 16, 51, -68),
        move('방패 올리기', 380, 95, 265, 105, 1.21, 18, 53, 44),
        move('연속 베기', 830, 95, 680, 103, 1.42, 30, 53, 52, 3),
        move('파고들기', 395, 55, 265, 109, 0.77, 16, 68, 86),
        move('재진입 찌르기', 485, 120, 365, 117, 0.68, 19, 76, 122),
        move('방패 낙하', 320, 110, 295, 149, circle, 21, 98, 34),
    ],
};
const counter = move('방패 반격', 535, 50, 390, 118, 1.25, 14, 67, 52, 2);

const greatsword = {
    light: [
        move('대검 가로베기', 410, 105, 290, 121, 1.35, 0, 27, 26),
        move('대검 사선베기', 435, 115, 300, 124, 1.45, 0, 29, 26),
        move('대검 올려베기', 445, 125, 325, 126, 1.19, 0, 30, 28),
        move('대검 세로베기', 495, 145, 350, 133, 0.96, 0, 37, 32),
    ],
    smash: [
        move('세로 가르기', 620, 165, 380, 141, 0.8, 18, 77, 12),
        move('대검 찌르기', 505, 105, 325, 143, 0.57, 19, 70, 93),
        move('회전 베기', 670, 170, 490, 156, circle, 24, 90, 39),
        move('대검 솟구치기', 415, 130, 310, 135, 1.21, 22, 75, 54),
        move('전력 풀스윙', 925, 345, 680, 171, 2.48, 35, 171, 78),
        move('돌아베기', 545, 100, 355, 138, circle, 19, 88, 14),
        move('역회전 베기', 710, 165, 510, 159, circle, 24, 115, 38),
        move('수직 낙하', 350, 135, 315, 142, 1.45, 21, 136, 45),
    ],
};

const spear = {
    light: [
        move('창끝 찌르기', 310, 70, 190, 151, 0.42, 0, 19, 6),
        move('상단 찌르기', 320, 80, 195, 157, 0.44, 0, 19, 3),
        move('하단 찌르기', 310, 75, 195, 157, 0.45, 0, 20, 6),
        move('깊게 찌르기', 360, 105, 240, 172, 0.53, 0, 26, 19),
    ],
    smash: [
        move('후퇴 찌르기', 430, 70, 270, 168, 0.63, 15, 46, -59),
        move('일점 찌르기', 435, 95, 255, 193, 0.4, 16, 58, 19),
        move('반월 휘두르기', 555, 120, 390, 161, 1.69, 20, 64, 9),
        move('장대 도약', 405, 100, 310, 151, 0.92, 20, 65, 78),
        move('관통 쇄도', 780, 150, 590, 149, 0.54, 31, 152, 188),
        move('창대 밀기', 370, 65, 235, 132, 1.04, 13, 49, -58),
        move('후퇴 연계', 395, 65, 260, 155, 0.68, 14, 56, -66),
        move('사선 낙하', 340, 120, 300, 159, 1.04, 21, 121, 71),
    ],
};
const tipPierce = move('창끝 돌파', 485, 80, 370, 162, 0.66, 19, 108, 129);
const tipFlurry = move('창끝 삼연격', 645, 55, 510, 193, 0.69, 22, 40, 13, 3);

const staff = {
    light: [
        move('자루 치기', 225, 45, 145, 84, 1.34, 0, 15, 14),
        move('창대 반격', 230, 50, 155, 86, 1.55, 0, 16, 17),
        move('자루 돌리기', 245, 65, 160, 92, 1.72, 0, 17, 18),
        move('옆구리 치기', 285, 70, 180, 96, 1.15, 0, 21, 22),
    ],
    smash: [
        move('턱 올리기', 335, 65, 205, 86, 0.99, 11, 36, 15),
        move('몸통 치기', 340, 55, 205, 90, 1.36, 13, 43, 30),
        move('발목 쓸기', 410, 85, 280, 105, 2.17, 16, 52, 20),
        move('창대 올리기', 360, 85, 250, 94, 1.31, 17, 58, 37),
        move('삼연속 휩쓸기', 810, 70, 680, 112, 1.72, 29, 37, 53, 4),
        move('뒤끝 치기', 330, 55, 225, 95, 1.48, 13, 57, 21),
        move('창대 회전', 455, 85, 325, 123, circle, 18, 72, 16),
        move('수직 꽂기', 320, 100, 280, 113, 1.85, 21, 110, 18),
    ],
};

const axe = {
    light: [
        move('오른 찍기', 335, 85, 220, 95, 1.19, 0, 22, 28),
        move('왼 찍기', 355, 90, 230, 98, 1.31, 0, 23, 24),
        move('교차 베기', 375, 100, 245, 106, 1.53, 0, 24, 27),
        move('쪼개기', 395, 120, 270, 102, 1.12, 0, 30, 29),
    ],
    smash: [
        move('어깨 찍기', 530, 140, 305, 96, 0.85, 15, 62, 6),
        move('사선 찍기', 470, 100, 290, 109, 1.05, 16, 62, 64),
        move('허리 베기', 545, 120, 365, 126, 2.39, 19, 72, 42),
        move('회전 올리기', 405, 100, 290, 114, 1.68, 21, 71, 50),
        move('삼중 쪼개기', 980, 140, 800, 132, 1.84, 32, 65, 87, 3),
        move('되찍기', 430, 85, 270, 114, 1.17, 16, 78, 33),
        move('회전 휩쓸기', 550, 95, 395, 137, circle, 19, 94, 81),
        move('공중 쪼개기', 355, 135, 320, 134, 1.63, 21, 126, 49),
    ],
};
function quicken(attack) {
    const faster = (ms) => Math.round(ms * 0.76);
    return Object.freeze({
        ...attack,
        durationMs: faster(attack.durationMs),
        startMs: faster(attack.startMs),
        endMs: faster(attack.endMs),
    });
}
const frenzy = { light: axe.light.map(quicken), smash: axe.smash.map(quicken) };

const hammer = {
    light: [
        move('자루 두드리기', 375, 100, 250, 86, 0.98, 0, 15, 18),
        move('옆 두드리기', 390, 110, 265, 92, 1.13, 0, 17, 19),
        move('망치 올리기', 420, 125, 290, 97, 1.2, 0, 19, 22),
        move('망치 찍기', 470, 140, 335, 103, 0.89, 0, 27, 24),
    ],
    smash: [
        move('짧은 내리치기', 535, 150, 340, 101, 0.91, 15, 48, 15),
        move('옆구리 강타', 520, 135, 325, 115, 1.36, 18, 49, 40),
        move('다리 쓸기', 615, 160, 405, 122, 1.95, 22, 63, 22),
        move('퍼올리기', 425, 135, 315, 113, 1.11, 22, 66, 43),
        move('연속 지진', 1095, 170, 920, 141, circle, 36, 65, 19, 3),
        move('망치 어퍼컷', 560, 120, 360, 111, 1.17, 18, 77, 42),
        move('수평 강타', 650, 140, 455, 141, 2.65, 20, 87, 32),
        move('낙하 충격파', 360, 150, 320, 168, circle, 21, 116, 30),
    ],
};
const rebound = move('반동 찍기', 395, 45, 205, 112, 0.8, 12, 41, 23);
const doubleTap = move('이중 찍기', 610, 75, 495, 122, 0.97, 19, 54, 45, 2);
const groundPulse = move('지면 강타', 675, 125, 440, 159, circle, 22, 119, 28);
const arsenal = [sword, greatsword, spear, axe, hammer];

// Capture the returned profile when an attack begins. Stance or meter changes apply to the next swing.
export function weaponAttack(hero, heavy, index) {
    const type = hero.weapon ?? 0;
    let profile = arsenal[type] ?? sword;
    if (type === 2 && hero.shortGrip) {
        profile = staff;
    }
    if (type === 3 && hero.berserkMs > 0) {
        profile = frenzy;
    }
    if (!heavy) {
        return profile.light[index - 1] ?? profile.light[0];
    }

    const attack = profile.smash[index] ?? profile.smash[0];
    if (type === 0 && hero.special === 1) {
        return counter;
    }
    if (type === 1 && index <= 4 && hero.chargeMs > 0) {
        const power = Math.min(1, hero.chargeMs / 750);
        return { ...attack, damage: Math.round(attack.damage * (1 + 0.85 * power)) };
    }
    if (type === 2 && !hero.shortGrip && hero.special === 3) {
        if (index === 5) {
            return tipPierce;
        }
        if (index === 6) {
            return tipFlurry;
        }
    }
    if (type === 4) {
        if (hero.special === 2) {
            return rebound;
        }
        if (hero.special === 4 && index === 5) {
            return doubleTap;
        }
        if (hero.special === 4 && index === 6) {
            return groundPulse;
        }
    }
    return attack;
}
