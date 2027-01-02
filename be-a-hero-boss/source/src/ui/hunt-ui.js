import { Arsenal } from './arsenal.js';
import { seatColors } from './rival-labels.js';
import { UNARMED } from '../sim/gear.js';
import { HUNT_TYPES } from '../sim/hunt.js';
import { REGIONS, fieldLayout, castleGate, villageGate, atCastle, toMetres, hasLine } from '../sim/world-map.js';
const TAG_HEIGHT = { wolf: 1.92, challenger: 2.22, ember: 2.65 };
const clamp = (value) => Math.max(0, Math.min(1, value));
function text(element, value) {
    if (element.textContent !== String(value)) {
        element.textContent = value;
    }
}
export function dot(ctx, pos, radius, color, shape = 'circle') {
    ctx.save();
    // Project positions, keeping marker sizes readable regardless of field dimensions.
    ctx.translate(pos.x, pos.y);
    ctx.fillStyle = color;
    ctx.strokeStyle = '#151510';
    ctx.lineWidth = 3;
    ctx.beginPath();
    if (shape === 'circle') {
        ctx.arc(0, 0, radius, 0, 2 * Math.PI);
    } else if (shape === 'hero') {
        ctx.rotate(pos.angle);
        ctx.moveTo(radius, 0);
        ctx.lineTo(-radius * 0.75, -radius * 0.73);
        ctx.lineTo(-radius * 0.4, 0);
        ctx.lineTo(-radius * 0.75, radius * 0.73);
    } else if (shape === 'gate') {
        ctx.moveTo(-radius, 0);
        ctx.lineTo(0, -radius);
        ctx.lineTo(radius, 0);
        ctx.lineTo(radius * 0.7, 0);
        ctx.lineTo(radius * 0.7, radius * 0.7);
        ctx.lineTo(-radius * 0.7, radius * 0.7);
        ctx.lineTo(-radius * 0.7, 0);
    } else {
        ctx.rotate(Math.PI / 4);
        ctx.rect(-radius / 2, -radius / 2, radius, radius);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.restore();
}
function paintTerrain(canvas, seed) {
    const ctx = canvas.getContext('2d');
    const w = fieldLayout(seed).terrain;
    canvas.width = canvas.height = 1024;
    const img = ctx.createImageData(1024, 1024);
    for (let j = 0; j < 1024; j++) {
        for (let i = 0; i < 1024; i++) {
            const k = j * 1025 + i,
                off = (j * 1024 + i) * 4;
            const water = w.wet[k] > 0.5 || w.H[k] <= 0;
            const light = clamp(0.6 + 0.064 * (w.H[k + 1] + w.H[k + 1025] - 2 * w.H[k]));
            const ash = w.eco.basalt[k],
                rock = w.eco.rock[k],
                tree = w.eco.forest[k];
            img.data[off] = water ? 42 : (145 + rock * 35 - 75 * tree) * light;
            img.data[off + 1] = water ? 123 : (171 - 59 * tree - 22 * rock - 80 * ash) * light;
            img.data[off + 2] = water ? 146 : (92 + 52 * rock + 44 * ash) * light;
            img.data[off + 3] = 255;
        }
    }
    ctx.putImageData(img, 0, 0);
    for (const [i, path] of w.journey.paths.entries()) {
        ctx.beginPath();
        for (const t of path) {
            ctx.lineTo(512 + t.x / 4, 512 + t.z / 4);
        }
        ctx.strokeStyle = i ? '#ecc782' : '#fff0b9';
        ctx.lineWidth = 1.7;
        ctx.stroke();
    }
}
function fill(bar, value) {
    bar.style.setProperty('--value', clamp(value).toFixed(3));
}
export class HuntUI {
    #tags = new Map();
    #static = document.createElement('canvas');
    #seed;
    #tick = -1;
    constructor(onAction) {
        const el = (this.root = document.createElement('div'));
        el.id = 'hunt-ui';
        el.className = 'screen';
        el.hidden = true;
        el.dataset.gamekitUi = '';
        el.innerHTML = `
        <div class="hunt-labels"></div>
        <div class="hunt-map">
          <canvas width="448" height="320" aria-label="사냥터 지도. 주황색 마름모는 마왕성, 금색 집은 마을 문, 붉은 점은 몬스터, 하늘색 화살표는 내 위치"></canvas>
          <div class="hunt-home"></div>
        </div>
        <section class="hunt-profile">
          <header><strong></strong><b></b></header>
          <div class="hunt-line"><span>체력</span><div class="bar"></div><b></b></div>
          <div class="hunt-line"><span>기력</span><div class="bar"></div><b></b></div>
          <div class="hunt-bag"><span title="잿빛 송곳니">송곳니 <b></b></span><span title="부서진 검 조각">검 조각 <b></b></span><span title="잉걸 심장">심장 <b></b></span></div>
          <span class="hunt-power"></span>
        </section>
        <button type="button" class="hunt-view" data-command="replay"><kbd>V</kbd> 사냥감 보기</button>`;
        document.body.append(el);
        this.map = el.querySelector('canvas');
        this.#static.width = this.map.width;
        this.#static.height = this.map.height;
        this.labels = el.querySelector('.hunt-labels');
        this.home = el.querySelector('.hunt-home');
        this.title = el.querySelector('header strong');
        this.level = el.querySelector('header b');
        this.stats = [...el.querySelectorAll('.hunt-line b')];
        this.gauges = [...el.querySelectorAll('.bar')];
        this.bag = [...el.querySelectorAll('.hunt-bag b')];
        this.power = el.querySelector('.hunt-power');
        const combo = document.createElement('p');
        combo.dataset.part = 'combo';
        this.arsenal = new Arsenal({
            fight: el,
            combo,
            variant: document.createElement('span'),
            camera: document.createElement('span'),
        });
        el.addEventListener('click', (event) => {
            const button = event.target.closest('[data-command]');
            if (!button) {
                return;
            }
            button.blur();
            onAction(button.dataset.command);
        });
    }
    enter() {
        this.root.hidden = false;
        this.#tick = -1;
        this.arsenal.current = -1;
    }
    exit() {
        this.root.hidden = true;
        this.labels.replaceChildren();
        this.#tags.clear();
    }
    dispose() {
        this.exit();
        this.root.remove();
    }
    #drawMap({ hunt, players }, hero, id) {
        if (this.#seed !== hunt.seed) {
            this.#seed = hunt.seed;
            paintTerrain(this.#static, hunt.seed);
        }
        const ctx = this.map.getContext('2d');
        const focus = toMetres(hero.x, hero.y);
        const x = this.map.width / 2,
            y = this.map.height / 2;
        ctx.fillStyle = '#193d51';
        ctx.fillRect(0, 0, 2 * x, 2 * y);
        ctx.drawImage(
            this.#static,
            512 + focus.x / 4 - x / 8,
            512 + focus.z / 4 - y / 8,
            x / 4,
            y / 4,
            0,
            0,
            2 * x,
            2 * y,
        );
        const project = (p) => ({ x: x + (p.x - hero.x) / 20, y: y + (p.y - hero.y) / 20 });
        for (const [gate, color, symbol] of [
            [villageGate(hunt.seed), '#ffdb8b', 'gate'],
            [castleGate(hunt.seed), '#ff7641', 'drop'],
        ]) {
            const pt = project(gate);
            const scale = Math.max(1, Math.abs(pt.x - x) / (x - 18), Math.abs(pt.y - y) / (y - 18));
            pt.x = x + (pt.x - x) / scale;
            pt.y = y + (pt.y - y) / scale;
            dot(ctx, pt, 19, color, symbol);
        }
        for (const m of hunt.monsters) {
            if (m.hp > 0) {
                dot(ctx, project(m), m.state === 'windup' ? 9 : 6, m.state === 'windup' ? '#fff4a7' : '#ff7764');
            }
        }
        for (const drop of hunt.drops) {
            dot(ctx, project(drop), 9, '#c5f097', 'drop');
        }
        for (const [seat, p] of players.entries()) {
            if (p.place === 'field' && p.id !== id) {
                dot(ctx, project(p.battle.hero), 9, seatColors[seat]);
            }
        }
        dot(ctx, { x, y, angle: hero.angle }, 16, '#7df4ed', 'hero');
    }
    #label(monster, hero, project) {
        let tag = this.#tags.get(monster.id);
        const dx = monster.x - hero.x,
            dy = monster.y - hero.y;
        const point =
            monster.hp > 0 &&
            dx * dx + dy * dy <= 520 ** 2 &&
            hasLine(hero, monster, this.#seed) &&
            project(monster.x, monster.y, (monster.z || 0) + TAG_HEIGHT[monster.kind]);
        if (!point || point.x < 0.07 || point.x > 0.93 || point.y < 0.095 || point.y > 0.91) {
            if (tag) {
                tag.node.hidden = true;
            }
            return;
        }
        if (!tag) {
            const node = document.createElement('div');
            node.className = 'hunt-tag';
            node.innerHTML = '<span></span><div class="bar"></div>';
            this.labels.append(node);
            tag = { node, name: node.firstChild, hp: node.lastChild };
            this.#tags.set(monster.id, tag);
        }
        const warning = monster.state === 'windup';
        tag.node.hidden = false;
        tag.node.classList.toggle('warning', warning);
        tag.node.style.left = point.x * 100 + '%';
        tag.node.style.top = point.y * 100 + '%';
        const tip =
            monster.kind === 'ember'
                ? '회피'
                : hero.weapon === UNARMED
                  ? '순간 가드'
                  : hero.weapon === 0
                    ? '패링'
                    : '회피';
        text(tag.name, HUNT_TYPES[monster.kind].name + (warning ? ' · ' + tip : ''));
        fill(tag.hp, monster.hp / monster.maxHp);
    }
    update(world, id, project, yaw) {
        const player = world.players.find((p) => p.id === id);
        if (!player?.battle) {
            return;
        }
        const { battle, bag } = player;
        const hero = battle.hero;
        const { hunt } = world;
        if (this.#tick !== world.tick) {
            this.#tick = world.tick;
            const region = player.region;
            const { x, z } = toMetres(hero.x, hero.y);
            const label = fieldLayout(hunt.seed).terrain.journey.region(x, z);
            text(this.title, label ?? REGIONS.find((r) => r.id === region).name);
            text(this.level, '사냥터 Lv. ' + hunt.regions[region].level);
            const maxHp = hero.maxHp || 100;
            text(this.stats[0], Math.ceil(hero.hp) + ' / ' + maxHp);
            text(this.stats[1], Math.floor(hero.stamina));
            fill(this.gauges[0], hero.hp / maxHp);
            fill(this.gauges[1], hero.stamina / 100);
            text(this.bag[0], bag.fang);
            text(this.bag[1], bag.shard);
            text(this.bag[2], bag.heart);
            this.power.hidden = !hero.power;
            if (hero.power) {
                text(this.power, '공격력 +' + hero.power + '%');
            }
            this.#drawMap(world, hero, id);
            const gate = castleGate(hunt.seed);
            const meters = Math.round(Math.hypot(hero.x - gate.x, hero.y - gate.y) / 40);
            const bearing = Math.atan2(gate.y - hero.y, gate.x - hero.x) - yaw;
            const arrow = '→↘↓↙←↖↑↗'[(8 + Math.round((4 * bearing) / Math.PI)) % 8];
            text(
                this.home,
                atCastle(hero, hunt.seed)
                    ? player.waitMs >= 300
                        ? '다시 움직여 신청'
                        : '멈추면 도전'
                    : '마왕성 ' + arrow + ' ' + meters + 'm',
            );
        }
        this.arsenal.update(battle, battle.variant || 1, document.body.classList.contains('touch'), 1);
        for (const m of hunt.monsters) {
            this.#label(m, hero, project);
        }
    }
}
