import { Arsenal } from './arsenal.js';
import { UNARMED } from '../sim/gear.js';
import { HUNT_TYPES } from '../sim/hunt.js';
import { CHEST, GATES, REGIONS, WALLS, regionAt, nearbyField } from '../sim/world-map.js';

const WIDTH = Math.max(...REGIONS.map((r) => r.x + r.w));
const HEIGHT = Math.max(...REGIONS.map((r) => r.y + r.h));
const TAG_HEIGHT = { wolf: 1.92, challenger: 2.22, ember: 2.65 };
const clamp = (value) => Math.max(0, Math.min(1, value));
function text(element, value) {
    if (element.textContent !== String(value)) {
        element.textContent = value;
    }
}
function dot(ctx, pos, radius, color, shape = 'circle') {
    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.fillStyle = color;
    ctx.strokeStyle = '#151510';
    ctx.lineWidth = 15;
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
function paintTerrain(canvas, shortcut) {
    const ctx = canvas.getContext('2d');
    ctx.setTransform(canvas.width / WIDTH, 0, 0, canvas.height / HEIGHT, 0, 0);
    for (const r of REGIONS) {
        ctx.fillStyle = r.id === 'forest' ? '#293f35' : '#50372c';
        ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    for (const wall of WALLS) {
        if (wall.kind === 'seal' && shortcut) {
            continue;
        }
        ctx.fillStyle = wall.kind === 'seal' ? '#ef8054' : '#161c1a';
        ctx.fillRect(wall.x, wall.y, wall.w, wall.h);
    }
    const seal = WALLS.find((w) => w.kind === 'seal');
    if (seal) {
        const x = seal.x + seal.w * 0.5,
            y = seal.y + seal.h * 0.5;
        ctx.strokeStyle = shortcut ? '#90e7cd' : '#ffc88b';
        ctx.lineWidth = 24;
        ctx.beginPath();
        if (shortcut) {
            ctx.moveTo(x - 140, y);
            ctx.lineTo(x + 140, y);
        } else {
            ctx.moveTo(x - 57, y - 57);
            ctx.lineTo(x + 57, y + 57);
            ctx.moveTo(x + 57, y - 57);
            ctx.lineTo(x - 57, y + 57);
        }
        ctx.stroke();
    }
    for (const gate of GATES) {
        dot(ctx, gate, 85, '#ffdb8b', 'gate');
    }
}
function fill(bar, value) {
    bar.style.setProperty('--value', clamp(value).toFixed(3));
}
export class HuntUI {
    #tags = new Map();
    #static = document.createElement('canvas');
    #shortcut;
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
          <canvas width="448" height="320" aria-label="사냥터 지도. 금색 집은 마을 문, 붉은 점은 몬스터, 하늘색 화살표는 내 위치"></canvas>
          <div><span class="hunt-route"></span><span class="hunt-home"></span></div>
        </div>
        <section class="hunt-profile">
          <header><strong></strong><b></b></header>
          <div class="hunt-line"><span>체력</span><div class="bar"></div><b></b></div>
          <div class="hunt-line"><span>기력</span><div class="bar"></div><b></b></div>
          <div class="hunt-bag"><span title="잿빛 송곳니">송곳니 <b></b></span><span title="부서진 검 조각">검 조각 <b></b></span><span title="잉걸 심장">심장 <b></b></span><span title="늑대의 혼" class="wolf-soul" hidden>혼 <b></b></span></div>
          <span class="hunt-power"></span>
        </section>
        <button type="button" class="hunt-use" data-command="interact" hidden><kbd>E</kbd><strong></strong></button>
        <button type="button" class="hunt-view" data-command="replay"><kbd>V</kbd> 사냥감 보기</button>`;
        document.body.append(el);
        this.map = el.querySelector('canvas');
        this.#static.width = this.map.width;
        this.#static.height = this.map.height;
        this.labels = el.querySelector('.hunt-labels');
        this.home = el.querySelector('.hunt-home');
        this.route = el.querySelector('.hunt-route');
        this.title = el.querySelector('header strong');
        this.level = el.querySelector('header b');
        this.stats = [...el.querySelectorAll('.hunt-line b')];
        this.gauges = [...el.querySelectorAll('.bar')];
        this.bag = [...el.querySelectorAll('.hunt-bag b')];
        this.power = el.querySelector('.hunt-power');
        this.prompt = el.querySelector('.hunt-use');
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
    #drawMap({ hunt, players, open }, hero, id) {
        if (this.#shortcut !== !!open.shortcut) {
            this.#shortcut = !!open.shortcut;
            paintTerrain(this.#static, this.#shortcut);
        }
        const ctx = this.map.getContext('2d');
        ctx.resetTransform();
        ctx.drawImage(this.#static, 0, 0);
        ctx.setTransform(this.map.width / WIDTH, 0, 0, this.map.height / HEIGHT, 0, 0);
        if (open.treasure && !open.claimed) {
            dot(ctx, CHEST, 112, '#fbe483', 'treasure');
        }
        for (const m of hunt.monsters) {
            if (m.hp > 0) {
                dot(ctx, m, m.state === 'windup' ? 60 : 37, m.state === 'windup' ? '#fff4a7' : '#ff7764');
            }
        }
        for (const drop of hunt.drops) {
            const soul = drop.item === 'soul';
            dot(ctx, drop, soul ? 64 : 47, soul ? '#d79cff' : '#c5f097', 'drop');
        }
        for (const p of players) {
            if (p.place === 'field' && p.id !== id) {
                dot(ctx, p.battle.hero, 46, '#ddd9ff');
            }
        }
        dot(ctx, hero, 81, '#7df4ed', 'hero');
    }
    #label(monster, hero, project) {
        let tag = this.#tags.get(monster.id);
        const dx = monster.x - hero.x,
            dy = monster.y - hero.y;
        const point =
            monster.hp > 0 &&
            dx * dx + dy * dy <= 520 ** 2 &&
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
    update(world, id, project) {
        const player = world.players.find((p) => p.id === id);
        if (!player?.battle) {
            return;
        }
        const { battle, bag } = player;
        const hero = battle.hero;
        const { hunt, open } = world;
        if (this.#tick !== world.tick) {
            this.#tick = world.tick;
            const region = regionAt(hero.x, hero.y);
            text(this.title, REGIONS.find((r) => r.id === region).name);
            text(this.level, '사냥터 Lv. ' + hunt.regions[region].level);
            const maxHp = hero.maxHp || 100;
            text(this.stats[0], Math.ceil(hero.hp) + ' / ' + maxHp);
            text(this.stats[1], Math.floor(hero.stamina));
            fill(this.gauges[0], hero.hp / maxHp);
            fill(this.gauges[1], hero.stamina / 100);
            text(this.bag[0], bag.fang);
            text(this.bag[1], bag.shard);
            text(this.bag[2], bag.heart);
            this.bag[3].parentElement.hidden = !open.soul;
            text(this.bag[3], bag.soul);
            this.power.hidden = !hero.power;
            if (hero.power) {
                text(this.power, '공격력 +' + hero.power + '%');
            }
            this.#drawMap(world, hero, id);
            const near = nearbyField(hero, open);
            this.prompt.hidden = near !== 'treasure';
            if (near) {
                text(this.prompt.lastElementChild, '보물 열기');
            }
            text(this.route, open.shortcut ? '지름길 개방' : '중앙 봉인');
            const gate = GATES.find((g) => g.region === region);
            const meters = Math.round(Math.hypot(hero.x - gate.x, hero.y - gate.y) / 40);
            const bearing = Math.atan2(gate.y - hero.y, gate.x - hero.x);
            const arrow = '→↘↓↙←↖↑↗'[(8 + Math.round((4 * bearing) / Math.PI)) % 8];
            text(this.home, near === 'village' ? '멈추면 귀환' : '마을 ' + arrow + ' ' + meters + 'm');
        }
        this.arsenal.update(battle, battle.variant || 1, document.body.classList.contains('touch'), 1);
        for (const m of hunt.monsters) {
            this.#label(m, hero, project);
        }
    }
}
