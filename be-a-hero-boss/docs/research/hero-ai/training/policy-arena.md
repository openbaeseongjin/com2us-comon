# 장기 전략 위에서 마왕전의 다음 입력을 학습한 결과

**새 모델이 처음부터 플레이해 마왕을 쓰러뜨렸다.** 단, 창으로 이긴 경기에서는 마왕전 관측과 선택이 1,607틱 모두 훈련 자료와 일치했다. 새로운 상황에서도 이길 수 있다는 증거는 아직 부족하다. 연구 브랜치에만 둔다.

## 무엇을 검증했나

[이전 전략](../design/policy-strategy.md)은 사냥과 제작을 연결했지만 마왕전에서 3.2~8초씩 공격을 유지했다. 첫 피해를 주면 탐색이 끝날 수 있어 승리까지 이어지는 판단을 충분히 배울 기회가 없었다.

이번에는 기존 근접 전투 32회에서 성공 13회를 지키고, 기존 네 경기에서 적어도 두 번은 사냥과 제작을 거쳐 무장 도전하도록 목표를 정했다. 마왕전 생존과 피해가 이전보다 늘고 학습에 쓰지 않은 경기에서 승자가 되는지도 확인했다. 훈련 중 저장 상태를 복원해 찾은 승리는 평가에서 제외했다.

| 같은 조건으로 비교한 네 판씩                                                                 | 무장 도전까지 연결 | 마왕전 생존 합계(틱) | 마왕에게 준 피해 합계 |  승리 |
| -------------------------------------------------------------------------------------------- | -----------------: | -------------------: | --------------------: | ----: |
| [기존 비교 경기](../../../../source/tools/policy-experiments/arena-paired.json)              |              2 → 2 |        1,522 → 4,826 |        2,596 → 15,885 | 0 → 1 |
| [새 시드](../../../../source/tools/policy-experiments/arena-fresh.json)                      |              2 → 2 |        1,522 → 4,918 |        2,596 → 16,075 | 0 → 1 |
| [한 명을 과거 신경망으로 교체](../../../../source/tools/policy-experiments/arena-mixed.json) |              0 → 0 |        1,298 → 1,824 |         1,998 → 5,914 | 0 → 0 |
| [지형·장비·몬스터 변경](../../../../source/tools/policy-experiments/arena-shift.json)        |              0 → 0 |        1,534 → 3,875 |        3,190 → 11,728 | 0 → 0 |

각 행은 기존 전략망과 최종 후보의 결과다. 같은 경기 ID, 자리, 난수, 초기 상태 해시와 입장 전 이벤트를 대조했다. 네 자리를 한 번씩 맡겼고 매번 나머지 세 자리는 같은 상대가 조작했다. 양쪽 모두 0틱에서 시작해 5,200틱을 한도로 삼았다. 입력 거부나 시간 초과는 없었다. 생존 시간은 도전 입장부터 사망 또는 승리까지 합산했다. 재도전 횟수가 달라지는 조건에서는 각 기록의 pairedFirstAttempts가 양쪽이 모두 입장한 판의 첫 도전만 비교한다. 분신에게 준 피해는 뺐다.

- long-a와 goal-ice에서 57틱에 사냥터에 들어가 몬스터 세 마리를 처치하고 전리품 여섯 개를 얻었다. 644틱에 창을 만들고 676틱에 입장해 피해를 받지 않고 2,283틱에 이겼다.
- long-c에서 한손검으로 준 피해는 1,052에서 2,503으로 늘었지만 결국 쓰러졌다. long-b와 long-d는 맨손으로 도전해 각각 3,065와 3,117을 기록했다.
- 기존 [근접 전투 검사](../../../../source/tools/check-strategy-retention.mjs)의 성공 13개와 실패 19개가 그대로 유지됐다. 네 판의 마왕전 입장 전까지는 전략망이 고정돼 있어 앞 단계의 약점도 그대로 남았다. 특히 콘텐츠를 바꾼 네 판에서는 한 번도 무기를 만들지 못했다.

## 승리와 일반화를 구분한 방법

평가용 [조작 정책](../../../../source/tools/arena-policy.mjs)은 현재 화면에서 알 수 있는 전투 상태, 무기 성능, 상대 위치와 공격 정보, 직전 조작과 유지 길이를 입력으로 받는다. 경기 시각, 좌석, 난수와 훈련 파일은 주지 않는다. 상대 키는 관측 행과 합법 대상을 연결할 때만 쓴다. 매 틱 기존 입력 유지, 새 이동·버튼 조합, 공격 형태 전환에 점수를 매기고 현재 선택 가능한 대상 중 하나를 고른다. 경고나 체력 조건으로 방어를 강제하지 않는다.

goal-ice는 훈련에 쓰지 않은 경기 ID다. [재검사](../../../../source/tools/check-arena-replay.mjs)에서 경기 종료 후 신경망에 들어간 특성과 대상 행, 선택을 창 훈련 자료와 대조했다. **1,607개 중 1,607개가 같았다.** 시드만 바꾸면 같은 초반 상황이 나타날 수 있다. 따라서 두 번의 승리를 서로 독립적인 전술 발견으로 세지 않는다. 상대와 콘텐츠를 바꾼 두 검사의 결과도 함께 봐야 한다.

## 탐색과 학습

[Option-Critic](https://arxiv.org/abs/1609.05140)에서 행동을 끝낼 시점을 학습하는 아이디어를, [Expert Iteration](https://arxiv.org/abs/1705.08439)에서 탐색 결과를 별도 신경망으로 학습하는 방법을 참고했다. 여기서는 유지와 새 입력을 한 분류 문제로 풀었다. 실제 학습 손실은 탐색이 찾아낸 행동과 대상에 대한 교차 엔트로피다. 기초 GRU와 전략망은 갱신하지 않았다.

1. [훈련 전용 탐색](../../../../source/tools/boss-search.mjs)은 한 명에게 이전 전략을 맡기고 세 명은 기존 AI로 둔다. 자연 입장 뒤 같은 상태에서 서로 다른 합법 입력을 시도한다. 모든 후보에서 원래 엔진이 네 자리를 함께 진행한다.
2. 후보를 비교할 때 마왕과 자신의 체력 변화, 기력과 거리 변화를 본다. 체력을 잃는 후보는 승리한 경우를 제외하고 탐색 중 되돌아간다. 유망한 조작을 다음 탐색 후보에 넣으며 막히면 과거 상태로 돌아간다. 이 과정은 실제 플레이에서 실행되지 않는다.
3. [창](../../../../source/tools/policy-experiments/arena-demo-spear.json) 1,607틱과 [한손검](../../../../source/tools/policy-experiments/arena-demo-sword.json) 1,626틱을 먼저 학습했다. 그 뒤 [맨손](../../../../source/tools/policy-experiments/arena-demo-bare.json) 2,142틱을 추가하고 앞의 자료도 함께 학습했다. 맨손 훈련 초기에 두 판은 2,400틱 안에 도전하지 못해 전투 자료를 얻지 못했다. 세 훈련 경로를 모두 실제 엔진으로 다시 실행해 승리를 확인했다.
4. [추가 관측 실험](../../../../source/tools/policy-experiments/arena-jitter.json)에서는 훈련 때만 분신 관측 요약을 같은 경기의 앞뒤 여덟 틱 안에서 섞었다. 고정한 개발 경기에서 승수는 그대로였고 총 피해가 13,757에서 13,025로 줄었다. 두 번째 모델을 유지했다.

[모델 해시와 검증 요약](../../../../source/tools/policy-experiments/arena-summary.json)에 학습 경로별 비용과 표본 해시를 기록했다. JS에서 5,375개 훈련 선택을 재현했다. 마왕전 679틱에 조작 기억과 공통 월드를 복원하고 799틱까지 비교해 다섯 번의 행동 변경을 포함한 저장 상태가 매 틱 일치했다. 기존 마을과 사냥터의 4인 신경망 롤백 검사도 통과했다.

## 재현 방법

source 폴더에서 실행한다. 아래 예시는 셸 환경 변수 표기다. BASE는 [기존 전략](../design/policy-strategy.md)의 두 번째 모델로 SHA-256은 350e23d73000fc1c9f386a6d47e424469477f75ae18cfceb96867d218603e58f다. OUT은 저장소 밖에 만든 폴더다. 개인 PC에서 Node 26.15.0과 PyTorch 2.7.1+cu118을 사용했다. 첫 학습은 CPU, 추가 학습은 GTX 1660 Ti에서 실행했다. 실행 환경이 다르면 학습 결과가 달라질 수 있다.

```sh
E=tools/policy-experiments
node tools/boss-search.mjs --model "$BASE" --resume "$E/arena-demo-spear.json" --samples "$OUT/spear.rows"
node tools/boss-search.mjs --model "$BASE" --resume "$E/arena-demo-sword.json" --match training-sword --seat 2 --samples "$OUT/sword.rows"
node tools/boss-search.mjs --model "$BASE" --resume "$E/arena-demo-bare.json" --match training-bare-c --seat 3 --samples "$OUT/bare.rows"
python tools/arena_train.py "$BASE" "$OUT/arena1.json" "$OUT/spear.rows" "$OUT/sword.rows"
python tools/arena_train.py "$BASE" "$OUT/arena2.json" "$OUT/spear.rows" "$OUT/sword.rows" "$OUT/bare.rows" --device cuda --warm "$OUT/arena1.json" --decay --lr 0.0015 --epochs 1050
node tools/check-arena-replay.mjs "$BASE" "$OUT/arena2.json" "$OUT/spear.rows" "$OUT/sword.rows" "$OUT/bare.rows"
node tools/check-strategy-retention.mjs --model "$OUT/arena2.json" --output "$OUT/retention.json"
SEEDS=goal-ice,goal-moon,goal-fern,goal-rain
node tools/strategy-race.mjs --model "$BASE" --seeds "$SEEDS" --ticks 5200 --trace --output "$OUT/prior.json"
node tools/strategy-race.mjs --model "$OUT/arena2.json" --seeds "$SEEDS" --ticks 5200 --trace --output "$OUT/new.json"
node tools/compare-boss-races.mjs "$OUT/prior.json" "$OUT/new.json"
```

새 경로를 찾으려면 아래처럼 실행한다. budget은 게임 전체의 제한 시간이 아니라 후보 탐색에 쓰는 틱 수로, 마지막 묶음을 평가하고 종료한다. 탐색이 끝나도 승리하지 못할 수 있다.

```sh
node tools/boss-search.mjs --model "$BASE" --match arena-train-a --seat 0 --seed 11 --span 20 --width 9 --budget 38000 --output "$OUT/search.json"
```

다음 검증에서는 실제 자기 대전에서 분신의 합류 시점과 장비가 달라져 실패하는 상태를 수집하고 거기서 다시 탐색한다. 이때 기존 승리 경로와 달라진 관측에서 회복하고 이기는지를 별도로 센다. 현재는 일반화, 모바일 20TPS와 60FPS, 멀티 기기 권한 이전, 양자화 판단 품질이 충분히 검증되지 않아 배포하지 않는다.
