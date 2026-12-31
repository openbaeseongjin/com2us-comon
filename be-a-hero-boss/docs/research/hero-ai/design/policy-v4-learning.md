# V4 자기 대전 연구 기록

**현재 본편의 AI를 유지한다.** 짧은 구간에서 신경망이 실제 게임 입력을 선택하고 보상으로 가중치를 바꿨다. 마을에서 출발해 스스로 장비를 만들고 마왕을 쓰러뜨리는 실력은 입증하지 못했다.

## 엔진과 학습기가 같은 선택을 계산하는가

마을과 사냥터에서 각각 6틱을 기록했다. 게임에서 고른 행동과 그때 허용된 여섯 단계의 선택지를 그대로 학습기로 넘겼다. 전투 능력을 고르는 경우도 넣었다. 이동이 여러 틱 이어지면 기억과 가치만 갱신하고, 같은 이동을 새 선택으로 세지 않는다. 구간이 끝나도 승자가 없으면 다음 상태의 가치를 이어받는다.

- 개인 PC에서 Node 26.15.0, Python 3.12.16, PyTorch 2.7.1+cu118을 사용했다. CPU와 GTX 1660 Ti에서 구조형과 CNN 결합형을 각각 검사했다. 행동 로그 확률의 최대 절대 오차는 0.00000048, 정책 가중치 기울기는 0.00000024 이하였다. 모델과 Adam을 복원한 뒤 한 번 더 갱신한 가중치가 같은 기기에서 정확히 일치했다.
- 초기에는 CNN 출력에 곱하는 가중치가 0이다. 한 번 갱신한 뒤 JS로 다시 읽어 비교했고 두 CNN 모두 기울기가 생겼다. JS의 역전파 비교 대상은 공간 특징을 받는 정책 부분이다.
- 네 자리 모두 맨손으로 북문에 들어갈 수 있었다. 같은 입력을 AI, 로컬, 원격 경로로 주면 45틱에 입장했고 마지막 행동을 대기로 바꾸면 입장이 취소됐다. 이 테스트에서 지정한 행동은 학습 자료에 넣지 않았다.
- 미학습 모델 네 자리로 Node와 Chrome 159 Worker를 비교했다. 128틱의 상태 해시가 모두 같았다. Chrome에서 평균 24.12ms, P95 35.49ms, P99 39.91ms였고 한 틱은 175.39ms가 걸렸다. 이 수치로 학습 모델의 모바일 성능이나 60FPS를 판정할 수 없다.

## 같은 횟수만큼 결정하게 했을 때

[첫 실험 기록](../../../../source/tools/policy-experiments/v4-decisions.json)은 시드 11, 23, 47에서 각각 120번 선택하고 PPO를 세 차례 갱신한 결과다. 각 갱신은 네 번의 선택을 담은 구간 10개를 세 번 학습했다. 평가는 별도 경기 heldout-v4에서 16틱 동안 진행했다. 같은 초기 장면을 여러 번 측정했으므로 독립적인 30판의 승률로 해석할 수 없다.

| 16틱 안에 일어난 일       | 학습 전 | 구조형 | CNN 결합형 | 기존 AI |
| ------------------------- | ------: | -----: | ---------: | ------: |
| 가까운 몬스터에 공격 적중 |    0/12 |   0/12 |       1/12 |   12/12 |
| 떨어진 전리품 획득        |     3/9 |    3/9 |        3/9 |     9/9 |
| 대장간에서 무기 제작      |     0/9 |    3/9 |        2/9 |     9/9 |

구조형의 학습 시간은 시드당 14.29~15.79초, 결합형은 18.58~22.44초였다. 두 실험을 같은 PC에서 병행했으므로 절대 성능 추정에는 쓰지 않는다. 별도 학습 라벨이나 강제 공격은 사용하지 않았다.

구조형 시드 11의 근접 사례를 같은 난수로 64틱까지 늘려도 네 자리 모두 적중하지 못했다. 처음 공격 버튼을 선택한 시점은 자리 순서대로 26, 28, 16, 3틱이었다. 초반에 다른 전리품을 향하거나 마을로 돌아가고 공격 형태만 바꾸기도 했다. 관찰 시간을 늘리는 것만으로 해결되지 않았다.

## 같은 시간 안에 학습했을 때

첫 실험은 무기 제작을 평가하면서 방어구를 만들어도 보상을 줬다. 두 번째 실험에서는 대장간 과제에서 무기를 제작한 경우만 보상을 줬다. [시드별 21초 비교](../../../../source/tools/policy-experiments/v4-time.json)는 게임 실행, 학습, 가중치 내보내기를 포함한다. 시작 전 평가와 저장 파일 백업은 제외했다. 제한 시간을 넘겨 끝난 갱신은 버렸다.

구조형은 시드마다 120번, CNN 결합형은 80번 결정했다. 구조형은 전리품 획득 3건, 결합형은 4건에 성공했다. 두 모델 모두 공격과 무기 제작은 성공하지 못했다. 실험 간에는 보상과 시간 조건이 함께 바뀌어 원인을 하나로 단정할 수 없다. 한 건 차이로 CNN을 채택하지 않는다.

## 콘텐츠가 바뀌면 얼마나 재사용할 수 있나

[별도 프로세스](../../../../source/tools/content-variant.mjs)에서 숲 벽과 두 몬스터의 위치를 옮겼다. 늑대와 도전자 기본 체력을 20% 높이고 새 무기의 기본 공격력에 5를 더했다. 특성의 의미와 배열 순서가 같아서 가중치를 그대로 읽을 수 있었다. 별도 [열 추가 검사](../../../../source/tools/check-content-migration.mjs)에서는 학습한 구조형에 새 특성 두 개를 추가했다. 실제 마을과 사냥터 32개 관측에서 기존 선택지 점수 146개와 기억, 가치가 모두 같았다.

[시드 11 전이 실험](../../../../source/tools/policy-experiments/v4-transfer.json)에서는 첫 실험의 구조형을 가져와 옵티마이저를 새로 만들었다. 비교 모델은 같은 시드로 가중치도 초기화했다. 각 모델에 같은 9개 기회를 주고 108번씩 선택하게 했다.

| 출발점       | 추가 학습 전 | 추가 학습 후 | 소요 시간 |
| ------------ | -----------: | -----------: | --------: |
| 기존 가중치  |          3/9 |          2/9 |   15.81초 |
| 초기 가중치  |          2/9 |          3/9 |   15.65초 |
| 기존 수동 AI |          9/9 |          9/9 | 학습 없음 |

기존 가중치로 시작한 모델은 공격 적중 한 건을 잃었다. 비용 절감이나 기존 실력으로 돌아오는 데 걸린 시간은 판단할 수 없다. 이 결과는 새 규칙이나 새 능력을 추가하는 경우까지 설명하지 않는다.

## 재현 방법

게임 개발 안내에 따라 의존성과 GameKit 0.82.0을 설치한다. 아래 명령은 source 폴더에서 실행한다. Python은 PyTorch가 설치된 별도 환경을 사용한다. Colab에서는 [검사 노트북](../../../../source/tools/content-preflight.ipynb)에 연구 커밋의 전체 SHA를 지정한다. 이번 검증은 개인 PC에서 진행했다.

```sh
python tools/content_train.py check --device cpu
python tools/content_train.py check --device cuda
node tools/check-content-unarmed.mjs
node tools/content-variant.mjs
```

첫 비교는 eda9c87, 시간과 전이 비교는 d68f256의 보상 설정을 사용한다. 아래는 한 시드의 예다. 시드와 모델마다 출력 폴더를 분리한다. 같은 폴더에 같은 설정으로 실행하면 저장된 갱신 횟수부터 이어간다. 실행 코드와 엔진이 달라졌을 때는 새 폴더에서 이전 current.json을 --warm으로 지정한다.

```sh
python tools/content_train.py train --dir ../runs/dynamic-11 --seed 11 --cases 12 --iterations 3
python tools/content_train.py train --dir ../runs/hybrid-11 --seed 11 --cases 12 --iterations 3 --hybrid
python tools/content_train.py train --dir ../runs/time-11 --seed 11 --cases 12 --iterations 12 --seconds 21
python tools/content_train.py train --dir ../runs/reset-11 --seed 11 --cases 12 --iterations 3 --variant
python tools/content_train.py train --dir ../runs/warm-11 --seed 11 --cases 12 --iterations 3 --variant --warm ../runs/dynamic-11/current.json
node tools/check-content-migration.mjs ../runs/dynamic-11/current.json
python tools/content_report.py ../runs/reset-11 ../runs/warm-11
```

## 공격을 따로 연습하면 한 판에서도 강해지는가

가까운 적이 있을 때 첫 적중에만 한 번 보상을 주고 쓰러지면 감점했다. 도중에 마을로 돌아가거나 전리품을 주워도 이 과제의 점수는 오르지 않는다. 입력 선택지는 그대로 뒀다. 네 자리에서 각각 난수를 세 번 바꿔가며 16틱씩 진행했다. 첫 갱신 후에는 기존 AI 두 자리와 이전 버전의 신경망 한 자리를 상대했다. 과거 모델은 파일 해시를 대조한 뒤 불러왔다. 시드 11은 두 번째 갱신 뒤 종료하고 저장한 상태에서 여섯 번째까지 이어갔다.

[한 번씩 평가한 기록](../../../../source/tools/policy-experiments/v4-encounter.json)에서는 12개 기회 중 학습 전 0회, 학습 후 3회 성공했다. [다른 경기에서 난수를 바꿔 반복한 기록](../../../../source/tools/policy-experiments/v4-replicas.json)은 각 행에 좌석, 반복 번호, 학습 전 성공 여부, 학습 후 성공 여부를 담았다.

| 학습 시드 | 학습 전 | 학습 후 |
| --------- | ------: | ------: |
| 11        |    3/32 |   13/32 |
| 23        |    3/32 |   11/32 |
| 47        |    4/32 |   13/32 |

같은 근접 상황에서 공격을 한 번이라도 맞히는 능력은 세 시드 모두 나아졌다. 이미 적 앞에 도착한 상태에서 시작하므로, 사냥터까지 가는 법이나 처치 능력은 이 숫자에서 알 수 없다.

[처음부터 치른 네 판](../../../../source/tools/policy-experiments/v4-races.json)에서는 시드 11의 모델 한 자리와 기존 AI 세 자리가 경쟁했다. 경기마다 다른 시드와 자리를 사용했다. 첫 번째 결과는 네 자리 모두 기존 AI로 진행한 같은 경기, 두 번째는 해당 자리만 교체한 경기다. 기존 AI는 비교한 자리에서 1승, 신경망은 0승이었다. 시간 초과와 적용되지 않은 입력은 없었다. 신경망은 한 판에서만 사냥터에 들어갔다. 네 판 모두 처치, 전리품 획득, 제작, 마왕 도전이 없었다. 네 판으로 승률을 추정하기에는 표본이 작지만 성장 경로가 끊긴 사실은 분명하다.

```sh
python tools/content_train.py train --dir ../runs/hit-11 --seed 11 --iterations 6 --skills encounter --cases 4 --capture 160 --decisions 16 --train-ticks 16 --replicas 3 --pool
node tools/content-skills.mjs --model ../runs/hit-11/initial.json --eval --replicas 8 --skills encounter --seed 8721 --seeds final-hit --capture-ticks 160 --run-ticks 16 --output ../runs/before.json
node tools/content-skills.mjs --model ../runs/hit-11/current.json --eval --replicas 8 --skills encounter --seed 8721 --seeds final-hit --capture-ticks 160 --run-ticks 16 --output ../runs/after.json
python tools/summarize_content_eval.py --pair ../runs/before.json ../runs/after.json
node tools/content-skills.mjs --baseline --seed 1093 --seeds race-unseen-a,race-unseen-b,race-unseen-c,race-unseen-d --skills travel --capture-ticks 1 --run-ticks 5200 --max-cases 4 --output ../runs/base.json
node tools/content-skills.mjs --eval --model ../runs/hit-11/current.json --seed 1093 --seeds race-unseen-a,race-unseen-b,race-unseen-c,race-unseen-d --skills travel --capture-ticks 1 --run-ticks 5200 --max-cases 4 --output ../runs/races.json
python tools/summarize_content_eval.py --pair ../runs/base.json ../runs/races.json
```

## 연습한 공격이 바뀐 사냥터에서도 통하는가

[두 번째 전이 실험](../../../../source/tools/policy-experiments/v4-hit-transfer.json)에서는 근접 훈련을 마친 세 모델을 같은 콘텐츠 변경에 적용했다. 보상을 처음 적중한 경우로 제한하고, 상대는 기존 AI 세 자리로 통일했다. 시드마다 16틱짜리 구간 12개를 두 차례 학습했다. 한 번 선택한 이동을 여러 틱 유지할 수 있어 384틱 동안 실제 결정 횟수는 초기화한 모델 154~177번, 재사용한 모델 221~287번이었다.

| 근접 과제 96회       | 추가 학습 전 | 384틱씩 추가 학습 후 |
| -------------------- | -----------: | -------------------: |
| 학습한 가중치 재사용 |           33 |                   39 |
| 같은 시드로 초기화   |            8 |                   10 |

세 시드 모두 학습한 가중치를 재사용한 쪽이 더 자주 맞혔다. 변경 전 37회와 같은 수준으로 돌아온 시점은 중간 평가가 없어 특정할 수 없다. 초기화한 모델은 두 번 갱신한 뒤에도 그 수준에 이르지 못했다. PC 부하와 행동 횟수가 달라 학습 시간 절감률은 제시하지 않는다. 공격 한 가지에서 확인한 결과라서 사냥부터 마왕전까지의 전이 효과는 아직 모른다.

재현할 때는 앞의 근접 학습 명령에서 --pool을 빼고 --variant를 추가한다. --capture는 200, --iterations는 2로 바꾼다. 새 폴더 두 개 중 한쪽에만 --warm으로 근접 학습의 current.json을 넘긴다. 반복 평가에서는 node 다음에 --import ./tools/content-variant.mjs를 넣고 --capture-ticks 200을 쓴다.

## 다음 실험과 배포 조건

시드 11의 학습 모델을 네 자리에 넣고 9틱의 이동 도중 저장한 상태에서 64틱까지 재생했다. 매 틱 바이트가 일치했고 초기 모델로는 같은 저장 상태를 불러올 수 없었다. 아래 명령으로 확인한다.

```sh
node tools/check-learned-replay.mjs ../runs/hit-11/current.json ../runs/hit-11/initial.json
```

다음 검증 대상은 마을에서 출발해 적에게 접근하고 처치한 뒤 전리품을 얻는 연속 구간이다. 출발과 접근을 학습한 뒤에도 근접 적중이 유지되는지 따로 측정한다. 지금은 FP32가 이 경로를 완주하지 못해 대규모 자기 대전과 배포를 보류했다. 학습 모델의 INT8 판단 품질, 실제 모바일 20TPS와 렌더링 60FPS, 멀티 기기 권한 이전은 아직 검증하지 않았다.
