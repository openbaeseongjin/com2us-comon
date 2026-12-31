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

## 추가 실증 (20:26 KST)

- 동일 룰, 별도 seed local-2 / 1360437623. 기록기 `1b929fea5b748531bb005c0bf9be477153a3a593`, build `d73dfed28c83`. 직접 키보드 조작으로 무장 없이 보스에 직행: 실제 도전 8초, 피격 3회, 십자 베기에 사망, 보스 체력 100%. 444틱 pre-state 및 모든 좌석 accepted inputs 444/444 일치, 132개 직접 입력 패킷. 원본 SHA256 `d634b350b64b302dc8eea576da772b2a70ac8c82efe5d2eac8475f5cadfbad4a`. 두 번째 성공 예시가 아닌 **실패 전략 기록**이다. 지도 학습의 정답으로 사용하지 않는다.
- local-1 연장 기록: 1,328틱 전체 pre-state 및 모든 좌석 accepted inputs 1,328/1,328 일치. 이전 성장 성공 시연 이후 그림자 개입으로 1회 타격(12 피해) 후 사망하여 마을 복귀. 원본 SHA256 `745efb23d0126b1b729f9c5c26fa6133d12ebfaacd93f0170371c48054e1fe4a`. 1,116틱 기록과 동일 경기로 독립 예시가 아니다.
- 실제 Colab CPU 런타임(torch 2.14.1+cpu, Node 22.23.5): GameKit vendoring 및 learner 준비 후 Python 25개 테스트 통과(73.58초), Node bounded reward 검사 통과. 기존 PPO와 auxiliary 계수 0일 때 parity, 비영 gradient 및 유한성, 체크포인트 복구 확인.
- 별도 프로세스로 실제 league 64틱 smoke generation 1 → resume → generation 2 실행 성공. 학습 128/256틱, 최대 drift 2.384e-7 / 4.768e-7, gradient norm 0.22566 / 0.167318. 두 경기 모두 제한 시간 종료, 제작·보스 피해·승리 0. 모델 성능 개선을 증명하지 않는다.
- CPU smoke 산출 ZIP SHA256 `cacdf4f72422157aecdf0380ad1d15f7f5c032ec5b36683dfb5c557382c89f82`, 로컬 다운로드 CRC 및 각 체크포인트 해시 일치. 실전 승리 모델로 승격하지 않는다.

현 단계의 데이터는 독립적인 성공 경로 1개와 실패 경로 1개이다. 성공 경로 데이터의 추가 수집 및 raw control action 표현의 훈련 가능성 검증이 우선이다. 실제 승리/held-out 평가 전에는 BC 또는 모델 승격을 진행하지 않는다.

### 실패 후 회복 전략까지 실제 시연

local-2의 동일 경기를 804틱까지 계속 직접 조작했다. 76틱 보스 입장, 256틱 사망, 460틱 지름길 유산 선택, 534틱 숲, 571~598틱 own hit 9회(총 115 피해), 598틱 own kill(늑대 spawn-0), 605틱 송곳니 2개, 677틱 귀환, 786틱 실제 무기 제작/자동 장착. 804/804틱 replay exact. SHA256 `87a635fedc5841fc50c41af234d47e979ff2df1cdc2bd45ec42e8991af38ff60`. 동일 게임/속도이며, 서로 다른 기록기 빌드의 두 원본은 모두 동일한 커밋 `1b929fea5b748531bb005c0bf9be477153a3a593` 검증기로 정확히 재생했다.

| 독립 경기 | 검증 틱 | own kill까지 field span | single-input 후보 | 실제 버튼 edge 포함 | exact forge |
| --- | ---: | ---: | ---: | ---: | ---: |
| local-1 (성장 시작) | 1328 | 577 | 204 | 41 | 1 |
| local-2 (사망 후 재성장) | 804 | 64 | 31 | 11 | 1 |

실패한 맨손 보스 입장은 segment 긍정 label에서 제외했다. field 후보는 동일 field excursion에서 실제 own kill까지만 뽑으며 개별 행동 최적성은 보장하지 않는다. 출처와 독립 seed가 다른 두 파일의 gate에서 모두 own kill→pickup→forge와 replay 통과하지만, exact field macro/ability label은 여전히 미달하여 기존 macro BC는 실행하지 않는다. 원시 입력 후보는 별도 low-level head 검증 대상으로 남긴다.

### 무장 재도전: 실제 보스 대응 일부 성공

local-2 동일 경기의 1,279틱 연장 기록. 995틱 무장 보스 재입장, 1046틱 첫 피해 17, 돌진/낙인에 40씩 피격, 1174틱 십자 베기 release 이후 추가 체력 피해 없이 생존, 1223틱 피해 53, 1239틱 피해 98, 1247틱 실제 parry 이벤트, 강인도 붕괴 후 연계. 7회 boss hit 총 263, 보스 HP 96.3%, 자기 HP 20/100. **보스 승리 아님**. 성공한 점프/패링/다운 공격 구간 후보와 실패 패턴을 분리해야 한다. 정상 속도 exact replay 1,279/1,279, 458 직접 입력 패킷, SHA256 `bcbe4cf451cea34c6297f80d45985ed490afd30a7c9b6944e52c33f25fce6707`.

Raw field 입력 후보 구성: local-1 204개 중 이동 21개, 공격 edge 31, guard edge 10 (heavyHeld 10); local-2 31개 중 이동 5개, 공격 edge 11. 두 경기에는 field dodge/jump/heavyPressed positive label이 없다. 전체 버튼을 일괄 BC하면 대부분 false가 되므로 label support별 gate와 단순 class prior 비교가 필요하다. 직접 보스 대응 데이터는 별도 phase이며 field 성공 label과 합치지 않는다.

### 초기 모방학습 가능성: 별도 raw-control neural probe

실제 V4 study 모델 g000012는 structured-only (CNN 미사용) 체크포인트다. 기존 JS inference의 GRU128을 *동결*한 상태로 전체 관측 시퀀스를 순서대로 통과시킨 후, 실제 성공한 사냥 구간에서 single-input 204개(local-1 train), 31개(local-2 held-out)를 추출했다. 128→16(tanh)→12 head, 50회 고정 full-batch Adam, train-only scaling/support. 미관측/복수 패킷은 정답으로 사용하지 않고, 실제 label 양·음이 각각 5개 미만인 버튼도 손실에서 제외한다. 방향 벡터는 이동한 경우만, 조준은 sin/cos로 학습한다. 이 실험은 조건부 조작 표현 가능성 확인이며, 패킷 발생 결정이나 온라인 적용/자기대전 actor 경로는 아직 구현하지 않는다.

| held-out, 동일 31개 | train prior | 일반 BC probe | class-balanced BC probe |
| --- | ---: | ---: | ---: |
| heading 평균 각도 오차 (°) | 54.86 | 11.36 | 15.51 |
| attack average precision | .355 | .590 | .677 |
| attack recall | 0 | 0 | .727 |
| attack false positive rate | 0 | 0 | .350 |
| moving recall | 0 | 0 | 1.000 |
| moving false positive rate | 0 | 0 | 1.000 |

일반 학습의 공격 확률은 순위를 일부 학습했지만 threshold .5에서 실제 선택이 0이다. class-balanced는 공격 11개 중 8개 탐지, 비공격 20개 중 7개 오탐, 이동은 모든 샘플을 이동으로 분류하여 실패했다. validation에 field guard/heavyHeld 양성 0개이므로 해당 능력의 recall은 측정 불가하다. 특히 단 두 경기로 범용성 또는 플레이 능력을 주장할 수 없다. 더 다양한 성공 시연과 충분한 실제 양·음 행동, 동일 seed 평가가 필요하다. 원본·embedding·probe params/report는 개인 PC에 보존했으며 런타임에는 미반영이다.

### 세 번째 독립 전략: 폐허 → 잉걸 심장 → 영혼석 제작

local-3 / seed 1343660004, recorder·verifier `1b929fea5b748531bb005c0bf9be477153a3a593`. 34틱 폐허, 잉걸 바위 spawn-7 직접 520 피해, 444틱 own kill, 451틱 심장 1개 획득. 도전자와 추가 경쟁 사냥에서 139 피해를 주었지만 rival이 처치·드롭 회수했다. 1080틱 체력 57 귀환, 1194틱 잉걸 영혼석 제작·자동 착용(치명타 +6%). 총 직접 사냥 38회 적중·659 피해. 본 경기 승리는 시연하지 않았다. 정상 속도 exact 1,218/1,218틱, 551 직접 입력 패킷, SHA256 `74e076a67245413c68250bdeb7c4500b4752f7b9b8fc76da9e4a214b714d11ab`. 성공한 첫 kill field span 410틱, single-input 182개(이동42, 공격48, heavyHeld4, dodge1, jump1, 나머지 양성0). 점프 후 실제 피격이 있었으므로 일괄 정답으로 취급하지 않는다.

### 더 엄격한 기준선과 외부 검증

훈련에 사용한 local-1은 그대로 두고 추가 독립 local-3에 같은 128→16→12 모델을 적용했다. 일반 BC 공격 AP .497 (prior .264), balanced AP .543, recall .146, FPR .090. 이동 balanced recall 1.0, FPR .886으로 여전히 부적합. 일반 BC 평균 조준 60.52° (prior 95.91°).

단순 train prior보다 실제 현재 각도를 유지하는 인과적 기준선이 정당하다. 소스 각도 규약(heading = actor angle + π/2)에 맞춰 pre-state self.headingCos/Sin만 사용해 계산했다.

| 경기 | single packets | 현재 각도 유지 MAE | 일반 probe MAE | 실제 방향 변경 >15° |
| --- | ---: | ---: | ---: | ---: |
| local-1 train | 204 | 8.68° | 6.32° | 19 |
| local-2 validation | 31 | 0.87° | 11.36° | 0 |
| local-3 external validation | 182 | 4.95° | 60.52° | 14 |

local-3 방향 변경 14개만 따로 보면 현재 각도 유지 46.08°, 모델 82.03°. 따라서 앞선 54.86→11.36°는 단순 train prior 대비 가능성 확인일 뿐 유효한 실제 조준 개선이 아니다. **현 raw head는 NO-GO**. 추후 방향 변경/이동 시작·종료/행동 시점을 직접 label하고, 현재 자세·관측 대상 상대 좌표의 대칭성을 활용한 residual 표현을 검증해야 한다. 그대로 보스/자기대전에 적용하지 않는다. 또한 폐허→영혼석은 실제 성장의 유효 경로지만 현재 auxiliary 성장의 제작 항은 weapon forge만 평가한다. 다양한 장비 성장 경로 자체를 평가에서 배제하지 않는 ablation 후보이며 terminal 승리와 별도 지표는 유지한다.

### 성장 보상 검증: 무기뿐 아니라 실제 장착 장비

3개 인증된 최신 원본의 pre/post 상태를 기존 보상 및 실험적 `equipped-gear-v2`로 다시 평가했다. 기존 기본값 `weapon-v1` 유지, 새 CLI 옵션 `--long-horizon --no-practice --growth-objective equipped-gear-v2`에서만 바뀐다. +0.40은 실제 자신의 제작 이벤트 뒤 해당 장비가 실제 장착되었을 때 경기당 한 번, 장착 반복·사망 후 복구로 추가 지급하지 않는다. 종결 승리 +1/-1/3과 보스 채널, 맨손 경로는 불변. 좋은 장비나 승리 확률의 실제 가치는 별도 검증이 필요하다.

| 인증 경기 | 장비 | 기존 성장 | 대안 성장 | 보스 진행 |
| --- | --- | ---: | ---: | ---: |
| local-1 / 1328 | 한손검·방패 | 1.0000 | 1.0000 | 0 |
| local-2 / 1279 | 한손검·방패 | .88594 | .88594 | .03653 |
| local-3 / 1218 | 잉걸 영혼석 | .6000 | 1.0000 | 0 |

기존 성장 지표는 경기 단위 누적이며 동일 생애 체인을 보장하지 않는다. 별도 source audit는 사망 경계에서 재고 출처를 지우고 pre-state drop ID/owner/born, 실제 own kill, 실제 bag 소비와 장착을 추적한다. 3경기 모두 동일 생애 자신의 처치로 생성된 재료만 소비한 제작임을 확인: local-1 fang drop12/13 (kill716→forge1089), local-2 사망256·부활445 후 fang drop17/18 (kill598→forge786), local-3 heart drop9 (kill444→forge1194). 정상적인 타인 처치 드롭 회수는 게임에서 유효하며, 출처를 알 수 없는 재료는 감사에서 own로 간주하지 않는다. 경기 단위 보상에는 여전히 생애가 섞일 수 있으므로 이 출처 감사와 혼동하지 않는다.

- 장착된 영혼석/무기, 미장착 제작, 나중 장착, 경쟁자 제작, 중복/재장착, 사망 전 미장착 제작 소실, 사망 후 재제작, 맨손 승리 Node fixture 통과.
- 실제 같은 seed/동일 frozen g000012 일반 race 800틱, v1/v2 모든 non-auxiliary step 데이터 800/800 및 결과 정확 일치, illegal=0. 해당 두 run은 own hunt hit/kill/pickup/forge 모두 0, 양쪽 보상 [0,0]. 동작 변경 없음만 확인되었고 개선 증거는 아니다.
- 두 objective의 rollout은 구분하고 learner에서 혼합을 거부하며 기존 checkpoint 호환성은 소스 rules fingerprint로 보호한다. 이전 Colab CPU smoke는 v1 구조 검증이며 이번 variant에 대한 PyTorch 재개 실증은 아직 하지 않았다.

### 실제 입력 타이밍과 목표 단위 모방학습 (2026-12-31)

`manual-control-embedding.mjs --all-field` 및 `manual_timing_probe.py`로 패킷 개수를 실제 행동 개수와 혼동하지 않도록 수정했다. 권위 시뮬레이션은 마지막 held packet을 적용하고 동일 틱 edge를 OR하며, 패킷이 없는 동안 held 상태는 10틱 timeout까지 지속한다. 세 독립 기록의 field 연속 pre/post 1,994틱을 검사해 전부 일치했다. 세 own kill field 구간 1,051틱 중 무패킷 587틱(그중 이동 지속 127틱), 복수 패킷 47틱, timeout 0틱. 이동 시작/정지 각각 21, 이동 방향 변경 32, 조준 변경 8, heavy hold 시작/정지 각각 24, 공격 edge 97, heavy edge 24, parry 13(한 경기만), jump 1/dodge 2(한 경기만).

1경기씩 통째로 제외하여 fixed 50 epochs 비교: 동결 GRU, self feature, 두 입력의 결합을 각각 일반/Balanced BC로 비교했다. 일반 공격 recall은 3경기 전부 0. Balanced GRU의 공격 AP는 .099/.452/.305 (각 prior .061/.172/.124), recall .829/.727/.784이나 FPR .638/.396/.362로 높다. self feature 또는 결합도 일관된 개선이 없었다. 타이밍 head는 온라인 학습 후보로 승격하지 않는다.

별도 `manual-goal-evidence.mjs`는 실제 접근·획득·제작 결과 또는 공격 시작 이후 직접 준 피해를 기준으로 당시 합법·가시 후보의 intent/target에만 부분 label을 부여한다. 버퍼만으로 시작된 공격, 이전/새 공격이 교차하는 틱의 hit, 복수 피격 대상, 불법 또는 미가시 후보는 제외한다. 서로 다른 목적으로 모호한 경우 intent 또는 target mask를 제한한다. 하위 행동(방향, 스킬, 지속, variant) label은 전부 false. 실제 raw 단위의 유일한 동일 macro라고 주장하지 않는다. local-1/2의 804-prefix/3에서 19/8/22 labels (성공 공격 시작 15/4/18), 총 49개. 고립된 실제 경기에서 얻은 evidence이며 fixture는 학습에 미사용.

`manual-goal-bc.mjs`로 기존 실제 FP32 ContentPolicy의 intent와 targetQuery 6,321개 파라미터만 학습(encoder와 나머지 actor head 동결); 실제 후보 tuple 및 frozen hidden을 사용하고 원본 ContentPolicy 점수 parity를 1e-7 미만으로 확인했다. local-1/2 train 27개, 독립 local-3 holdout 22개, intent-balanced 35epochs 고정. 훈련 intent 11/27→27/27, conditional target 17/23→22/23, joint 7/23→22/23. holdout intent 7/22→7/22, conditional target 18/19→18/19, joint 6/19→4/19로 일반화에 실패했다. Candidate SHA256 `f240c24e1e6610601a6bac70dbe84e90ac1e5661d505c4a8a9cd1fd149c43ba6`, 실전 반영 대상 아님.

같은 seed와 seat, 동일 초기 해시, 동일 게임 규칙·상대 3개 production bot, 최대 5,200틱 종료 조건의 일반 race 4쌍 (seeds 17401–17404, seats 0–3, 보조 목적·학습 없이 고정 모델):

| 지표 | 기존 체크포인트 | 부분 목표 BC |
| --- | ---: | ---: |
| 실제 승리 | 0/4 | 0/4 |
| own kill | 1 | 0 |
| own hunt hit | 52 | 61 |
| own hunt damage | 1015 | 1203 |
| pickup | 4 | 2 |
| forge | 0 | 0 |
| boss damage | 167 | 133 |
| illegal action | 0 | 0 |
| 누적 episode ticks | 11222 | 8522 |

대전 종료 시점은 각 경기의 정상 승리 조건으로 다르므로 누적 건수를 동일 tick budget 효율로 해석하지 않는다. 각 seed/seat의 full race matched pair에서 승리 개선 없이 성장 성과도 줄었다. **학습 후보 NO-GO**, 본편·공개 main·배포 불변. 다음 검증은 동일 계열 공격 반복으로 label 수만 늘리지 말고 독립 시연에서 목표 선택 이유와 이동→공격→회수→제작→보스의 실제 성공 전환을 더 다양하게 확보하는 데 집중해야 한다. 긴 자기대전 시작 전 실제 독립 경기에서의 자기 성장과 승리 개선을 재검증한다.
### 장기 결과 예측의 독립 경기 사전검증

행동 정확한 label이 부족해 frozen GRU의 미래 결과 예측 능력도 별도 검사했다. 장기 전략 학습에 시간 추상화가 유용하다는 이론적 근거는 [Sutton et al., 1999](https://doi.org/10.1016/S0004-3702(99)00052-1), 고수준/저수준 정책이 같이 변할 때의 학습 문제는 [Nachum et al., 2018](https://arxiv.org/abs/1805.08296), 전략적 opening 분포를 조건으로 주고 league와 imitation을 병행한 사례는 [AlphaStar](https://deepmind.google/blog/alphastar-grandmaster-level-in-starcraft-ii-using-multi-agent-reinforcement-learning/) 참고. 본 게임의 기존 `strategy-options`는 후보 request 전부를 반복하는 wrapper이고 목표를 조건으로 별도 neural low-level policy가 매 tick 판단하는 계층 구조와는 다르다. 장기 옵션 강제 실행을 기본 전략으로 탑재하지 않는다.

`manual_outcome_probe.py`는 각 독립 시연 최신 1328/1279/1218틱 전부의 인증된 pre-state와 frozen FP32 GRU128을 사용한다. 20틱 간격으로 향후 100/400틱 실제 누적 equipped-gear-v2 보상의 합을 label로 사용하되, 마지막 확인 post-state를 넘어가는 window 전부 제거한다. 관찰 시점까지의 잔여 one-shot 보상 기회만 입력, 이후 outcome 값은 target에만 넣는다. 한 경기 통째로 제외, 동결 self68·GRU128·결합의 tanh16 head 50epochs 고정. 비교는 train-only phase별 잔여 보상 비율 prior (phase가 없다면 train 전체), 결과량 MAE/MSE 및 positive AP. 이 head는 시연자의 유한구간 행동 결과 예측으로서 on-policy value나 승리 예측으로 간주하지 않으며, export하지 않는다.

| 성장 예측 기간 | 독립 경기 sample 수 | phase prior MAE | self head MAE | frozen GRU MAE | self+GRU MAE |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100틱 (5초) | 62/59/56 | .115/.132/.090 | .181/.218/.128 | .237/.340/.169 | .268/.287/.109 |
| 400틱 (20초) | 47/44/41 | .261/.287/.155 | .270/.325/.185 | .296/.358/.246 | .296/.431/.230 |

3개 독립 경기 모두 단순 phase prior가 MAE 우세 (100/400틱, 6/6 fold). 개별 결과 발생 순위(AP)는 일부 경기에서 더 좋지만 결과량과 다른 경기에서 일관되지 않다. 보스 실제 피해가 있는 독립 시연은 한 경기뿐이므로 양성 경기 3개(2개 train + 1개 holdout) gate를 충족하지 않아 보스 head 학습 자체를 건너뛰었다. 승리 자료도 0. **반복 window를 독립 경기로 세지 않는다.** 모델을 장기 학습에 추가하거나 새 가중치를 배포할 근거가 부족하다. 수집 우선순위는 더 많은 독립 성공/실패 보스·그림자·무기/영혼석 성장 전략과 중도 목표 변경 사례다. 평가 보고서 `comon-manual-outcome-probe-v1.json`은 개인 PC에 보존했다.
### 네 번째 독립 시연: 경쟁 처치와 분신 개입

local-4 seed 1326882385, 실제 UI 독립 경기 1107틱, SHA256 `3ac6be14f7be7765ffbf7beecf29ded0d576396a82b77269de7968862ff50c2f`, verifier `1b929fea5b748531bb005c0bf9be477153a3a593` 기준 pre-state와 전체 좌석 실제 입력 1107/1107 exact. 122틱 숲 입장, 도전자 spawn-3에 4회 89 피해(다른 경쟁자도 피해를 줌), 447틱 own final kill, 454틱 본인 처치 드롭9/10 검 조각 2개 회수, 628틱 귀환(체력75). 이번에는 양손검 4조각 또는 창 송곳니2+조각2 제작을 확인했으나 보유 재료 부족으로 제작하지 않았다. 상대 붉은 용사의 보스전 진행을 보고 801틱 분신 입장, 964/1008틱 각각 12 피해, 1089틱 분신 소멸. G 복귀 입력을 시도했지만 실제 `shadowResult.reason=dead`이므로 자발적 복귀 성공이라고 label하지 않는다. 본체는 체력75/100, 검 조각2, 아직 경기 진행 중. 착용 장비/제작/승리 0. 기존 세 경기와 합계 4,932틱.

`manual_defense_evidence.py`는 raw accepted `parryPressed`와 실제 post `parryMs` 상승, 이후 `hunt-hurt.guarded=true`, guard 사용 및 flash를 결합해 성공 방어 label을 보수적으로 귀속한다. 버튼만 눌렀거나 접촉이 없던 시도를 오답으로 단정하지 않는다. 네 경기 23회 field parry edge 중 직접 activation 15회, 성공 방어 확정 3회(2개 경기): local-1 492→495, 591→592 각각 rush 피해2(해당 경기 미가드9); local-4 243→244 cleave 피해3(미가드11). 버퍼/미활성/실제 접촉 없는 경우 따로 보존. 분신 피해는 자신의 `damageDealt` 증가 및 최종 `shadowResult` 사유로 확인. local-1 hit1/12피해/dead, local-4 hit2/24피해/dead. 둘 다 성공적 분신 생존·복귀나 상대 처치로 간주하지 않는다. `comon-defense-evidence-v1.json` 저장, logic-only fixture3개 통과. 실제 공격/가드와 귀환의 자료 다양화에는 기여했으나 장비 제작까지 이어지는 네 번째 성장 체인은 미완료. AI 모델 및 본편에는 변화 없음.
### 네 번째 시연 종료 및 자료의 명시적 성공/실패 분리

같은 local-4 경기를 재개하여 정상 종료까지 직접 조작했다. 2,119/2,119틱 pre-state 및 모든 좌석 입력 exact, SHA256 `9ae47611903f17643c6e90c8fa0a30403ec3b08f7d8d57251fd7c736d9e2caa0`, seed 1326882385, 618 actual assistant packets, 59 movement commands. 1,107틱 prefix는 이 경기와 별개 데이터로 세지 않는다. 붉은 용사(`player/ai/1`)가 2119틱에 실제 승리, 시연자는 패배. 1231틱 숲 재입장, 1565틱 경쟁자 소유 송곳니 1개 회수, 1862/1876틱 경쟁자 소유 검 조각 2개 확보, 2102틱 양손검 제작 및 자동 장착 확인. 자기 처치로 얻은 검 조각2와 경쟁자 드롭2를 소비하였으므로 전체 재료 자급으로 주장하지 않는다. 최종 자체 피해 28, 사망0, own final kill1, own hunt hit5/116 피해, pickup5, forge1, shadow24 피해, own boss damage0. 양손검 제작은 성공했지만 상대 승리까지 17틱(0.85초)밖에 남지 않아 해당 **장기 경기 전략은 실패**이다. 첫 번째 사냥 후 상대 보스에 분신 개입한 판단은 국소 피해를 만들었지만 승리는 만들지 못했다.

`manual_defense_evidence` 최신 4경기 26개 field parry edge, 직접 activation18, 실제 성공4(2개 경기). local-4 추가 rush 1495→1498 피해3. full4 `comon-defense-evidence-v2-full4.json`. `manual_dataset_index.py`로 네 고유 seed, 5,944틱, 61개 국소 outcome prefix labels(19/8/22/12), guard 성공4, 실제 종료 패배1/미종료3/승리0을 단일 인덱스에 저장(`comon-manual-dataset-index-v1.json`, SHA256 `36115574408ee2d57c169473b6d068e1f820c761237a889b5bad7a038715bdb4`). 자료에는 원본/인증/투영/목표/보상 SHA와 life별 자력·상대 재료 출처, phase spans, 성공 사건, 종료 reward가 분리되어 있다. 승리하지 않은 경기의 local success를 승리 전략의 정답으로 승격하지 않으며, 미종료는 패배 -1/3으로 채우지 않는다. local4의 마지막 제작 시점도 명시적으로 terminal까지 남은 시간을 기록했다.

기존 1/2-prefix로 학습한 모델 SHA 동일 `f240c24...`, 이전에 보지 않은 local-4 12 labels에서 intent 4/12→6/12, conditional target 6/9→7/9, joint 2/9→3/9로 일부 개선. pickup 0/2→2/2, forge 0/1→1/1, combat 2/5→1/5. 이 모델은 실제 matched 4판 승리0, 이전 local-3 joint6/19→4/19였으므로 새 단일 경기의 소량 label 점수로 승격하지 않는다. outcome predictor는 네 경기 leave-one-out의 100/400틱 8 fold 중 phase prior MAE7/8 우세; 400틱 local2에서만 self MAE .315→.289. 새 heldout local4 100틱 .094(phase) vs .207/.246/.236, 400틱 .182 vs .259/.250/.256. Boss head 여전히 양성 경기1이어서 skip.

### 신경망 목표 유지와 하위 조작의 분리 실험

기존 1/12/36 combat span은 intent, target뿐 아니라 조작 방향·능력·variant 전체를 그대로 계속 선택한다. 실전 direct play에서는 같은 적을 추적하면서 조작을 반복 변경한다. 연구 전용 `goalPrefixOptions:true` (combatOptions 필수)는 기존 네트워크가 매 option 시작에서 스스로 선택한 combat intent/target/span을 유지하되, 그 기간 현재 legal tuple의 동일 prefix/duration에 대해 기존 conditional neural heads가 방향·능력·variant를 다시 선택한다. 고정된 목표를 코드가 지정하거나 스크립트로 행동을 공급하지 않는다. 목표가 사라지거나 phase가 달라지면 기존 일반 신경망 선택으로 돌아간다. 원본 manifest 기본 false, 실제 본편 빌드 미변경. 이 방식은 기존 actor log probability와 다르기 때문에 `league-game`에서 이 flag 모델을 learner seat로 쓰는 요청을 명시적으로 거절하며, 올바른 PPO 학습 probability/mask 계약 없이 학습하지 않는다.

실제 자연 encounter에서 같은 초기 네트워크·seed의 첫 선택 exact 일치, 동일 목표 및 span 35 tick 지속하면서 하위 조작 26종 선택, 유효 후보/target disappearance 재선택, mid-span save/restore 36tick byte-exact, 기존 전체 tuple 반복 test35tick도 통과. 이는 동작 표현과 결정적 재생 검증이지 숙련도 개선이 아니다. 실제 800틱 같은 seed17405 ordinary smoke에서 초기 해시 동일, illegal0, baseline/prefix own hit·kill·pickup·forge·boss damage 전부0이고 피해0→20, prefix reactive444틱; NO-GO. 별도 4 seed/seat matched full race를 이어 검사한다.
4 independent ordinary full races per variant (seed17406–17409, seats0–3, same initial hash per pair, 3 fixed production bots, max5200 ticks, no practice, no training). Baseline→prefix: wins0/4→0/4, own kill0→0, hunt hit58→51/damage1403→1371, pickup9→4, forge0→0, boss damage272→321 (서로 다른 경기에서 발생), falls2→3, illegal0→0. Natural race ticks 10,422→8,490 (종료 길이 다름), prefix reactive4,482 ticks. 실제 숙련도/성장/승리 개선이 없으므로 **NO-GO**. 현 네트워크에 매 tick 하위 선택을 허용하기만 해서는 좋은 장기 목표나 전투 타이밍을 배우지 못한다. 연구 flag와 검증 도구만 남기고 실제 학습이나 runtime 승격을 금한다. 다음은 자연적으로 도달한 동일 전략 분기에서 분신 개입과 장비 성장 선택의 실제 결과 차이를 직접 시연하는 것이 유용하다. 시연의 공통 prefix를 똑같이 재생 또는 검증된 checkpoint restore로 복구할 수 있어야 하고, 두 continuation은 하나의 독립 경기 family로 묶어야 한다. 전체 race 승리 판정은 그대로 유지한다.
동일 분기 proof manual-fork-proof.mjs로 local-4 실제 800틱을 원래 accepted input과 모든 좌석 입력/상태가 일치하도록 재생했다. tick800 pre-state SHA256 885bad030b80806840363c1ce1f03514f25bcd7fbbdcd568523a750a63e3167c, engine checkpoint hash2628703075, player village HP75·shard2, opponent challenge1. 실제 다음 입력은 shadow join; 당시 legal intent support [0,1,10]에 travel도 있다. 별도 compact prefix comon-manual-fork-local4-t800-v1.json은 800틱 replay setup이고 새로운 직접 시연이 아니다. UI restore·대안 실제 조작은 아직 검증하지 않았으며 독립 경기 수는 4 그대로이다.

### 동일 상태 전략 분기: 분신 개입 vs 성장 (22:19 KST)

Research recorder `385f1ee4b5717d8402b968f06b6f4fef00530b06`의 로컬 전용 fork 기능으로 원본 local-4의 800틱 prefix를 실제 runtime에 재생했다. 동일 seed 1326882385, 동일 seat, 동일 801틱 직전 관측. 관측/accepted 전체 좌석 입력/rawEvents 각각 800/800 exact, 원본 2,119/2,119 및 분기 2,118/2,118 pre-state와 accepted 전체 입력 replay 검증 완료. 분기 이후 직접 UI만 조작했다. 원본 SHA256 `9ae47611903f17643c6e90c8fa0a30403ec3b08f7d8d57251fd7c736d9e2caa0`, 분기 SHA256 `3afeb04505d84f13dba2c6793ea9e2e67b3d5c4a196aa68272750dd57e238bed`.

| 전략 | 양손검 제작/착용 | 종료 체력 | 분신 피해 | 마왕 도전 | 최종 |
| --- | ---: | ---: | ---: | ---: | --- |
| 분신 개입 후 성장 | 2102틱 (105.1초) | 72 | 24 | 0 | 패배 2119틱 |
| 성장 지속 (분신 없음) | 2057틱 (102.85초) | 49 | 0 | 0 | 패배 2118틱 |

두 전략 모두 자기 처치로 얻은 검 조각 2개와 상대 처치 전리품 2개로 제작했다. 분기에서는 1299틱 상대 송곳니, 1829틱 상대 검 조각 2개를 획득했다. 분기는 직접 조작 1,318틱 추가이며 복원한 800틱은 새로운 시연으로 세지 않는다. 독립 경기 family 4개, 직접 관측/입력 총 7,262틱. 상대 마왕 처치로 두 경기 모두 종료되었으므로 단순 성장 선택을 선호 label이나 성공 label로 만들 근거는 없다. 두 분기는 반드시 같은 train/holdout family에 속해야 한다. 제작이 45틱 앞당겨졌으나 생존 체력이 감소했고, 보스 도전과 승리 개선이 없으므로 **NO-GO**. 
