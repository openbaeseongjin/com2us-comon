import { connectMesh } from '../net/mesh.js';

function endpoint() {
    const explicit = new URLSearchParams(location.search).get('signal');
    if (explicit) {
        return explicit;
    }
    if (location.protocol === 'file:' || ['localhost', '127.0.0.1'].includes(location.hostname)) {
        return 'ws://127.0.0.1:5190';
    }
    return '';
}

export function chooseSession(gate, measuring) {
    const local = gate.querySelector('button'),
        online = gate.querySelector('#join'),
        text = gate.querySelector('p');
    const configuration = gate.querySelector('#network');
    const matchLabel = online.textContent;
    const bots = gate.querySelector('#fill-bots');
    const settings = configuration.querySelector('details');
    const address = gate.querySelector('#signaler');
    const badge = gate.querySelector('#product').dataset;
    const version = badge.version + '-' + badge.build;
    address.value = endpoint();
    configuration.hidden = measuring;
    local.hidden = false;
    text.hidden = true;
    local.focus();
    if (!measuring) {
        local.textContent = '혼자 시작 · 봇 3명';
    }
    let connecting = null;
    return new Promise((resolve) => {
        function waiting(party) {
            bots.hidden = !party?.leader;
            bots.disabled = false;
            bots.onclick = null;
            if (!party) {
                return;
            }
            const { count, leader, fill } = party;
            const left = 4 - count;
            text.textContent = `대기 인원 ${count}/4명 · ${leader ? '내가 방장' : '방장이 빈자리를 봇으로 채울 수 있어요'}`;
            if (leader) {
                bots.textContent = count === 1 ? local.textContent : `나머지 봇으로 채우기 (${left}명)`;
                bots.onclick = () => {
                    if (fill()) {
                        bots.disabled = true;
                        text.textContent = `사람 ${count}명 · 봇 ${left}명으로 출발 준비 중`;
                    }
                };
            }
        }
        function restore(reason) {
            connecting = null;
            local.hidden = false;
            waiting(null);
            settings.hidden = false;
            online.textContent = matchLabel;
            address.disabled = false;
            text.hidden = !reason;
            text.textContent = reason;
        }
        function startSolo() {
            local.hidden = configuration.hidden = text.hidden = true;
            resolve(null);
        }
        local.onclick = startSolo;
        online.onclick = async () => {
            if (connecting) {
                connecting.abort();
                restore('');
                return;
            }
            let url;
            try {
                url = new URL(address.value.trim());
                if (
                    !['ws:', 'wss:'].includes(url.protocol) ||
                    url.username ||
                    url.password ||
                    (location.protocol === 'https:' && url.protocol !== 'wss:')
                ) {
                    throw new Error();
                }
            } catch {
                restore('팀 매칭 서버 주소를 입력해 주세요. HTTPS에서는 wss:// 주소가 필요해요.');
                settings.open = true;
                address.focus();
                return;
            }
            const controller = new AbortController();
            connecting = controller;
            local.hidden = true;
            settings.hidden = true;
            address.disabled = true;
            online.textContent = '매칭 취소';
            text.hidden = false;
            text.textContent = '매칭 서버 연결 중';
            let target;
            const before = [];
            function deliver(packet) {
                if (target) {
                    target.send(packet);
                } else {
                    before.push(packet);
                }
            }
            try {
                const link = await connectMesh({
                    version,
                    url: url.href,
                    signal: controller.signal,
                    onWaiting: waiting,
                    onStatus: (message) => {
                        text.textContent = message;
                    },
                    onMessage: (from, bytes) => deliver({ type: 'peer-data', from, bytes }),
                    onDisconnect: (from) => deliver({ type: 'peer-lost', from }),
                });
                if (controller.signal.aborted) {
                    link?.close();
                    return;
                }
                if (!link) {
                    startSolo();
                    return;
                }
                configuration.hidden = true;
                text.textContent = '네 용사가 마을에 입장하고 있어요';
                const { id, ids, matchId, humanCount } = link;
                resolve({
                    init: { id, ids, matchId, version, humanCount },
                    send: link.send,
                    close: link.close,
                    attach(host) {
                        target = host;
                        for (const msg of before) {
                            host.send(msg);
                        }
                        before.length = 0;
                    },
                });
            } catch (error) {
                if (!controller.signal.aborted) {
                    restore(error.message || '매칭 서버에 연결할 수 없습니다.');
                }
            }
        };
    });
}

export function onlineEvent(game, event) {
    const { online } = game;
    const panel = document.querySelector('#room');
    if (event.type === 'peer-data') {
        online.send(event.to, event.bytes);
        return;
    }
    if (event.type === 'peer-enter') {
        if (game.current === game.modes.village) {
            game.modes.village.ui.close();
            game.go('battle');
        }
    } else if (event.type === 'peer-busy') {
        online.notice = '다른 용사가 먼저 입장했어요';
        online.until = performance.now() + 3200;
    } else if (event.type === 'peer-result' || event.type === 'peer-failed') {
        if (online.finished) {
            return;
        }
        online.finished = true;
        game.altar.close();
        game.gear.close(false);
        const result = event.value;
        game.controls.leaveBattle();
        const end = document.querySelector('#match-end');
        end.querySelector('strong').textContent =
            event.type === 'peer-failed'
                ? '경기 무효'
                : result.playerId === online.init.id
                  ? '마왕을 쓰러뜨렸습니다'
                  : online.init.ids.indexOf(result.playerId) + 1 + '번 용사가 승리했습니다';
        end.querySelector('p').textContent = event.type === 'peer-failed' ? result : '네 용사의 도전이 끝났습니다.';
        end.querySelector('button').onclick = () => location.reload();
        end.hidden = false;
    } else if (event.type === 'match' && !online.finished) {
        const m = event.value,
            n = m.net;
        panel.hidden = false;
        const count = n.activeIds.length;
        const other = m.challenge && m.challenge.playerId !== online.init.id;
        const hint =
            n.message ||
            (performance.now() < online.until
                ? online.notice
                : other
                  ? online.init.ids.indexOf(m.challenge.playerId) + 1 + '번 용사 도전 중'
                  : '');
        const label = `용사 ${m.seat} · 사람 ${count}명 · 봇 ${4 - count}명` + (hint ? ' · ' + hint : '');
        if (panel.textContent !== label) {
            panel.textContent = label;
        }
    }
}
