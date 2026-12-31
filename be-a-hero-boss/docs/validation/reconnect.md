# 기존 경기 복귀 검증

## 선행 문제 재현 (GameKit 0.86.0)

고정 Nostr group-v1은 새 페이지에서 기존 서명 identity를 복원하거나 이미 시작한 고정 방의 신원을 인증하지 못했다. dynamic-v1은 저장 identity 및 세션/epoch, 재접속 probe를 지원하지만 단순 API 교체로는 기존 고정 명부, 전원 준비 barrier와 좌석 계약을 보존하지 못했다.

`node tools/check-reload-admission.mjs`는 실제 SDK signaling boundary에서 relay 연결 전 중단해 group-v1의 resume 정보 미전달 및 dynamic-v1의 동일 signer 재사용을 검증한다. 구형 group-v1 계약은 공통 SDK에서 변경하지 않았다.

## 고정 명부 복귀 구현

GameKit 0.87.2의 고정 그룹 입장 barrier를 사용한다. 개인 PC Chromium 로컬 signed Nostr relay fixture, 실제 RTCPeerConnection, GameKit shared Worker에서 검증한다. 봇은 원래 인간 정족수에 포함하지 않는다.

- `node tools/check-match-resume.mjs`: 경기 ID와 transport session ID의 분리, 좌석 검증, 저장 및 명시적 취소, 동기 초기 inbox/worker 연결 이벤트 순서.
- `node tools/check-reload-contract.mjs`: 네 실제 replica. B를 제거한 뒤 140 tick 경과, 같은 match/roster의 B 새 드라이버에서 기존 checkpoint 복원, stale control 폐기, 공통 확정 tick419·epoch3·동일 hash/오류0. 원래 호스트 A/인간3+봇1을 새 replica로 교체하는 별도 `node tools/check-reload-contract.mjs A 3`도 공통 확정 tick420·새 coordinator B·epoch3·동일 hash/오류0.
- `node tools/check-room-quorum.mjs`: 네 인간 2+2 양쪽 정지, A/B/C 세 인간 재연결 후 공통 확정 tick170·동일 hash, D는 정지. 두 인간+봇2에서 한 인간이 이탈해 5초간 확정 진행 없음/승자 없음.
- `node tools/check-rollback.mjs`: 기존 네 replica 지연 입력, 2:2 정지/복원/타임아웃, 호스트 이전과 stale host 복구.
- `npm start -- --port 5189` 후 브라우저에서 `http://localhost:5189/tools/reconnect-browser.html` 열기: 실제 로컬 RTC 3명+봇1, shared Worker 세 개, 원래 seat·경기 ID 보존, B Worker와 룸을 해제한 뒤 남은 과반 진행 및 새 B Worker로 복구. 결과는 브라우저의 JSON에 출력된다. 같은 브라우저에서 `?seat=host`, `?seat=host&runtime=realtime`을 추가해 원래 호스트 reload 및 실제 wall clock scheduler 경로를 별도 검증한다. 원래 호스트 수동 tick 검증 76, wall-clock 검증 82 확정tick·epoch3·원래 seat1·오류0.

실제 게임 화면 1개+Worker-only 피어2개의 로컬 직접 초대 및 초기 게임 진입은 확인했다. 원래 호스트 페이지 reload 최종 검증은 미완료: 수정 전 tick0 복구 대기 실패가 있었고, 새 PeerWire 교정 후 별도 호스트 회귀는 통과했으나 실제 UI 재시험 중 PC 연결이 중단되었다. 기록된 마지막 시점은 seat1 확정 tick217에서 새로고침, 생존 두 Worker가 확정243으로 진행 중이다. `node tools/check-reconnect-ui.mjs`는 이 시험을 재현한다(별도 Playwright 설치 또는 `COMON_PLAYWRIGHT_MODULE`로 설치 경로 지정, 로컬 서버 5189, 격리된 테스트 relay 5200).

실제 UI 재검수(12월 31일): 공식 GameKit 0.87.2로 처음 3인+봇1 경기가 진행되나, 원래 호스트 seat1이 확정 tick222에서 페이지를 새로고침하면 남은 두 참가자는 epoch2 확정 tick685까지 전진하고 복귀 Worker는 tick0에서 `membership-failed`로 종료했다. 추가 진단에서도 상황을 재현했고 GameKit `RoomSession`의 이유는 `room peer unavailable`이었다. Availability probe 수신 시 일부 피어 edge가 아직 붙지 않은 상황에서 참가자 전원에게 vote를 보내려는 경쟁 상태가 원인 후보이며, GameKit 별도 회귀로 검증한다. 실제 UI 검수가 통과할 때까지 배포하지 않는다.

실물 기기/다른 인터넷 망에서의 연결 확률과 복귀 시간·모바일 멀티터치는 미검증이다. 봇이 인간을 대신해 조작하는 동안 경기 권한 정족수를 줄이거나 승리를 생성하지 않는다. 기존 분리 무효 타임아웃을 유지하되 제품의 영구 이탈/최종 복귀 유예 수치 결정은 실제 기기 검증 전까지 남긴다.

GameKit [#436](https://github.com/byh-playground/bloom-gamekit/pull/436)에서 실제 RTC 연결이 부분적으로 완료된 상태의 availability probe가 아직 준비되지 않은 참가자에게 vote를 전송하는 경쟁 상태를 수정했다. 새 edge의 실제 연결과 identity를 기준으로 투표하고 미완성 회차는 기존 재시도 경로를 따르며, 이전 링크 세대의 메시지를 방지한다. 0.87.2 동일 현상 재현 후 0.87.3 후보의 실제 Chromium RTC lockstep/rollback 회귀와 기존 분할/복귀 검수가 통과했다.

Comon의 0.87.3 후보(rollback.js sha256 `ca716c7f87bc7ee422c469bbdbb506331541a01b82bbdb399a1d80bc083f30f2`)에서 실제 사용자 진입 화면과 나머지 두 Worker-only 브라우저로 세 사람+봇1 경기를 열었다. 원래 호스트 seat1: 확정 tick219(마을)에서 reload, tick695(사냥터)로 복귀, epoch3/active3, D 입력 실제 이동 92.28 world units/확정 tick719, 오류0. 일반 참가자 seat2: tick216(마을)에서 reload, tick737(보스전)으로 복귀, epoch3/active3, D 입력 후 x560→672/확정 tick757, 오류0. 두 경로에서 signer, seat, match ID를 유지하고 남은 참가자들도 epoch3에서 진행했다. 단절 동안 실제 AI 대행이 이동한 장소로 돌아오며 초기화하지 않는다. 이는 후보 로컬 검수이며 공개 배포 전 공식 태그를 고정하고 같은 두 경로를 다시 검증한다.

공식 GameKit v0.87.3은 [main CI 및 dist 배포](https://github.com/byh-playground/bloom-gamekit/actions/runs/52927247832)에서 통과했으며, 실제 태그의 rollback 번들이 위 후보와 byte-exact 일치한다. Comon은 16개 모듈의 공식 manifest SHA를 검증한 pin과 `build`, `build:single`, `check:release`를 통과한 0.16.0·12c8ec1a3de2 배포물을 생성했다. 공식 pin의 실제 UI 재검수는 사용자 PC가 한가할 때 수행한다.

공식 0.87.3의 Comon 검수에서 추가 회귀를 확인했다. 4인 2+2 분리 후 3명이 다시 합류할 때 SDK의 임시 active2/active1 branch를 게임이 곧바로 무효로 판정했다. 이 단계에서 단순 `poll()`은 input grace 후 회복 참여 자격이 만료되고, `advance()`는 미확정 branch를 실행할 수 있으므로 GameKit [#437](https://github.com/byh-playground/bloom-gamekit/pull/437)의 `pumpControl()` 및 `advance(input,{minimumActivePlayers,commands})` 계약으로 분리했다. 기존 과반수와 15초 분리 무효 경계는 유지한다. 물리 과반 재연결 후에는 control만 수행하고 기존 확정 경계 이상의 원 과반 hash가 맞을 때만 다시 게임을 진행한다. 명령 예약은 SDK membership poll 이후 실제 과반일 때 명시 receipt로 한 번만 처리하며, 이전 링크의 표와 미승인 입력은 제거한다.

0.87.4 후보 rollback SHA `e4decb799c74a05be01ce2c1b9347c2ab597729738e640d5ee5754878f2e728a` 검수: 4인 2+2 양쪽 실제 sim tick·confirmed·event 동결, 3인 재연결 확정157 동일 hash; 2인+봇2 영구 분리는 기존 15초 이전 무효 없음, 이후 양쪽 무효·tick/event/confirmed 변화0. D가 없고 B가 새 replica로 한 연결부터 돌아오는 4인중 3인 복귀는 확정405/epoch4/동일 hash, 이전 입력0. 기존 host/guest replica 복귀, 지연 패킷·호스트 이전·stale host 회귀, 로컬 100배치 명령 보존도 통과. 후보 SDK real RoomSession 테스트에서 4→2 commit 경쟁의 새 명령 거부와 회복 후 정상 명령 exact-once를 재현했다. 공식 pin 및 최종 UI 확인 전 개발 브랜치에만 보존한다.

공식 GameKit v0.87.4 [main 및 dist](https://github.com/byh-playground/bloom-gamekit/actions/runs/52930071499)는 모두 통과했다. 공식 16개 파일을 다시 고정한 결과 0.87.3과 달라진 파일은 rollback.js 하나뿐이며, 위 검수 후보 SHA와 동일하다. `build`, `build:single`, `check:release`를 통과한 Comon 0.16.0·7c6dd85cc1c9를 PR #55에 고정한다. 새 build의 실제 UI 재접속 검수는 개인 PC 사용량이 낮을 때 수행한다.

12월 31일 18:32 이후 개인 PC의 공식 v0.87.4 build7c6dd85cc1c9 실제 UI: 원래 호스트 동일 seat1·signer·match, 확정208→복귀681(남은 참가자 확정672 이상), epoch3 원래 3명 active, 이동174.32 world units 및 field input 인정, 확정696, 오류0. 그러나 일반 참가자 seat2는 구 epoch로 복귀하면서 `availability decision certificate`로 종료했다. GameKit [#438](https://github.com/byh-playground/bloom-gamekit/pull/438)에서 동일한 실제 RoomSession 회차의 참가자 투표를 가지고도 로컬 anchor가 달라 서로 다른 donor 및 인증 증거를 선택하는 결함을 재현하고 수정한다. 격리된 실제 UI 진단 후보에서 일반 참가자 확정198→659(다른 참가자 확정651 이상), epoch3 3명, D 입력 인정 및 이동150.38, 확정684, 오류0. 별도 공식 0.87.4 진단 실행에서는 epoch3 이후 계속 재동기화되어 tick597에서 증가하지 않고 epoch31까지 반복한 사례도 기록되었으므로, 후보의 한 번 통과만으로 최종 성공을 선언하지 않는다.

두 번째 인증 수정 후보의 실 UI 진단에서는 새 참가자의 저장 epoch1과 남은 참가자들의 실제 auto-transfer epoch3이 겹치는 경우도 재현했다. seat3 동일 signer·경기, 확정194→680(다른 참가자 floor670), epoch4 active3, 입력 인정·153.76 이동·확정697, 오류0. 이전 반복 epoch 정체는 두 후보 진단에서 다시 나타나지 않았으며, 그 원인을 인증 수정으로 단정하지 않는다.

GameKit v0.87.5 공식 [main 및 dist](https://github.com/byh-playground/bloom-gamekit/actions/runs/52942189712)가 통과했다. 16개 파일 공식 pin을 검증했고 0.87.4에서 달라진 파일은 rollback.js 하나이며 SHA256 `9bb9c6ddaba173e261050e0e4d312d892e0d627162efe2b7d3fea89b7eb3e894`이다. Comon 0.16.0·a4142ab202ef build 및 단일 HTML 배포물 검수 완료. 실제 최종 UI 재검수 전까지 공개하지 않는다.

최종 공식 빌드 0.16.0·a4142ab202ef / GameKit 0.87.5로 동일 실제 브라우저 UI 검수를 재실행해 모두 통과했다. 다른 두 브라우저는 실제 shared Worker 및 로컬 WebRTC를 사용하며 자동 전투 규칙은 수정하지 않았다.

| 복귀 경로         | 이전 확정 tick | 남은 참가자 관측 하한 | 복귀 확정 tick | epoch / active | D 입력 후 확인                                         | 오류 |
| ----------------- | -------------: | --------------------: | -------------: | -------------- | ------------------------------------------------------ | ---: |
| 원래 호스트 seat1 |            222 |                   741 |            751 | 3 / 3          | 실제 이동113.15, 확정758                               |    0 |
| 일반 참가자 seat3 |            204 |                   652 |            664 | 4 / 3          | authoritative 이동 입력 인정, 실제 이동174.26, 확정687 |    0 |

두 경우 동일 signer·원래 seat·match ID를 유지했고 복귀 이후 동료가 같은 epoch로 running했다. 일반 참가자 테스트에서는 남은 두 참가자가 epoch2에서 epoch3으로 먼저 넘어간 뒤 복귀했다. 이전 0.87.4에서 반복 epoch 정체가 한 차례 있었으나, 0.87.5 변경 후 두 진단과 두 공식 UI 검수에서는 재현되지 않았다. 실기기 4명·실제 서로 다른 네트워크·모바일 입력/최종 유예 시간 검수는 [후속 작업](../management/todo.md)으로 남긴다.

[기술 구조](../architecture/peer-sync.md) · [남은 검증](../management/todo.md).
