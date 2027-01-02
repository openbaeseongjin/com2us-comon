# BE A HERO · 개발 안내

[게임 문서 전체](../docs/README.md)

이 폴더에서 HTML 게임을 개발합니다. 화면은 [three.js](https://github.com/mrdoob/three.js)로 그리고 전투 실행, 입력, 소리, 저장, 성능 측정에는 [BLOOM GameKit](https://github.com/byh-playground/bloom-gamekit)을 사용합니다.

## 개발 서버 실행

Node.js 22.15 이상을 설치하세요. Windows에서는 `실행.cmd`를 더블클릭하면 됩니다. 처음 실행할 때는 인터넷 연결이 필요합니다.

터미널을 쓴다면 이 폴더에서 다음 명령을 실행하세요.

```powershell
npm ci
npm run vendor
npm start
```

브라우저에서 <http://localhost:5180/>을 엽니다. 소스의 `index.html`을 직접 열면 브라우저 보안 정책 때문에 모듈을 불러올 수 없습니다.

## 코드 구조

게임은 오프닝, 마을, 사냥터, 보스전, 엔딩을 오갑니다. 오프닝에서 마을로 들어가고, 마을 북문을 지나면 사냥터로 이어집니다. 사냥터를 가로질러 마왕성 앞에서 0.3초 멈추면 입장을 신청합니다. 쓰러지면 묘지에 이름을 남긴 채 마을로 돌아오며, 이기면 왕좌까지 걷는 엔딩으로 이어집니다. 장면을 옮기는 일은 `src/main.js`가 맡습니다.

마을과 엔딩의 이동, 보스전은 GameKit의 시뮬레이션 호스트 하나를 공유합니다. Worker에서 50ms마다 이동과 충돌, 상호작용 가능 여부를 판정합니다. 화면은 받은 위치를 보간해 초당 60프레임을 목표로 그립니다. Worker를 쓸 수 없는 환경에서는 콘솔과 `bearoStatus().simulation`에서 실행 방식을 확인할 수 있습니다.

### 사냥터를 수정할 때

[지형 생성기](src/sim/overworld/terrain.js)는 한 변 4,096m를 4m 간격으로 나눠 높이를 계산합니다. [여정](src/sim/overworld/journey.js)이 지형에 맞춰 마을과 성문, 두 갈래 길과 일곱 사냥터를 배치합니다. [월드 지도](src/sim/world-map.js)의 `fieldLayout(seed)`가 이 데이터를 공유합니다. 좌표는 음수도 가능하므로 미터와 시뮬레이션 좌표를 바꿀 때는 `toMetres`와 `toField`를 씁니다.

[이동 판정](src/sim/world.js)은 마을 북문을 지날 때의 이동 방향과 성문에서 멈춘 시간을 확인합니다. 성문 앞에서 6틱을 채워야 입장 후보가 됩니다. 직접 보낸 `challenge` 명령은 거부합니다.

| 변경하려는 항목                            | 위치                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| 사냥감의 체력, 공격 예고, 대응, 드롭       | [사냥 규칙](src/sim/hunt.js)의 `HUNT_TYPES`와 행동 함수                 |
| 지역 이동, 대장간 이용 조건, 사망과 재시작 | [월드](src/sim/world.js)                                                |
| 장비 목록, 제작·강화 비용, 착용 효과       | [장비](src/sim/gear.js) · [장비와 대장간 검사](tools/check-gear.mjs)    |
| 지형과 몬스터의 외형                       | [지형](src/view/hunt-terrain.js)과 [몬스터](src/view/hunt-creatures.js) |
| 입력과 이동 결정                           | [용사 AI](src/sim/hunt-ai.js)와 [사냥터 조작](src/modes/hunt-mode.js)   |

[지형 생성 검사](tools/check-field-layout.mjs)로 같은 시드에서 지형과 사냥감이 같은 위치에 생기는지, 마을에서 마왕성까지 두 길이 모두 이어지는지 확인합니다. [사망과 재시작 검사](tools/check-death-restart.mjs)는 장비와 재료 초기화, 진행 중인 경기의 복원을 확인합니다.

무기 장착은 플레이어 장비의 `weapon` 상태에 따른다. 로컬·원격·AI·재생은 공통 `world/equip/remove` 경로를 이용한다. 마을과 사냥터의 동작이 끝난 상태에서만 교체하고 마왕전은 입장 시 장착을 유지한다. 이전 전투 중 `weapon` 명령은 허용하지 않는다.

사냥터와 보스전은 같은 Rapier 강체 계산과 무기·구르기·패링 규칙을 씁니다. F를 누른 뒤 150ms 동안 받아칠 수 있습니다. 사냥터의 지면과 [물리 월드](src/sim/physics.js)는 같은 높이 데이터를 사용합니다. 점프와 넉백의 높이는 발아래 지면을 기준으로 계산합니다. [월드 재생 검사](tools/check-world-rollback.mjs)는 한 명이 늑대를 사냥하고 다른 한 명이 마왕전에 들어가는 동안 싱글과 네 피어의 상태를 비교합니다.

### 세션을 수정할 때

[단일 시뮬레이션 원칙](../docs/architecture/simulation.md)을 먼저 확인합니다. [매칭](src/session/roster.js)이 네 자리를 정하면 [입력 어댑터](src/session/inputs.js)는 자리별로 명령을 받습니다. [한 판](src/sim/match.js)은 명령의 출처를 모르며, [참가자](src/sim/participant.js)의 이동과 전투를 같은 시계로 갱신합니다.

싱글과 4인 매칭 모두 같은 월드를 실행합니다. [콘텐츠 추가와 롤백 검증](tools/fixtures/README.md)에서 새 입력과 상태를 추가하는 방법을 확인하세요.

입력 시점은 [공통 대기열](src/session/inputs.js)의 `INPUT_DELAY_TICKS`에서 정합니다. [세션 실행부](src/session/peer-driver.js)가 두 모드의 입력을 모으고, GameKit의 로컬 또는 온라인 세션이 [같은 월드](src/session/replica.js)를 진행합니다. 네트워크가 끊긴 자리에는 싱글과 같은 AI가 입력을 냅니다. [동일 입력 검사](tools/check-input-unity.mjs)에서 2틱 지연과 조작권 인계 후 복원을 확인합니다.

### 4인 매칭 실행

[공개 페이지](https://openbaeseongjin.github.io/com2us-comon/)의 자동 매칭은 `wss://bloom-matchmaking.byh-playground.workers.dev/matchmaking/group`을 사용합니다. 로컬 개발에서는 `npm start`와 같은 폴더에서 별도 터미널로 `npm run signal`을 실행하세요. localhost, 127.0.0.1과 내려받은 HTML의 기본 매칭 주소는 `ws://127.0.0.1:5190`입니다. 별도 테스트 주소는 **매칭 서버 설정**이나 URL의 `?signal=`로 지정합니다.

- [개발용 서버](tools/signaling.mjs)와 [공용 Worker](https://github.com/byh-playground/rally-frontier/tree/main/server/matchmaking)는 GameKit의 `createGroupMatchmaker`를 사용합니다. 게임 코드 `comon`, 모드 `default`, 같은 제품 버전과 빌드끼리 [대기 순서](../docs/product/matchmaking.md)에 따라 모읍니다. 서버는 초대를 나눈 뒤 소켓을 닫습니다.
- [직접 초대](../README.md)는 매칭 서버 없이 테스트할 수 있습니다. 네 자리 숫자로 참가자 수를 전달합니다. 같은 빌드에서 호스트와 참가자가 같은 코드를 사용해야 합니다. 코드는 공개 연결 정보이며 본인 인증 수단으로 쓰지 않습니다.
- 두 방식 모두 [같은 연결 코드](src/net/mesh.js)에서 GameKit의 `createNostrGroupRoom`을 사용합니다. 공개 Nostr 릴레이로 참가자를 찾고 SDP와 ICE를 교환합니다. 경기 입력은 WebRTC로 보냅니다. 사람이 1·2·3·4명일 때 브라우저 간 연결은 각각 0·1·3·6개입니다. TURN은 구성하지 않았습니다.
- [혼합 매칭 검사](tools/check-mixed-peers.mjs)는 같은 입력을 넣은 로컬 경기와 매 틱 상태를 비교합니다. 로컬 완주 입력을 사람 세 자리로 재생하려면 `node tools/check-mixed-peers.mjs --finish`를 실행하세요.
- `bearoStatus().match.net`에서 현재 틱과 확정 틱, 호스트, 롤백 횟수를 봅니다. [출발 당시 기기 과반](../docs/architecture/peer-sync.md)을 잃으면 멈춥니다. 기본 시험값은 응답 감지 1.5초, 정지 후 무효 처리 15초입니다. 페이지를 다시 열면 [원래 자리로 복귀](../docs/architecture/peer-sync.md#새-페이지에서-기존-경기-복귀)를 시도합니다.

전투 시간은 밀리초로 관리합니다. [전투 틱 설정](src/sim/frame.js)의 `TICK_RATE`는 20Hz이고, 한 틱 안에서 Rapier 3D가 1/60초씩 세 번 움직임을 계산합니다. `bearoStatus().view.timeMs`는 전투 경과 시간, `sampleTimeMs`는 화면 보간용 표본 시각입니다.

### AI가 경쟁하는 한 판 확인하기

[성장 경로와 분신 개입 비교](../docs/validation/match-balance.md)는 v0.9.1에서 기존 AI 용사와 실험용 학습 AI 용사를 상대로 측정한 기록입니다. 저장된 경기만 집계하려면 `node tools/growth/summary.mjs ../docs/validation/growth-races.jsonl`을 실행하세요.

`node tools/check-competition.mjs`를 실행하면 실제 사냥과 제작을 거쳐 마왕성에 입장한 AI와 승리한 틱을 확인할 수 있습니다. 이어서 입장 직전과 승리 직전을 다시 재생하고, 플레이어가 먼저 들어가 사망하거나 떠났을 때 다음 도전자가 나오는지 검사합니다.

AI 세 명은 첫 시뮬레이션 틱부터 사냥터로 움직입니다. [도전 시점](src/sim/village-ai.js)은 첫 출발부터 지난 시간과 무기 보유 여부로 정하며 출발 시점과는 별개입니다. [도전자 AI](src/sim/boss-ai.js)는 용사와 파수꾼의 상태를 보고 공격하고, 분신이 공격을 예고하면 회피를 시도합니다. 전투 중 AI가 조작을 넘겨받아도 같은 규칙을 씁니다.

[파수꾼의 기존 학습 실험](../docs/research/boss-ai/boss-training.md)은 이전 버전의 연구입니다. 현재 전투는 [패턴 선택 및 위험 판정](src/sim/boss-patterns.js)을 사용합니다. [방향별 보행 학습](tools/motion/README.md)은 화면에 그릴 골격 자세를 다룹니다.

### 마왕전 카메라와 관전창을 수정할 때

[전투 카메라](src/view/duel-camera.js)는 렌즈의 시야각을 유지하고 용사와 마왕의 거리에 따라 위치를 조절합니다. [전투 화면](src/scenes/battle.js)은 도전자 시점에서 마왕을, 분신 시점에서 도전자를 따라갑니다. 분신 시점에서는 마왕이 도전자나 분신을 가리면 마왕 본체를 반투명하게 그립니다. [구도 검사](tools/check-duel-camera.mjs)는 세 가지 화면 비율과 초당 30·60·120프레임에서 접근, 도약, 선회 중 머리와 발이 화면 안에 있는지 확인합니다.

[실시간 관전창](src/ui/raid-watch.js)은 매 틱 전달받는 `match.arena`를 읽습니다. [관전 카메라](src/view/raid-camera.js)는 도전자와 마왕을 함께 담고 분신과 공격 예고를 표시합니다. 320×180 화면을 초당 최대 15회 그립니다. 관전창을 누르거나 G를 누르면 같은 개입 조건을 확인하고 공통 세션에 요청을 보냅니다.

`node tools/check-shadow-control.mjs`로 소환과 이동, 회복 중 입력 예약, 거리별 돌진과 평타 두 번 뒤의 마무리를 확인합니다. `node tools/check-boss-combo.mjs`는 13종 패턴의 예고와 판정, 독립 위험 오브젝트, 상태 복원, 구르기 후 공격과 강인도 버스트를 검사합니다.

### 분신의 개입과 복귀를 수정할 때

[분신 화면](src/modes/shadow-mode.js)은 도전자가 싸우는 전투를 분신의 시점에서 보여 줍니다. [공통 세션](src/sim/match.js)은 소환, 조작, 복귀 입력의 `challengeId`를 현재 도전과 대조합니다. [개입 조건](src/sim/shadows.js)은 사냥터를 한 틱 진행한 뒤 다시 검사합니다. 같은 틱에 몬스터가 용사를 추적하기 시작하면 소환을 막기 위해서입니다.

[분신 전투](src/sim/shadow-combat.js)에서 소환 위치와 활동 시간, 기술별 예고와 판정을 정합니다. [분신 AI](src/sim/shadow-ai.js)는 다른 용사가 이미 개입했다면 도전자와 파수꾼의 남은 체력을 보고 추가 개입을 결정합니다. [같은 전투에 최대 세 명까지](../docs/product/shadows.md) 개입할 수 있습니다. [화면 안내](src/ui/shadow-ui.js)는 공통 월드의 소환 가능 여부와 남은 시간을 표시합니다.

변경한 부분에 따라 [소환과 복귀](tools/check-shadows.mjs), [공격과 회피](tools/check-shadow-combat.mjs), [AI 개입](tools/check-shadow-ai.mjs) 검사를 확인하세요.

[분신 기여도와 전리품](src/sim/shadow-loot.js)은 도전별 전투 상태에 피해를 누적합니다. 도전자 사망 틱에 사냥터 사망까지 처리한 뒤 착용 장비를 분배하고 도전자 장비를 초기화합니다. [정산 검사](tools/check-shadow-loot.mjs)는 `npm run check:session`에 포함됩니다. 파밍과 개입을 비교하려면 [전리품 실험](../docs/validation/loot-balance.md)대로 `npm run check:loot-race`를 실행하세요.

### 전투에서 무엇을 물리로 계산하나

마을 출발부터 파수꾼 처치까지는 `npm run check:match`로 비교합니다. [무기별 완주 시간과 실험 조건](../docs/validation/match-balance.md)에 사냥, 제작, 방어 실수를 어떻게 계산하는지 정리했습니다.

[공통 물리 월드](src/sim/physics.js)는 용사와 적의 이동, 착지와 충돌을 60Hz로 계산합니다. 늑대는 앞뒤로 긴 캡슐, 사람은 세운 원통을 씁니다. 두 용사는 서로의 진로를 막지 않습니다. [접촉 기록](src/sim/contacts.js)에 힘이 작용한 지점과 충격량을 남겨 몸의 기울기와 밀려나는 방향을 계산합니다.

[공중 콤보 검사](tools/check-air-landing.mjs)를 `node tools/check-air-landing.mjs`로 실행합니다. 상대 몸 위에서 실제로 위쪽 충격량을 받으면 접촉한 몸의 윤곽과 벽까지의 여유를 계산해 짧은 옆 방향 이탈을 돕습니다. 피격으로 공중 기술이 끊겨도 낙하 속도는 이어집니다. 착지한 몸은 높이가 고정되므로 바닥과의 충돌을 해제합니다. 벽과 무기 충돌은 유지합니다.

용사의 [모션 신경망](src/sim/weapon-target.js)이 손의 목표 위치와 무기 방향을 내면 [무기 강체](src/sim/weapon-rig.js)가 힘과 회전력으로 따라갑니다. 손잡이가 벽에 걸리면 손과 팔도 달라집니다. 화면은 물리 결과에 맞춰 팔꿈치를 굽히고 상체의 반동을 그립니다. 모든 손가락과 관절을 각각 충돌체로 쓰지는 않습니다.

근접 공격은 유효 시간 안의 무기 접촉으로 판정하고, 충격파·낙인 등 범위 효과는 [Rapier 형상 검사](src/sim/attack-shapes.js)로 확인합니다. 체력 피해량, 강인도, 패링과 무적 시간은 전투 규칙에서 정합니다. 롤백 시에는 강체와 손잡이 관절을 포함한 물리 월드도 복원합니다.

`npm run check:session`에 [돌진과 연쇄 충돌](tools/check-rigid-combat.mjs), [무기와 손의 궤적](tools/check-weapon-motion.mjs), [피격 자세](tools/check-physical-pose.mjs) 검사가 포함됩니다.

맨손은 [양손의 위치와 회전](src/sim/weapon-target.js)을 직접 지정하고, 주먹마다 별도의 강체로 접촉을 검사합니다. [맨손 검사](tools/check-fist-motion.mjs)는 거리와 방향을 바꿔 양손이 정해진 시점에 적중하는지 확인합니다. [능력치 검사](tools/check-combat-stats.mjs)는 치명타가 강인도에 영향을 주지 않는지, 되감은 뒤에도 같은 타격에 치명타가 발생하는지 비교합니다.

`npm run check:tempo`로 [무기별 전투 시간](tools/check-tempo.mjs)을 비교합니다. 첫 세 열은 사냥감별 처치 시간(초)이고 나머지는 파수꾼과 72만큼 떨어져 시작해 10초 동안 준 총피해입니다. 기본 입력 간격은 150ms입니다. 평타만, 스매시만, 평타 두 번 뒤 스매시를 시도한 결과와 강화 +5, 입력 간격 100ms와 200ms를 비교합니다. 방어와 무기별 F 기술, 이동을 포함한 한 판의 완주 시간은 별도로 확인합니다.

보스전에서 기술을 선택하면 [동작 신경망](tools/motion/README.md)이 용사와 파수꾼의 관절을 구동합니다. `src/view/battle-motion.js`는 60Hz로 두 골격을 계산합니다. 밀려나는 거리는 강체 충돌 결과에 따라 달라집니다. 무적 시간은 시뮬레이션 틱으로 계산합니다. 브라우저 콘솔에서 `bearoStatus().motion`을 실행하면 두 캐릭터의 현재 동작을 확인할 수 있습니다.

| 위치              | 역할                                                                            |
| ----------------- | ------------------------------------------------------------------------------- |
| `src/main.js`     | 자료를 읽고 오프닝, 마을, 사냥터, 보스전, 엔딩을 잇습니다.                      |
| `src/modes/`      | 장면마다 입력을 받아 다음에 무엇을 할지 정합니다.                               |
| `src/scenes/`     | 카메라와 인물을 움직입니다. 오프닝은 `intro.js`, 엔딩은 `ending.js`에 있습니다. |
| `src/sim/`        | 공통 월드와 지역 이동, 전투·물리·AI 규칙을 계산합니다.                          |
| `src/view/`       | 캐릭터와 무대, 조명, 효과를 그립니다.                                           |
| `src/ui/`         | 체력바, 마을 안내판, 자막과 제목을 표시합니다.                                  |
| `src/records.js`  | 이름과 무덤, 영웅 기록을 브라우저에 저장합니다.                                 |
| `src/session/`    | 네 자리의 입력을 같은 대기열에 넣고, 확정된 결과를 전달합니다.                  |
| `src/net/`        | WebRTC 연결과 GameKit 롤백 세션을 관리합니다.                                   |
| `src/controls.js` | 키보드, 마우스, 터치 입력을 처리합니다.                                         |
| `src/sound.js`    | 효과음과 음악을 재생합니다.                                                     |
| `assets/`         | 모델과 텍스처, 조명 값, 음악이 들어 있습니다.                                   |
| `vendor/`         | `npm run vendor`로 준비한 GameKit, three.js, Rapier 3D가 들어 있습니다.         |

## 변경 사항 확인

`npm run lint`로 코드와 서식을 검사합니다. 연출을 바꿀 때는 [보스의 공격 준비 장면](http://localhost:5180/?debug=1&scene=boss&pattern=cross&state=windup&progress=0.6&phase=2&tick=20)을 같은 주소로 열어 전후를 비교하세요. 다른 장면도 주소로 바로 열 수 있습니다. 오프닝과 엔딩의 `tick`은 30이 1초입니다.

- [마을에 석상이 선 모습](http://localhost:5180/?debug=1&scene=village&graves=9&champion=1)
- [오프닝 25초](http://localhost:5180/?debug=1&scene=intro&tick=750)
- [엔딩 40초](http://localhost:5180/?debug=1&scene=ending&tick=1200)

실제 플레이에서는 이펙트가 공격 예고를 가리지 않는지, 판정과 효과음이 같은 순간에 나오는지 살핍니다. [조작](../README.md#조작법)을 바꿨다면 이동하면서 공격하거나 두 손가락 중 한쪽만 떼어 보세요. 콘솔에서 `bearoStatus()`를 호출하면 전투 상태와 렌더링 통계를 확인할 수 있습니다.

전투 녹화 파일이 있다면 `npm run check -- <녹화 파일 경로>`로 기록한 상태와 현재 실행 결과를 비교할 수 있습니다.

모션을 바꾸기 전에는 `npm run motion:reference`로 [검술 기준 동작](../docs/research/motion/sword-motion.md)을 기록할 수 있습니다.

## 제품 버전

시작 화면에서 제품 버전과 빌드 ID를 함께 볼 수 있습니다. 제보할 때 두 값을 알려 주시면 같은 버전 안에서도 어떤 빌드를 플레이했는지 구분할 수 있습니다. 게임에 들어간 뒤에는 콘솔에서 `bearoStatus().product`로 확인합니다.

제품 버전의 원본은 [package.json](package.json)의 `version`입니다. [BLOOM 버전 판정 순서](https://github.com/byh-playground/bloom-reference/blob/main/rules/project-management.md#version-decision)에 따라 아래에서 가장 먼저 해당하는 항목을 적용합니다.

| 변경                                                      | 명령                                     |
| --------------------------------------------------------- | ---------------------------------------- |
| 첫 정식 출시 또는 제품 세대 전환                          | `npm version major --no-git-tag-version` |
| 저장 형식, API, 기존 조작이나 도구 사용법이 호환되지 않음 | `npm version minor --no-git-tag-version` |
| 호환되는 기능, 밸런스, 버그 수정                          | `npm version patch --no-git-tag-version` |
| 외부 동작이 같은 내부 정리, 문서, CI                      | 버전 유지                                |

빌드 ID는 [도구](tools/product.mjs)가 소스, 화면, 자산, 의존성 잠금 파일과 빌드 도구 내용에서 계산합니다. 같은 입력으로 만든 웹과 단일 HTML은 같은 ID를 갖습니다. 게임 저장 데이터의 형식 번호와 GameKit 배포 버전은 각자의 호환성 확인에만 씁니다.

## 빌드와 자산 갱신

[GitHub Actions](../../.github/workflows/pages.yml)는 PR에서 바뀐 파일을 검사합니다. 로컬에서는 `BASE_SHA` 환경 변수에 비교할 기준 커밋의 전체 SHA를 넣고 `npm run lint:changed`를 실행하면 커밋된 변경을 확인할 수 있습니다. PR과 `main` 모두 웹 배포본을 빌드하고 검사합니다. `main`에서 검사를 통과한 `dist/`만 [GitHub Pages](https://openbaeseongjin.github.io/com2us-comon/)에 게시합니다.

빌드 입력이 바뀌면 아래 순서로 다운로드 파일도 갱신합니다.

```powershell
npm run build
npm run build:single
Copy-Item -LiteralPath release/BE-A-HERO.html -Destination ../be-a-hero-boss.html -Force
npm run check:release
```

일반 설치는 `gamekit.lock.json`에 고정한 파일과 배포 해시를 대조합니다. GameKit을 갱신할 때만 `npm run vendor -- --pin <버전> <GameKit의 project/gamekit-pin.mjs 경로>`로 잠금 파일을 다시 만듭니다.

- `npm run build`는 웹 서버에 올릴 파일을 `dist/`에 만듭니다.
- `npm run build:single`은 코드와 모델, 음악을 `release/BE-A-HERO.html` 한 파일에 담습니다. 이 파일만 옮겨도 더블클릭으로 실행할 수 있습니다.
- `npm run export -- <Unity의 Assets/Bearo 폴더>`는 해당 폴더에서 모델을 다시 가져올 때 사용합니다.
- `npm run export:music -- <Unity의 Assets/Bearo 폴더>`는 음악 세 곡을 AAC로 다시 변환합니다. 이 컴퓨터에 설치된 Chrome이나 Edge의 인코더를 씁니다.
