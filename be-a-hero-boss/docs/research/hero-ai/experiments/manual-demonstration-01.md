# 직접 플레이 시연 01: 사냥 → 회수 → 제작

2026-12-31 연구 전용 결과. 사용자 요청에 따라 에이전트가 실제 브라우저 조작을 수행했다. 본편 0.16.0 및 기존 AI는 수정하지 않았다. 아직 모방학습/자기대전 승격 근거가 아니다.

## 원본과 재생 검증

| 항목                | 값                                                                 |
| ------------------- | ------------------------------------------------------------------ |
| 본편 기준           | `07715f57d570bce14b4cea21f9ed6e752eca7d80`, GameKit 0.87.5         |
| 기록기              | `286c2755171fa32e2a5291ef0245ab097ed4396f`, build `942f3fc208f3`   |
| 재생 검증기         | `9e5f742cc71f9864712b296d04d50a6ba4fb7403`                         |
| Match / seed        | local-1 / 1377215242                                               |
| 기록 길이           | 1,116틱, 55.8초 논리 시간, 실제 UI 10× 느린 연구용 시계            |
| 독립 정상 속도 재생 | pre-state 1,116/1,116, 4석 accepted inputs 1,116/1,116             |
| 실제 직접 입력      | 385 packets, 이동 39 commands                                      |
| 원본 SHA256         | `dc2a9619a85d544abd3838a6c743f4ac21ac5c45f7b3a6b15f04cf2da00d6038` |
| 종료 상태           | 자진 기록 중단, 승자 없음, 체력 33; 완주/승리로 간주하지 않음      |

다른 3석은 기존 게임 AI이며 학습 정답에 포함하지 않는다. 같은 match의 370/428/612틱 부분 저장은 독립 에피소드가 아니다. 원본 21,797,724 bytes 및 검증 증명서, projection, report는 PC에 별도 보존했다.

| 실제 결과                                |        틱 |
| ---------------------------------------- | --------: |
| 잿빛 숲 입장                             |       139 |
| 첫 유효 타격                             |       458 |
| 19회 타격, 누적 피해 260, 늑대 self kill |       716 |
| 송곳니 2회 회수                          | 723 / 790 |
| 마을 귀환                                |       947 |
| 한손검과 방패 제작 및 자동 장착          |      1089 |

처음 조작의 상당수는 실패했다. 카메라 heading이 0인 상태에서 클릭 위치는 타깃 지정이 아니었으며, 실제 게임 UI `V` 사냥감 보기로 조준 후 잽/어퍼컷/가드를 사용하여 성공했다. 실패와 성공을 구분한다. UI에서 가드 피해 감소를 확인했으나 이를 `hunt-parry` 이벤트 횟수로 간주하지 않는다.

## 행동 표현의 실제 반례

기존 FP32 V4 study g000012 기준 1,116틱을 exact macro projection으로 검사했다. no-command 752, lossy 320, multi-command 21, unsupported 10, equivalent 12, exact 1. **field의 정확한 macro label은 0개**다. 실제 제작 패킷은 exact 1개이며 same-tick 실제 forge event 때문에 직접 분류할 수 있다. 이전 travel anchor에서 forge가 불가능했다는 이유로 이 정확한 한 라벨을 제거하던 결함만 수정했다. 앞선 이동은 여전히 forge 라벨이 아니다.

별도 raw-control projection은 정확한 순서의 원본 입력을 유지한다. 단일 field input packet 271틱, 그중 명시적인 공격/가드/점프/회피 edge가 포함된 44틱; heading은 연속값과 sin/cos 및 존재 mask, move x/y, 독립 button bits로 표현한다. 이것은 **표현 가능한 시연 입력**이지 모두 전문가 정답이라는 뜻은 아니다. 다중 packet은 손실 없이 보존하지만 단일 packet head에 강제로 투영하지 않는다. no-command는 idle이라고 라벨하지 않는다.

`manual_demo_bc.py --mode segment` report-only: `replayVerified=true`, `ownKillPickupForgeChain=true`, exact forge label 1. Field macro/ability label 미달 및 독립 validation episode 없음으로 데이터 gate는 실패했다. BC는 시작하지 않았고 모델 승격 없음.

## 장기 가치의 별도 보상

기존 승패 +1 / -1/3, gamma=1 유지. 연구 race의 별도 보상 채널은 growth와 bossProgress다. Growth는 같은 생명의 최대 own hunt 피해 비율(.15), 첫 kill(.20), 첫 pickup(.25), 첫 weapon forge(.40)까지만 증가하며 총 1로 제한한다. 반복 이동/입장/사냥으로 점수를 무한 누적하지 않는다. Boss progress는 실제 본인의 최고 보스 피해 비율 0~1로 제한한다. 무기 제작하지 않은 승리도 그대로 승리다. 이는 순수 PBRS의 최적정책 보존 정리를 주장하는 보상이 아니라 독립 보조 목적이며 최종 대조 평가에서는 실제 승패만 기준으로 한다.

- 이 시연의 인증된 post-state 1,115개에서 growth=1, bossProgress=0. 사냥/회수/제작 시점에서만 기록 증가, 21개 양의 reward tick. 실제 학습에 사용한 것이 아니다.
- 별도 정규 race 400틱(동일 V4 checkpoint, 상대 및 seed): auxiliary off/on 모델 행동·상태·승패 trace 400/400 동일, illegal=0, 채널 합계 [0,0] (그 run은 적중/성장 없음). 동작 불변성과 reward 유효성은 확인했으나 향상 성능을 뜻하지 않는다.
- 학습용 `LongHorizonPPO`는 기존 GameKit packed window 및 optimizer update를 기반으로 승패 critic과 성장/보스 critic 2개를 분리하고, actor advantage에 각각 0.10을 곱한 보조 항을 더하는 실험안이다. 학습 전용 head는 추론 모델로 export하지 않으며 승패 critic 자체는 그대로다. 종료 bootstrap=0, 시간 절단은 실제 마지막 hidden으로 별도 bootstrap한다. 단위 return 테스트와 Python 구문 검사는 통과했다. 실제 PyTorch gradient preflight는 진행 중이며 학습 성능 미검증.

다음: 서로 다른 seed의 직접 시연으로 두 번째 성장 경로 및 맨손 조기 도전/경쟁자 개입 기회를 기록한다. 순수 raw control head의 실제 행동 표현과 전략 목표 label을 각각 검증한 뒤, 동일한 초깃값·실제 tick·학습량의 BC/PPO 비교 및 held-out 경기에서 실제 제작/도전/승리 향상을 확인한다. 현 시점은 데이터/보상 연구이며 모델 승격과 본편 배포는 금지한다.
