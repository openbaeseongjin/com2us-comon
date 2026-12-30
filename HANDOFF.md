# BE A HERO 개발 인계

**[v0.15.0 플레이](https://openbaeseongjin.github.io/com2us-comon/) · [조작법](be-a-hero-boss/README.md) · [개발 환경](be-a-hero-boss/source/README.md) · [남은 작업](TODO.md)**

사람 한 명부터 네 명까지 같은 규칙으로 한 판을 끝낼 수 있다. 혼자 시작하면 봇 셋이 합류한다. 팀원 셋이 테스트할 때는 자동 매칭에서 방장이 빈 한 자리를 봇으로 채우거나, 직접 초대에서 **사람 3명 · 봇 1명**을 고른다.

## 한 판에서 확인할 것

1. **출발**. [자동 매칭](docs/prd/matchmaking.md)은 먼저 기다린 사람이 방장이다. 방장이 나가면 다음 사람이 빈자리를 채울 수 있다. [직접 초대](be-a-hero-boss/README.md#함께-출발하기)는 매칭 서버 없이 네 자리 코드를 공유한다. 두 방식 모두 같은 빌드가 필요하다.
2. **성장과 경쟁**. 맨손으로 북문에 바로 가거나, 숲에서 송곳니 두 개를 모아 [한손검과 방패](be-a-hero-boss/README.md#대장간과-장비)를 만든다. 봇은 첫 틱부터 사냥한다. 마을에서 기다리기만 해도 다른 용사가 먼저 이길 수 있다.
3. **관전과 개입**. 다른 용사가 먼저 입장하면 마을이나 사냥터에서 [관전창](be-a-hero-boss/README.md#분신으로-개입하기)을 누른다. 교전 중이라면 창에 사유가 뜬다. 개입한 뒤 멀리서 스매시로 돌진하고 가까이서 평타 두 번을 스매시로 잇는다. 복귀하면 원래 자리와 체력이 유지된다. 도전자가 쓰러지면 [기여 순서대로 전리품을 받는다](docs/prd/shadows.md#도전자가-쓰러지면-누가-전리품을-받나).
4. **마왕전**. 직접 북문에 먼저 들어가면 다른 용사가 분신으로 개입한다. [마왕 본체](docs/prd/combat.md#마왕이-어떻게-움직일까)를 쓰러뜨리면 분신이 남아 있어도 승리한다. [제단에 바친 무기](be-a-hero-boss/README.md#마왕의-제단)는 본인이 도전할 때도 마왕과 분신의 기술을 바꾼다.
5. **사망과 재시작**. 용사가 죽으면 장비와 재료를 잃고 같은 판에서 다시 시작한다. 첫 사망 뒤에는 모두 [늑대의 혼](docs/prd/hunting.md)을 얻을 수 있다. 분신이 쓰러져도 이 재료는 열리지 않는다. 승자가 나온 뒤 새 판을 열면 다시 잠긴다.

## 어디까지 검증했나

| 조건                                                                           | 확인한 결과                                                                                                                                                                |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [사람 세 자리와 봇 한 자리](be-a-hero-boss/source/tools/check-mixed-peers.mjs) | 로컬과 세 참가자의 상태가 승리한 2,054틱까지 일치했다. 자동 재생으로 확인했다.                                                                                             |
| 한 PC의 Chrome 두 창과 로컬 신호 릴레이                                        | WebRTC로 연결해 키보드·마우스와 터치 입력으로 돌진, 평타 두 번, 마무리, 구르기를 확인했다. 마왕이 분신이나 도전자를 가리면 반투명해졌다.                                   |
| Chrome 가로 844×390                                                            | 용사 크기는 유지하고 본체만 2.5배 키웠다. 접근·도약·외곽 이동 1,166프레임에서 두 캐릭터의 머리와 발이 화면 안에 들어왔다. 일부 자세에서 검 끝과 상단 체력 표시가 겹쳤다.   |
| [마왕 연속 공격 비교](be-a-hero-boss/source/docs/boss-training.md)             | 같은 무기와 시드로 9판씩 비교했다. v0.14.0에서는 후속타 52회 모두 직전 기술을 반복했다. v0.15.0에서는 72회 모두 다른 기술을 썼다. 두 버전 모두 자동 도전자가 9판을 이겼다. |

[성장과 경쟁 118판 비교](be-a-hero-boss/source/docs/match-balance.md)는 **v0.9.1**에서 측정했다. 당시 비용 변경과 경쟁 용사의 학습 AI는 실험에만 썼다. 지금 본편에는 [마왕의 이동과 공격을 학습한 결과](be-a-hero-boss/source/docs/boss-training.md)가 들어 있다. 현재 버전에서 장비별 승률을 판단하려면 달라진 전투장과 마왕을 상대로 다시 측정해야 한다.

## 변경 후 다시 확인하려면

[개발 환경](be-a-hero-boss/source/README.md#개발-서버-실행)을 준비하고 `be-a-hero-boss/source`에서 `npm run check:session`을 실행한다. [단일 시뮬레이션 원칙](docs/prd/simulation.md)에 따라 사람과 봇에 같은 입력을 넣었을 때 매 틱 결과를 비교한다.

| 살펴볼 부분                              | 개별 검사                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| 매칭과 봇 인계, 승리까지 상태 비교       | `node tools/check-mixed-peers.mjs --finish`                              |
| AI의 성장과 북문 입장, 사망 후 다음 도전 | `node tools/check-competition.mjs`                                       |
| 첫 사망과 공유 재료, 새 판 초기화        | `node tools/check-death-material.mjs`                                    |
| 헌납과 전리품 분배                       | `npm run check:offerings`, `node tools/check-shadow-loot.mjs`            |
| 분신 입력 예약과 마왕 후속타             | `node tools/check-shadow-control.mjs`, `node tools/check-boss-combo.mjs` |
| 공중 콤보 착지와 카메라 구도             | `node tools/check-air-landing.mjs`, `node tools/check-duel-camera.mjs`   |

성장 경로를 비교할 때는 [한 판 완주](be-a-hero-boss/source/docs/match-balance.md), [전리품](be-a-hero-boss/source/docs/loot-balance.md), [헌납 조합](be-a-hero-boss/source/docs/offering-balance.md)별로 측정 조건을 맞춘다. 새 콘텐츠의 판정과 복원은 [사냥터 예제](be-a-hero-boss/source/tools/fixtures/README.md)를 참고한다.
