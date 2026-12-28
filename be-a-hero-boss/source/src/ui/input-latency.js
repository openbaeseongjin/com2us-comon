import { STEP_MS } from '../sim/frame.js';

const names = {
    attackPressed: '평타',
    heavyPressed: '스매시',
    parryPressed: '패링',
    dodge: '구르기',
    jump: '점프',
    move: '이동 시작',
};
const matches = {
    attackPressed: /^(light|air)/,
    heavyPressed: /^(smash|air)/,
    parryPressed: /^parry$/,
    dodge: /^roll$/,
    jump: /^takeoff$/,
};
const capacity = 120;
const timeoutMs = 1000;
const trackedJoints = ['armR', 'legR', 'torso', 'weapon'];
const round = (n) => Math.round(n * 10) / 10;
const now = () => performance.timeOrigin + performance.now();

function summary(records) {
    const times = records
        .filter((r) => r.status === 'rendered')
        .map((r) => r.totalMs)
        .sort((a, b) => a - b);
    const percentile = (p) => times[Math.ceil(times.length * p) - 1] ?? null;
    return {
        inputs: records.length,
        rendered: times.length,
        unconfirmed: records.filter((r) => r.status === 'unconfirmed').length,
        medianMs: percentile(0.5),
        p95Ms: percentile(0.95),
    };
}

// 같은 입력이 판정에 쓰이고, 해당 자세 또는 보간된 이동이 그려진 첫 프레임만 기록한다.
export class InputLatency {
    #serial = 0;
    #records = [];
    #pending = new Map();
    #moving = false;
    #eventMs = 0;
    #stickMs = 0;
    #panel = document.createElement('aside');
    #table = document.createElement('table');
    #pose = new Float64Array(trackedJoints.length * 4);

    constructor() {
        this.#panel.id = 'latency';
        document.body.append(this.#panel);
        const result = document.querySelector('#hud .result');
        result.classList.add('measuring');
        result.querySelector('.body').after(this.#table);
        const remember = (e) => {
            this.#eventMs = e.timeStamp;
        };
        window.addEventListener('keydown', remember, true);
        window.addEventListener('keyup', remember, true);
        window.addEventListener('pointerdown', remember, true);
        window.addEventListener('keydown', (e) => {
            if (e.code === 'Backspace' && !e.repeat) {
                e.preventDefault();
                this.#records = [];
                this.#pending.clear();
                this.#draw();
                this.#report();
            }
        });
        this.#draw();
        this.#report();
    }

    stick(timeMs) {
        this.#stickMs = timeMs;
    }

    begin(value) {
        const moving = Boolean(value.moveX || value.moveY);
        const start = moving && !this.#moving;
        this.#moving = moving;
        const key = Object.keys(names).find((k) => value[k]) ?? (start ? 'move' : null);
        if (!key) {
            return undefined;
        }
        const inputMs = performance.timeOrigin + (key === 'move' && value.aimBoss ? this.#stickMs : this.#eventMs);
        const row = { id: ++this.#serial, key, action: names[key], moving, inputMs, status: 'pending' };
        this.#records.push(row);
        this.#pending.set(row.id, row);
        if (this.#records.length > capacity) {
            this.#pending.delete(this.#records.shift().id);
        }
        return { key, id: row.id };
    }

    finish() {
        for (const row of this.#pending.values()) {
            row.status = 'unconfirmed';
        }
        this.#pending.clear();
        this.#moving = false;
        this.#draw();
        this.#report();
    }

    // 카메라와 루트 이동을 빼고 직전 제출 프레임과 로컬 관절 회전을 비교한다.
    #poseChanged(rig) {
        let changed = false;
        for (const [i, name] of trackedJoints.entries()) {
            const q = rig.joints[name].quaternion;
            const j = i * 4;
            const dot =
                this.#pose[j] * q.x + this.#pose[j + 1] * q.y + this.#pose[j + 2] * q.z + this.#pose[j + 3] * q.w;
            changed ||= 1 - Math.abs(dot) > 1e-6;
            q.toArray(this.#pose, j);
        }
        return changed;
    }

    // stage.render()가 반환된 직후. GPU 완료나 디스플레이 표시 시각은 포함하지 않는다.
    rendered(battle) {
        const at = now();
        const changedPose = this.#poseChanged(battle.scene.stage.hero.rig);
        if (!this.#pending.size) {
            return;
        }
        const view = battle.view,
            hero = view.hero,
            motion = battle.scene.motion.hero;
        const poseId = motion.alpha > 0.001 ? motion.inputId : motion.previousId;
        let changed = false;
        for (const [id, row] of this.#pending) {
            const moving = row.key === 'move';
            const accepted = moving ? view.moveId === id : view.actionId === id;
            const total = at - row.inputMs;
            if (accepted) {
                const decision = moving ? view.moveAt : view.actionAt;
                row.decisionMs = round(decision - row.inputMs);
                const shown = moving
                    ? battle.displayMs > view.moveTick - STEP_MS &&
                      Math.hypot(hero.x - view.moveX, hero.y - view.moveY) > 0.01
                    : changedPose && poseId === id && matches[row.key].test(motion.action);
                if (shown && total <= timeoutMs && !hero.reaction && view.state === 'playing') {
                    row.status = 'rendered';
                    row.totalMs = round(total);
                    row.renderMs = round(at - decision);
                    row.motion = motion.action;
                }
            }
            if (row.status === 'pending' && total < timeoutMs) {
                continue;
            }
            if (row.status === 'pending') {
                row.status = 'unconfirmed';
            }
            this.#pending.delete(id);
            changed = true;
        }
        if (changed) {
            this.#draw();
        }
    }

    snapshot() {
        return {
            ...summary(this.#records),
            actions: Object.fromEntries(
                Object.keys(names).map((k) => [names[k], summary(this.#records.filter((r) => r.key === k))]),
            ),
            samples: structuredClone(this.#records),
        };
    }

    #report() {
        this.#table.replaceChildren();
        const add = (...cells) => {
            const row = this.#table.insertRow();
            for (const value of cells) {
                row.insertCell().textContent = value;
            }
        };
        add('입력', '확인 / 전체', '중앙값', 'P95');
        for (const [key, label] of Object.entries(names)) {
            const rows = this.#records.filter((r) => r.key === key);
            const groups = key === 'attackPressed' || key === 'heavyPressed' ? [false, true] : [null];
            for (const moving of groups) {
                const s = summary(rows.filter((r) => moving === null || r.moving === moving));
                if (s.inputs) {
                    add(
                        label + (moving === null ? '' : moving ? ' · 이동' : ' · 정지'),
                        s.rendered + ' / ' + s.inputs,
                        s.medianMs ?? '—',
                        s.p95Ms ?? '—',
                    );
                }
            }
        }
        if (!this.#records.length) {
            add('입력 대기', '0 / 0', '—', '—');
        }
    }

    #draw() {
        const rows = this.#records,
            all = summary(rows);
        const latest = rows.findLast((r) => r.status !== 'pending');
        const label = latest
            ? latest.action + (latest.moving && latest.key !== 'move' ? ' · 이동 중' : '')
            : '입력 대기';
        const ok = latest?.status === 'rendered';
        const brief = [
            '입력 측정　·　' + label,
            ok ? latest.totalMs + ' ms' : latest ? '반응 미확인' : '— ms',
            ok ? '판정 ' + latest.decisionMs + ' + 화면 ' + latest.renderMs : '입력 → 첫 반응 프레임',
        ].join('\n');
        const detail = document.createElement('span');
        detail.textContent = [
            '',
            '중앙 ' + (all.medianMs ?? '—') + '　P95 ' + (all.p95Ms ?? '—'),
            '확인 ' + all.rendered + '　미확인 ' + all.unconfirmed,
            '일시정지 · 상세 보기',
        ].join('\n');
        this.#panel.replaceChildren(brief, detail);
    }
}
