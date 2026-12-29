// Frame windows are in milliseconds. Damage is per impact, step is signed (negative retreats).
// A light attack links only after its active window has opened, even on the 50 ms simulation tick.
function move(name, durationMs, startMs, endMs, radius, halfAngle, cost, damage, step, hits = 1) {
    return Object.freeze({ name, durationMs, startMs, endMs, radius, halfAngle, cost, damage, step, hits });
}

// Link times start at the first simulation tick of this swing. Missing leaves a longer opening.
function light(name, duration, start, end, radius, arc, damage, step, linkMs, missMs, hits = 1) {
    return Object.freeze({ ...move(name, duration, start, end, radius, arc, 0, damage, step, hits), linkMs, missMs });
}
const circle = Math.PI;
const sword = {
    light: [
        light('가로베기', 250, 50, 150, 82, 1.15, 16, 20, 150, 200),
        light('되베기', 250, 50, 150, 86, 1.25, 17, 18, 150, 200),
        light('짧은 찌르기', 300, 100, 200, 99, 0.61, 19, 25, 150, 200),
        light('올려베기', 350, 100, 250, 87, 1.12, 25, 23, 200, 250),
    ],
    smash: [
        move('방패 치기', 350, 100, 200, 76, 0.94, 11, 43, 4),
        move('방패 돌진', 400, 100, 250, 83, 0.92, 14, 49, 77),
        move('후퇴 베기', 450, 100, 250, 109, 1.8, 15, 55, -55),
        move('방패 올리기', 400, 100, 250, 105, 1.21, 18, 53, 44),
        move('연속 베기', 850, 100, 700, 103, 1.42, 30, 53, 52, 3),
        move('파고들기', 400, 50, 250, 109, 0.77, 16, 68, 86),
        move('재진입 찌르기', 500, 100, 350, 117, 0.68, 19, 76, 122),
        move('방패 낙하', 300, 100, 300, 149, circle, 21, 98, 34),
    ],
};
const counter = move('방패 반격', 550, 50, 400, 118, 1.25, 14, 67, 52, 2);

const greatsword = {
    light: [
        light('대검 가로베기', 450, 150, 300, 121, 1.35, 30, 24, 250, 350),
        light('대검 사선베기', 450, 150, 300, 124, 1.45, 31, 25, 250, 350),
        light('대검 올려베기', 500, 150, 350, 126, 1.19, 34, 28, 300, 350),
        light('대검 세로베기', 550, 200, 400, 133, 0.96, 43, 32, 350, 400),
    ],
    smash: [
        move('세로 가르기', 650, 200, 400, 141, 0.8, 19, 77, 12),
        move('대검 찌르기', 550, 150, 350, 143, 0.57, 19, 69, 93),
        move('회전 베기', 700, 200, 500, 156, circle, 24, 91, 39),
        move('대검 솟구치기', 400, 150, 300, 135, 1.21, 22, 75, 54),
        move('전력 풀스윙', 950, 350, 700, 171, 2.48, 35, 171, 78),
        move('돌아베기', 550, 100, 350, 138, circle, 19, 88, 14),
        move('역회전 베기', 700, 150, 500, 159, circle, 24, 115, 38),
        move('수직 낙하', 350, 150, 300, 142, 1.45, 21, 136, 45),
    ],
};

const spear = {
    light: [
        light('창끝 찌르기', 300, 100, 200, 151, 0.42, 19, 6, 150, 200),
        light('상단 찌르기', 350, 100, 200, 157, 0.44, 22, 3, 200, 250),
        light('하단 찌르기', 350, 100, 200, 157, 0.45, 22, 6, 200, 250),
        light('깊게 찌르기', 400, 150, 250, 172, 0.53, 29, 19, 250, 300),
    ],
    smash: [
        move('후퇴 찌르기', 400, 100, 250, 168, 0.63, 13, 52, -42),
        move('일점 찌르기', 450, 100, 250, 193, 0.4, 16, 62, 19),
        move('반월 휘두르기', 550, 150, 400, 161, 1.69, 19, 74, 9),
        move('장대 도약', 400, 100, 300, 151, 0.92, 20, 65, 78),
        move('관통 쇄도', 800, 150, 600, 149, 0.54, 31, 152, 188),
        move('창대 밀기', 350, 50, 250, 132, 1.04, 13, 49, -58),
        move('후퇴 연계', 400, 50, 250, 155, 0.68, 14, 56, -66),
        move('사선 낙하', 350, 100, 300, 159, 1.04, 21, 121, 71),
    ],
};
const tipPierce = move('창끝 돌파', 500, 100, 350, 162, 0.66, 19, 135, 129);
const tipFlurry = move('창끝 삼연격', 650, 50, 500, 193, 0.69, 22, 55, 13, 3);

const staff = {
    light: [
        light('자루 치기', 250, 50, 150, 84, 1.34, 15, 14, 150, 200),
        light('창대 반격', 250, 50, 150, 86, 1.55, 16, 17, 150, 200),
        light('자루 돌리기', 250, 50, 150, 92, 1.72, 17, 18, 150, 200),
        light('옆구리 치기', 300, 100, 200, 96, 1.15, 24, 22, 200, 250),
    ],
    smash: [
        move('턱 올리기', 350, 50, 200, 86, 0.99, 11, 36, 15),
        move('몸통 치기', 350, 50, 200, 90, 1.36, 13, 43, 30),
        move('발목 쓸기', 400, 100, 300, 105, 2.17, 16, 52, 20),
        move('창대 올리기', 350, 100, 250, 94, 1.31, 17, 58, 37),
        move('삼연속 휩쓸기', 800, 50, 700, 112, 1.72, 29, 45, 53, 4),
        move('뒤끝 치기', 350, 50, 250, 95, 1.48, 13, 57, 21),
        move('창대 회전', 450, 100, 350, 123, circle, 18, 72, 16),
        move('수직 꽂기', 300, 100, 300, 113, 1.85, 21, 110, 18),
    ],
};

const axe = {
    light: [
        light('오른 찍기', 350, 100, 200, 95, 1.19, 22, 28, 200, 250),
        light('왼 찍기', 350, 100, 250, 98, 1.31, 23, 24, 200, 250),
        light('교차 베기', 400, 100, 250, 106, 1.53, 24, 27, 200, 300),
        light('쪼개기', 450, 150, 300, 102, 1.12, 31, 29, 250, 350),
    ],
    smash: [
        move('어깨 찍기', 550, 150, 300, 96, 0.85, 16, 59, 6),
        move('사선 찍기', 500, 100, 300, 109, 1.05, 17, 59, 64),
        move('허리 베기', 550, 150, 350, 126, 2.39, 20, 69, 42),
        move('회전 올리기', 400, 100, 300, 114, 1.68, 21, 71, 50),
        move('삼중 쪼개기', 1000, 150, 800, 132, 1.84, 32, 68, 87, 3),
        move('되찍기', 450, 100, 250, 114, 1.17, 16, 78, 33),
        move('회전 휩쓸기', 550, 100, 400, 137, circle, 19, 94, 81),
        move('공중 쪼개기', 350, 150, 300, 134, 1.63, 21, 126, 49),
    ],
};
function quicken(attack) {
    const faster = (ms) => Math.max(50, Math.round((ms * 0.76) / 50) * 50);
    return Object.freeze({
        ...attack,
        durationMs: faster(attack.durationMs),
        startMs: faster(attack.startMs),
        endMs: faster(attack.endMs),
        ...(attack.linkMs ? { linkMs: faster(attack.linkMs), missMs: faster(attack.missMs) } : {}),
    });
}
const frenzy = { light: axe.light.map(quicken), smash: axe.smash.map(quicken) };

const hammer = {
    light: [
        light('자루 두드리기', 400, 150, 250, 86, 0.98, 21, 18, 200, 300),
        light('옆 두드리기', 400, 150, 300, 92, 1.13, 24, 19, 250, 300),
        light('망치 올리기', 450, 150, 300, 97, 1.2, 27, 22, 250, 350),
        light('망치 찍기', 500, 200, 350, 103, 0.89, 36, 24, 300, 400),
    ],
    smash: [
        move('짧은 내리치기', 550, 150, 350, 101, 0.91, 15, 53, 15),
        move('옆구리 강타', 550, 150, 350, 115, 1.36, 18, 55, 40),
        move('다리 쓸기', 600, 150, 400, 122, 1.95, 20, 73, 22),
        move('퍼올리기', 450, 150, 300, 113, 1.11, 22, 66, 43),
        move('연속 지진', 1100, 150, 900, 141, circle, 36, 72, 19, 3),
        move('망치 어퍼컷', 550, 100, 350, 111, 1.17, 18, 77, 42),
        move('수평 강타', 650, 150, 450, 141, 2.65, 20, 87, 32),
        move('낙하 충격파', 350, 150, 300, 168, circle, 21, 116, 30),
    ],
};
const rebound = move('반동 찍기', 400, 50, 200, 112, 0.8, 12, 55, 23);
const doubleTap = move('이중 찍기', 600, 100, 500, 122, 0.97, 19, 54, 45, 2);
const groundPulse = move('지면 강타', 700, 150, 450, 159, circle, 22, 119, 28);
const fists = {
    light: [
        light('잽', 200, 50, 100, 49, 0.55, 8, 14, 100, 150),
        light('스트레이트', 200, 50, 150, 54, 0.5, 11, 16, 100, 150),
        light('훅', 250, 100, 150, 51, 1.05, 16, 15, 150, 200),
        light('연타', 350, 50, 250, 54, 0.7, 14, 22, 250, 300, 2),
    ],
    smash: [
        move('어퍼컷', 350, 100, 200, 57, 0.78, 12, 27, 18),
        move('파고들어 올리기', 350, 100, 250, 60, 0.73, 14, 32, 37),
        move('바디 블로', 400, 100, 250, 54, 0.85, 16, 36, 21),
        move('솟구치는 주먹', 400, 100, 300, 58, 0.8, 18, 40, 32),
        move('결정타', 500, 150, 350, 60, 0.88, 28, 86, 34),
        move('돌려치기', 350, 100, 250, 54, 1.1, 14, 33, 17),
        move('턱 올리기', 400, 100, 250, 57, 0.8, 16, 39, 26),
        move('두 주먹 내려찍기', 350, 100, 300, 62, circle, 21, 54, 18),
    ],
};
const arsenal = [sword, greatsword, spear, axe, hammer, fists];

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
