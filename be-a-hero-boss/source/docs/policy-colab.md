# Colab 전략 RL 연구·학습 실행 계약

## 결론

현재 개인 PC에서 실제 게임 시뮬레이션과 모델 추론의 비용을 측정하고, 본 학습에서는 **한 개의 정상 Colab 노트북 런타임 내부** CPU의 여러 headless match와 GPU의 PyTorch 학습기를 분리하는 방식을 우선 선택합니다. 다른 컴퓨터로 연결하거나 외부 분산 클러스터를 구성하지 않습니다. Colab 세션이 아직 실제 GPU를 할당하지 않았으므로 생성 가능한 기종, 메모리, 처리속도를 확정하지 않습니다.

[공통 Colab 지침](https://github.com/byh-playground/bloom-reference/blob/main/knowledge/colab.md)과 [GameKit 모션 노트북](https://github.com/byh-playground/bloom-gamekit/blob/main/modules/motion-training/colab.ipynb)은 특정 REF fetch, 격리 환경, 의존성 설치, 합성 검증 뒤 실제 입력, 결과·커밋·설정 다운로드를 사용합니다. 여기서는 같은 재현/검수 절차를 따르며 전략 신경망 자체를 모션 학습 모델과 공유하지 않습니다.

## 비교한 실행 방식

| 방식                                      | 이점                                                     | 문제                                                        | 판단           |
| ----------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------- | -------------- |
| 기존 JS 수치 학습                         | 동일 연산으로 참조 미분 및 결정론 검증 가능              | 단일 CPU 학습 및 큰 배치의 GPU 미사용                       | 작은 검증 전용 |
| Node 실제 시뮬 + PyTorch 단일 GPU learner | 기존 물리·규칙 재사용, GPU sequence 학습, 로컬 파일 배치 | JS↔PyTorch 레이아웃/확률 검증 필요, CPU가 병목일 수 있음    | 우선           |
| GPU 중앙 actor 및 비동기 learner          | inference batch 증가 가능                                | old policy 차이, 통신 및 off-policy correction, 복잡한 재현 | 먼저 제외      |
| 엔진을 Python으로 재구현                  | 다른 학습 프레임워크 연결 쉬움                           | 기존 판정/롤백과 달라지는 SSOT 위험                         | 제외           |

## 동일 모델의 두 실행 환경

1. `RecurrentPolicy`는 브라우저/Node용 기준 JS 추론과 작은 미분 검증망입니다.
2. Python의 PyTorch 모델은 동일 flat Float32 배열 배치를 사용합니다. self/entity encoder, masked pooling/pointer, custom GRU update 식 및 six-head prefix 조건부 확률과 critic을 일치시킵니다. 일반 torch.nn.GRU의 기본 공식이 동일하다고 가정하지 않습니다.
3. 실제 추론 fixture를 두 환경에서 실행합니다. 숨은 상태, value, 선택 head 확률 및 합산 log probability가 허용 오차 내에 있어야 합니다. 같은 가중치에서 수집 직후 PPO ratio가 1에 가까운지도 검사합니다.
4. 제품은 GPU 학습 후 export한 고정 FP32 가중치를 기존 JS 런타임에서 실행합니다. 훈련과 평가의 수치 오차는 기록하되 Node/Chrome 결정론, 동일 입력 tape의 rollback state/events byte equality는 별도로 통과해야 합니다. [PyTorch 수치 정확성](https://docs.pytorch.org/docs/stable/notes/numerical_accuracy.html)은 동일 CPU/GPU에서도 비트 단위 동일 결과를 보장하지 않는다고 설명합니다.

## 데이터 경계와 재개

- 하나의 Colab 런타임에서 CPU 예산을 확인한 뒤 1, 2, 4 worker를 실제로 비교합니다. Node worker는 동일 GameKit pin 및 실제 createSessionHost 경로를 사용하고, 같은 rollout 버전의 가중치를 경기 내내 고정합니다. 비동기 정책 버전을 섞지 않습니다.
- 학습용 배치: schema/model hash/matchId/seed/seat, self/개체 FP32 tensor, entity mask, 각 선택의 조건부 legal mask 및 entity pointer map, factor id, decision 여부, 실제 수행 틱수, reward, old logp/value, episode termination과 chunk 시작 hidden. 지속 동안 관측은 매 틱 기록합니다. Actor loss는 모델이 선택한 시점만, critic 및 recurrent state는 필요한 전 시점에 적용합니다.
- 후보 전체를 각 시점에 직렬화하기보다 선택한 prefix마다 legal mask를 저장하면 확률 재계산에 충분하며 입력 선택 가능성은 검수 시 전체 후보로 비교할 수 있습니다. GPU minibatch는 32~64 연속 관측을 묶고 패딩·episode 경계·burn-in을 관리합니다. 각 시점 무작위 섞기는 피합니다.
- V3.1 self142 + 24×40 entity = 1102 FP32 scalar, 약 4,408B/step + mask 24B, six-head legal mask 최대87B, factor IDs 및 reward/old logp 메타데이터 등 약 4.6KB/record 추정. 1M records 전량 RAM 적재(약 4.6GB) 대신 수천~수만 record chunk로 처리합니다. sparse zero/mask 압축 및 파일 쓰기 시간과 불필요한 world clone 비용도 계측합니다. 이 수치는 원본 수집 형상 추정이며 실제 파일 용량은 실측합니다.
- batch는 동일 runtime 임시 폴더의 typed binary shards와 해시 manifest로 저장하고 learner가 완료한 버전만 atomic checkpoint에 반영합니다. 세션 외에는 model weights, optimizer state, trainer RNG/iteration, opponent pool, rollout config/schema, 학습 곡선, 환경 SHA 및 manifest를 저장합니다. 중단된 batch는 이전 완료 checkpoint부터 동일 seed로 재생성할 수 있어야 합니다.
- Colab의 세션 수명, CPU/GPU 종류/할당은 비보장입니다. [공식 FAQ](https://research.google.com/colaboratory/faq.html) 및 Reference 규칙에 맞춰 실제 할당과 사용률을 기록합니다. 외부 분산, SSH, 자동 keepalive, notebook UI 우회 및 유료 구매는 사용하지 않습니다.

## 검수 순서

- **G0 연산 계약:** Node 기준 합성/실제 observation fixture, PyTorch CPU 및 실제 할당 GPU parity·ratio·gradient, optimizer 재개. Colab 노트북 `tools/policy-preflight.ipynb`는 이 단계만 실행합니다.
- **G1 표현 계약:** 실제 V3.1 관측 alias/비공개 정보 불변성과 모든 위협 capacity, action 표현력, 과거 region 기억, 실제 engine checkpoint/rollback, Node/Chrome 동일 추론.
- **G2 비용 및 후보 비교:** 같은 observation/action/reward/실제 데이터와 평가 예산에서 3층 MLP 및 entity-GRU를 비교. 현재 정책에 대한 실제 사냥/제작/선택/방어, 보스 성능 계측과 1/2/4 worker throughput, IPC/serialization, GPU minibatch p95를 기록하여 유효 모델을 선정합니다. 단순 교사 분류 정확도와 loss는 승격 기준이 아닙니다.
- **G3 본 학습:** 충분한 표현력과 실제 단계별 조작 능력 검수 및 측정 가능한 속도 확보 후만 자기 대전 학습을 시작합니다. 초기 계획은 실측 속도를 토대로 100만 decision 단위의 재개 가능한 진행; 실제 독립 seed와 자리 교환 평가, 정체/퇴화/불법 행동 감시. 기존 정책보다 성능 개선한 모델에만 후속 검수를 수행합니다.
- **G4 제품:** 기존 게임 규칙 그대로, 실제 개인 PC에서 20TPS/60FPS, 화면에서 실제 사냥/보스/분신/헌납/장비 선택, 멀티 롤백, CI·배포검수까지 완료한 모델만 승격합니다. Colab 연산 속도는 게임 FPS 증명으로 사용하지 않습니다.

근거: [SEED RL](https://arxiv.org/abs/1910.06591) 및 [Sample Factory](https://proceedings.mlr.press/v119/petrenko20a.html)는 CPU rollout과 batch inference/learner 분리의 효율 근거입니다. 본 게임의 자원 및 검증 범위에 맞춰 초기에는 같은 버전 동기 PPO를 선택합니다. [CleanRL recurrent PPO](https://docs.cleanrl.dev/rl-algorithms/ppo/)의 sequence mini-batch와 episode reset을 참고합니다. 기존 4 AI headless 경기 실측은 413TPS이지만 Colab 속도 보장값이 아닙니다.

## 2026-12-30 actual managed Colab preflight

The owner-side browser ran the pinned ed515541db771f8fa3bae978269338cd0eafe4d5
notebook on a free Tesla T4 (15,360 MiB), 2 logical CPU, RAM 12.67 GB and
Torch 2.14.1+cu130. System venv ensurepip failed; the isolated uv setup
replacement succeeded (committed 5a85216). Five CPU gates ran in 58.0 s
including full authority input expressivity, recurrent numerical gradients,
rollback and real four-peer takeover. The actual field observation/inference
p95 was 3.3867ms; all-nine-monster stress 4.6303ms. Existing baseline actual
298.2 TPS (1193 decisions/s) versus untrained V3.1 210.5 TPS (842 decisions/s)
on different game phases is not a strict same-path speed ratio.

| JS/PyTorch fixture                            |      CPU |       T4 |
| --------------------------------------------- | -------: | -------: |
| 249112-param policy log probability max error | 2.384e-7 | 4.768e-7 |
| PPO ratio-1 max error                         | 2.384e-7 | 4.768e-7 |
| Weight gradient max error                     | 5.960e-8 | 3.725e-8 |
| Optimizer resume max error                    |        0 |        0 |
| Cold forward+backward, B=2,T<=3               |  119.0ms |  753.0ms |

T4 is not automatically faster for this tiny batch. This run is a numerical
and runtime contract pass only, not a gameplay training pass. The original
18-entry evidence ZIP SHA256 is 2e558f8f687a22b95ce7a2ae8ea667bd6733fd68a8e62c7cdeb8f4a3bfef68b5.
Versioned sanitized result is tools/policy-experiments/colab-preflight-ed51554.json.
The broader actual rollouts and any new architecture remain separate gates.

## Quantized runtime export gate

Train and checkpoint canonical FP32. After an actual learned and held-out
validated policy exists, use separate natural replay calibration (no human
personal data) and export INT8 candidate with semantic schema/model hash,
layer scales, calibration/action-agreement report and strict JS/WASM kernel
version. PTQ first, QAT only if evidence demands it. Colab T4 availability
and speed do not establish CPU/mobile browser latency; perform actual
same-path native replay/20TPS/60FPS and peer rollback verification on
the target. See policy-content-stability.md. No quantized model promotion
from tiny controlled numeric checks alone.
