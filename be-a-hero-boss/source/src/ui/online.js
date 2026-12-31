import { groupInvite } from '../../vendor/gamekit/transport.js';
import { connectMesh } from '../net/mesh.js';
import { MatchResume } from '../net/match-resume.js';
import { ITEMS, UNARMED } from '../sim/gear.js';

function endpoint() {
    const explicit = new URLSearchParams(location.search).get('signal');
    if (explicit) {
        return explicit;
    }
    if (location.protocol === 'file:' || ['localhost', '127.0.0.1'].includes(location.hostname)) {
        return 'ws://127.0.0.1:5190';
    }
    return 'wss://bloom-matchmaking.byh-playground.workers.dev/matchmaking/group';
}

export async function chooseSession(gate, measuring, practice) {
    const local = gate.querySelector('button'),
        online = gate.querySelector('#join'),
        text = gate.querySelector('p');
    const configuration = gate.querySelector('#network');
    const matchLabel = online.textContent;
    const bots = gate.querySelector('#fill-bots');
    const settings = configuration.querySelector('details');
    const address = gate.querySelector('#signaler');
    const inviteOpen = gate.querySelector('#invite-open');
    const panel = gate.querySelector('#invite');
    const sharing = gate.querySelector('#invite-sharing');
    const code = gate.querySelector('#invite-input');
    const badge = gate.querySelector('#product').dataset;
    const version = badge.version + '-' + badge.build;
    const resumeButton = gate.querySelector('#resume-match');
    const resumeStore = measuring
        ? null
        : await MatchResume.open().catch((error) => {
              console.warn(error);
              return null;
          });
    const resumable = () => (resumeStore?.value?.version === version ? resumeStore.value : null);
    resumeButton.hidden = !resumable();
    address.value = endpoint();
    configuration.hidden = measuring;
    local.hidden = false;
    text.hidden = true;
    local.focus();
    if (!measuring) {
        local.textContent = '혼자 시작 · 봇 3명';
    }
    const practicePanel = gate.querySelector('#wait-practice');
    const practiceOpen = gate.querySelector('#practice-open');
    const practiceSwitch = gate.querySelector('#practice-switch');
    const practiceWeapon = gate.querySelector('#practice-weapon');
    for (const { weapon, name } of [
        { weapon: UNARMED, name: '맨손' },
        ...ITEMS.filter((item) => item.slot === 'weapon'),
    ]) {
        practiceWeapon.add(new Option(name, weapon));
    }
    let practicing = false;
    let sparring = false;
    let practiceExit = Promise.resolve();
    async function stopPractice() {
        practicing = false;
        sparring = false;
        gate.classList.remove('practice');
        practiceOpen.hidden = false;
        practiceSwitch.hidden = practiceWeapon.hidden = true;
        practiceWeapon.disabled = false;
        practiceSwitch.textContent = '무기 연습';
        practiceExit = practiceExit.then(() => practice.leave());
        await practiceExit;
    }
    let connecting = null;
    practiceOpen.onclick = async () => {
        const request = connecting;
        if (!request || practicing) {
            return;
        }
        practicing = true;
        practiceOpen.disabled = true;
        try {
            await practiceExit;
            if (request !== connecting || request.signal.aborted) {
                return;
            }
            await practice.enter();
            if (request !== connecting || request.signal.aborted) {
                return;
            }
            gate.classList.add('practice');
            practiceOpen.hidden = true;
            practiceSwitch.hidden = practiceWeapon.hidden = false;
        } catch (error) {
            // Matching remains usable if the optional practice renderer fails.
            console.error(error);
            text.textContent = '연습을 열 수 없습니다. 매칭은 계속됩니다.';
            practicing = false;
        } finally {
            practiceOpen.disabled = false;
        }
    };
    practiceSwitch.onclick = () => {
        if (!practicing) {
            return;
        }
        practice.switch(Number(practiceWeapon.value));
        sparring = !sparring;
        practiceSwitch.textContent = sparring ? '마을로 돌아가기' : '무기 연습';
        practiceWeapon.disabled = sparring;
    };
    return new Promise((resolve) => {
        function waiting(party) {
            practicePanel.hidden = !party;
            bots.hidden = !party?.canFill;
            bots.disabled = false;
            bots.onclick = null;
            if (!party) {
                return;
            }
            const { count, leader, canFill, fill } = party;
            const left = 4 - count;
            text.textContent = `대기 인원 ${count}/4명 · ${leader ? '내가 방장' : '방장이 빈자리를 봇으로 채울 수 있어요'}`;
            if (canFill) {
                bots.textContent = count === 1 ? local.textContent : `나머지 봇으로 채우기 (${left}명)`;
                bots.onclick = () => {
                    if (fill()) {
                        bots.disabled = true;
                        text.textContent = `사람 ${count}명 · 봇 ${left}명으로 출발 준비 중`;
                    }
                };
            }
        }
        function restore(reason, inviting = false) {
            connecting = null;
            resumeButton.hidden = inviting || !resumable();
            void stopPractice();
            practiceWeapon.disabled = false;
            local.hidden = online.hidden = settings.hidden = inviteOpen.hidden = inviting;
            panel.hidden = !inviting;
            sharing.hidden = true;
            waiting(null);
            online.textContent = matchLabel;
            address.disabled = false;
            text.hidden = !reason;
            text.textContent = reason;
        }
        async function startSolo() {
            connecting?.abort();
            connecting = null;
            await stopPractice();
            await resumeStore?.abandon().catch((error) => console.warn(error));
            local.hidden = configuration.hidden = text.hidden = true;
            resolve(null);
        }
        local.onclick = startSolo;
        inviteOpen.onclick = () => {
            restore('', true);
            panel.focus();
        };
        panel.querySelector('#invite-back').onclick = () => {
            restore('');
            inviteOpen.focus();
        };
        panel.querySelector('#invite-host').onclick = () => {
            const playerCount = Number(panel.querySelector('#invite-count').value);
            connect({ invite: groupInvite({ capacity: 4, playerCount }) });
        };
        panel.querySelector('form').onsubmit = (event) => {
            event.preventDefault();
            const room = code.value;
            if (/^[0-9]{4}$/.test(room)) {
                connect({ invite: groupInvite({ capacity: 4, room }) });
            }
        };
        online.onclick = () => {
            if (connecting) {
                connecting.abort();
                restore('', !sharing.hidden);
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
                restore('매칭 서버 주소를 확인해 주세요. HTTPS에서는 wss:// 주소가 필요해요.');
                settings.open = true;
                address.focus();
                return;
            }
            connect({ url: url.href });
        };
        resumeButton.onclick = () => connect({ resumeMatch: resumable() });
        if (resumable()) {
            void connect({ resumeMatch: resumable() });
        }
        async function connect(options) {
            const { invite, resumeMatch } = options;
            const controller = new AbortController();
            connecting = controller;
            local.hidden = settings.hidden = inviteOpen.hidden = panel.hidden = resumeButton.hidden = true;
            address.disabled = true;
            online.hidden = text.hidden = false;
            online.textContent = invite ? '초대 취소' : '매칭 취소';
            text.textContent = resumeMatch ? '기존 경기 복귀 중' : invite ? '초대 연결 준비 중' : '매칭 서버 연결 중';
            if (invite) {
                sharing.querySelector('span').textContent =
                    invite.role === 'host' ? '친구에게 코드를 알려 주세요' : '참가할 초대 코드';
                sharing.querySelector('#invite-code').textContent = invite.room;
                sharing.hidden = false;
            }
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
                if (!resumeStore) {
                    throw new Error('경기 복귀 정보를 저장할 수 없습니다. 브라우저 저장소를 확인해 주세요.');
                }
                if (!resumeMatch) {
                    await resumeStore.abandon();
                }
                controller.signal.throwIfAborted();
                const link = await connectMesh({
                    resumeStore,
                    version,
                    ...options,
                    signal: controller.signal,
                    onWaiting: (party) => {
                        if (!controller.signal.aborted) {
                            waiting(party);
                        }
                    },
                    onStatus: (message) => {
                        if (!controller.signal.aborted) {
                            text.textContent = message;
                        }
                    },
                    onMessage: (from, bytes) => deliver({ type: 'peer-data', from, bytes }),
                    onDisconnect: (from) => deliver({ type: 'peer-lost', from }),
                    onRoomEvent: (value) => deliver({ type: 'peer-room-event', value }),
                });
                if (controller.signal.aborted) {
                    link?.close();
                    return;
                }
                if (!link) {
                    startSolo();
                    return;
                }
                connecting = null;
                await stopPractice();
                configuration.hidden = true;
                text.textContent = resumeMatch ? '기존 경기 상태 복구 중' : '네 용사가 마을에 입장하고 있어요';
                const { id, ids, matchId, humanCount, roomMeta } = link;
                resolve({
                    init: { id, ids, matchId, version, humanCount, roomMeta },
                    roomCommand: link.roomCommand,
                    finish: link.finish,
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
                    restore(error.message || '연결할 수 없습니다. 다시 시도해 주세요.', !!invite);
                }
            }
        }
    });
}

export function onlineEvent(game, event) {
    const { online } = game;
    const panel = document.querySelector('#room');
    if (event.type === 'peer-room-control') {
        void online.roomCommand(event.value);
        return;
    }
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
        void online.finish().catch((error) => console.warn(error));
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
