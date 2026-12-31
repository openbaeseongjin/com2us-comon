# BE A HERO 용사 AI 연구

**최신 결론 (2026-12-31)**: 독립 T4 학습·정규전 48판 완료. 사냥 후속타 3/16 → 14/16 → 14/16, 세 조건 모두 승리·무기 제작 0. 추가 학습의 승률 향상 미입증으로 본편 적용은 하지 않는다. 다음 연구는 사냥 → 회수 → 제작 → 보스 진입의 연결과 완료 능력이다. [정규전 결과·체크포인트 검증](experiments/encounter-study.md)에서 증거와 제한을 확인한다.

**직접 플레이 연구 (2026-12-31):** [첫 성장 시연 및 장기 보상 실증](experiments/manual-demonstration-01.md). 실제 사냥·회수·제작 성공과 정확한 재생 검증을 완료했으나 학습·승격 전 데이터 gate는 미달이다.

| 폴더                        | 목적                                     |
| --------------------------- | ---------------------------------------- |
| [design](design/)           | 관측, 행동, 모델 설계와 학습 이전의 결정 |
| [training](training/)       | 자기 대전, Colab, 학습 실행 및 승격 절차 |
| [experiments](experiments/) | 실험 결과·재현 근거·원시 비교 데이터     |

아래는 이전 연구의 인수인계 기록이다. 현재 설계나 채택된 정책과 혼동하지 않는다.

**현재 학습은 [메인 자기 대전](training/policy-league.md)에서 시작한다.** 아래는 초기 관찰 구조와 탐색·모방학습의 실험 이력이다. 당시 모델을 새 학습의 정답으로 사용하지 않는다.

## 1. 가장 중요한 고객 의도 (이 문서가 인계 기준)

사용자는 기존 수동 AI가 좌석별 고정 준비 시간, 조건문, 강제 실수, HP 구간 같은
인위적인 규칙으로 움직이는 것을 원하지 않는다. 사람과 동일한 게임 규칙과 입력 경로에서
실제 신경망 강화학습 정책이 사냥·성장·제작·장착·도전·헌납·분신 및 이동/공격/회피/방어를
판단해야 한다. AI는 상용 게임 AI 개발자 입장에서 고객 의도 → 외부 조사 → 구조 설계 →
실증 → 개선을 자율 진행한다. 결과가 나오기 힘든 타협된 구조에 학습 시간을 쓰지 않는다.

- 별도 자기대전으로 지속 학습·배포. 사람 플레이 데이터 수집 없음. 한 판 모델 가중치는 고정.
- 신경망이 전략/조작을 선택. 경로 변환, 충돌, 장비 비용, 합법 행동 마스크, 전투 판정은 게임 엔진.
- 기존 수동 AI는 incumbent/opponent 평가용. 학습 모델의 강제 실수, 좌석 시간표, scripted fallback 금지.
- 게임 콘텐츠가 계속 바뀐다. 새 무기/재료/몬스터/지역 때문에 고정 shape가 깨지고 처음부터
  재학습하는 비용을 줄일 것. 개별 ID ordinal 대신 의미 descriptor·관계·동적 pointer, 의미 기반
  저해상도 CNN, feature semantic ID와 함수 보존 migration. 새 의미/기능은 명시적 migration 및 학습,
  재학습 절대 0이나 무조건 zero-shot을 약속하지 않는다.
- 실제 개인 PC/모바일 20TPS, 60FPS 보간, 싱글·멀티 동일 규칙/롤백 결정성. 회사 PC 금지.
  실제 추론에 양자화 고려: FP32 canonical 학습, INT8 후보, strict JS/WASM deterministic.
- 별도 Colab 학습은 BLOOM Reference 방식, GPU 할당 실측/재현 가능한 체크포인트. 대규모 학습
  전 구조와 실제 게임 능력 검증; 실패한 연구 모델은 본편에 배포하지 않는다.

## 2. 위치 및 작업 상태

팀 repo https://github.com/openbaeseongjin/com2us-comon
연구 브랜치 [feature/self-play-policy](https://github.com/openbaeseongjin/com2us-comon/tree/feature/self-play-policy).
개인 PC 작업 폴더: C:/projects/com2us-comon-selfplay/be-a-hero-boss/source.
기준 public main 73e3c5e, v0.9.1. 연구 브랜치는 main에 머지/Pages 반영하지 않았음.
기존 장착 슬롯/헌납/전투/즉시 AI 출발 등 보존. 다른 팀원 변경 건드리지 말 것.

인수인계자는 먼저 [AGENTS.md](../../../../AGENTS.md), [게임 인계](../../management/handoff.md), [작업 큐](../../management/todo.md), [제품 PRD](../../product/), [팀 작업 흐름](../../../../.agents/skills/project-workflow/SKILL.md), 최신 BLOOM Reference
(class-first, quality, CI, worker) 및 GameKit lock 확인. 이 문서가 사용자 의도/실험 결론 SSOT;
상세 구현 문서의 각 버전은 섞지 말 것.

## 3. 실험 이력과 중단 이유

| 버전      | 구조 / 실제 학습                                                                                                  | 결과                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| V1        | 128→48→98 + critic, 11,043 params; BC 6,592×4, PPO4판 11,894 transitions                                          | BC51.3%; heldout 4 rotated seats win0, forge0, attempt0, pickup.50 vs BC.75; 실패 |
| V2        | 150→48→124,13,373 params; BC28,840×16, learned 1/4/8tick options, PPO4판/6 natural checkpoints 11,895 transitions | BC73.7%; 8 learner 입장.55–2.85s, forge평균2, 2/8 boss attempt, win0; 구조 부족   |
| V3.0      | entity-GRU128, 128self+16×40,245,264params                                                                        | 4,767 실제 field samples, loot4 cap 초과6회, 설계 보완                            |
| V3.1      | 142self+24×40, GRU128,249,112 params, six conditional masks                                                       | 표현력/권위/rollback/Colab numerical preflight PASS; 본학습 없음                  |
| V3.1 MLP3 | 동일 입출력,160→128→128,252,768 params                                                                            | 동등 용량 대조군; JS finite-diff, 실제 rollout bridge; full 학습 없음             |
| V4        | core68 + ragged N×96 tokens, relation/target+ability dynamic pointer, GRU128, semantic CNN optional               | 콘텐츠 개수 변화 shape 고정, actual runtime/INT8 preflight; 본학습 없음           |

V2 실제 150개 모두 동일한 feature alias 반례: 분신이 멀리 spawning vs 근접 windup50ms,
지역 Lv1→6. 신경망 뎁스를 늘려도 입력이 구별하지 못함. 사용자 본학습 보류 및
구조 우선 재검토 요청. V1/V2 checkpoint+실패 보고는 [tools/policy-experiments](../../../source/tools/policy-experiments).
기존 BC 정확도와 scripted teacher projection 성공은 learned skill과 별개.

## 4. 상세 문서 및 실제 증거

- [V3.1 observation contract](design/policy-observation-v3.md): exact 142/24×40 fields, scale,
  local threat9+3, local loot6, generic map dots, memory; actual teacher projected 13,152/13,152
  legal choices, 11,469 exact, actual full race 3,288ticks winner. 표현 가능성이지 학습 성과 아님.
  V3.1 rollback/peer takeover exact, Node/Chrome64/64 checkpoint.
- [MLP vs GRU architecture comparison](experiments/policy-architecture-comparison.md): 동일 관측·행동·용량,
  실제 stage outcomes와 동일 sample/wall-clock budget 평가 예정. V3.1 PyTorch bridge/actual binary
  rollout, macro continuation actor mask와 bootstrap. 실제 비교 학습 미실시.
- [natural skill evaluator](experiments/policy-skill-evaluation.md): baseline 실제 unmodified checkpoint에서
  평가 seat 제어를 넘겨 actual field/hunt+loot/forge/offering/boss/defense/shadow 결과 확인.
  Tiny smoke incumbent travel2/2 hunt1/2. missing opportunity=uncovered. 현재 V3.1 evaluator,
  후속 V4 adapter 추가 필요.
- [content-stability model direction](experiments/policy-content-stability.md) 및
  [V4 descriptor/action schema](design/policy-content-space.md): immutable semantic feature IDs,
  core68, ragged N×96, 인벤토리/재료/장비/효과/관계/능력/랜드마크, owner/target dynamic keys.
  실제 region/shadow/recovery alias 구분. 숨은 원거리 종류/HP/개인 수집 정보 비노출.
  synthetic catalog 추가/삭제/재배치 기존 row bytes 및 relation exact, shape 고정.
  VisibleKind ordinal 제거. 실제 54 loot 모두 합법 pick-up target, pointer>47, 기존
  V3.1 legal packet subset 보존. 새 engine mechanic은 명시적인 descriptor/command adapter 필요.
- Shared FieldRoutePlan 단일 prepare source-to-corners visibility/distance 재사용.
  실제 4,460 waypoint exact; clean public main vs research worktree 동일 4 AI full game
  3,296 ticks authority checkpoint byte-exact. 생산 룰 변경 없음, 기존 회귀 통과.
- Semantic raster: global56×40 field40wu/cell, local48×48 world10wu/cell ±240;
  stable 11 channel valid/blocked/self/rival/hostile/resource/portal/interact/warning origin,
  target, area. Public map dots/current visible warning. 실제 field/castle warning 125/290 local
  cells. No future RNG or physical hit oracle. 2× depthwise-separable stride2 layers.
  Positional 3×3×8 bins + pooled64→136/raster, 총272. 동일 entity 상태 left/right danger
  구분, semantic channel reorder/added zero-column surgery exact. Visible new rows may
  legitimately change attention/probability.
- Resolution actual 100 field snapshots: global56×40 marker overlap30/4031, 28×20
  87/4031 & 21.7% high-res blocked samples missed; local48×48 8/161, 24×24 12/161 &
  6.7% missed. 현재 56/48 우선, 실제 학습 결과로 축소 결정. GT 충돌판정 아님.
- V4 dynamic structured 241,969 params, hybrid incl both CNN243,927, same capacity band V3.1.
  Shared descriptor/relationship encoder + GRU128 + dynamic target/ability conditional heads.
  small synthetic finite-difference max7.36e-6. Untrained actual authority 4 seats 64ticks
  structured vs hybrid initial spatial zeros (same exact logits), match/queue/streams exact
  and active macro tick11→64 rollback exact. Different model identity rejected.
- Optimization: exact immutable descriptor bytes/relations cache bounded, collision checked;
  gradient uncached; terrain-only geometry cache invalidation (shortcut/geometry, copy isolation),
  dynamic hazards always regenerated, same-tick prepare once. Actual prepare P95 4.845→2.144ms,
  stationary warm dual terrain .491→.067ms. Actual same four-field simultaneous group 22×3,
  fixed V3.1 P95 8.03ms, dynamic cold37.00→cache22.08, hybrid cold54.42→cache32.84, max36.89.
  Paired authority+snapshot overhead field P95 6.39; combined estimate dynamic24.86, hybrid37.51,
  hybrid max52.31. Mixed baseline authority 146ms single spike independently.
- **Actual native Chrome Worker 4 neural authority** natural baseline t57 all field takeover,
  original match state unchanged (only input provider and memory initialized): Node/Chrome159.0.8154.113
  SHA256 128/128 exact. Chrome mean21.47/P95 29.34/P99 41.41/max161.13ms, >50=1/128,
  accelerated 46.58TPS; Node mean23.50/P95 33.92/P99 38.21/max80.93, >50=1/128,42.55TPS.
  Actual world-step, not 60FPS rendered/mobile/long-duration or learned skill. 50ms spike uncovered.
- **INT8 arithmetic** actual 48 natural views, chronology 24 calibration/24 disjoint heldout,
  4 phases,24 dense layers. W8A8 JS scalar vs strict WASM SIMD byte exact hidden/value/
  logp/scores/action. FP32 vs W8A8 365 logits RMSE.002758/max.014904, value max.004537,
  hidden max.002693, greedy/fixed seeded sample disagreement0/24 each, activation clips260/661344=.0393%.
  Uncached prepared input 72 calls FP32 mean4.867/P95 7.157ms, JS INT8 4.587/6.096,
  WASM SIMD 2.542/3.352. theoretical packed weight967,876→265,552B(-72.56%), padded270,488,
  WASM heap262,144/module235B; original research retained FP32 copy. Actual compact controller
  export subsequently excludes FP32 dense weights, includes per-channel scales, retained embeddings,
  provenance/source/calibration hash. JSON484,696 vs FP324,187,095 bytes (-88.4%, JSON representation).
  Actual 4 seats×48 ticks INT8 JS vs strict WASM/cache and cold fallback rollback exact.
  Heldout full controller with cache 24 views first P95 FP326.517/JS5.706/WASM5.591,
  warm P95 FP324.459/JS4.898/WASM4.804; warm speed advantage not established; first mean3.93→3.30,
  warm3.20→3.06. No learned quantized policy quality or real-mobile validation.
  Current quantized checkpoint is synthetic/untrained, not a deployable product model.

## 5. Colab and learner pipeline

[policy-colab.md](training/policy-colab.md), [V3.1 preflight notebook](../../../source/tools/policy-preflight.ipynb),
[V3.1 MLP/GRU actual rollout bridge](../../../source/tools/policy-architecture-preflight.ipynb).
Pinned REF, GameKit/BLOOM Reference, isolated uv0.10.12 + Python3.12 + nodejs-wheel24.14.1,
npm ci/vendor. Normal free Colab only; no external distributed sessions/keepalive/purchase.
Actual T4 GPU 15,360MiB, 2 logical CPU, RAM12.67 GB, Torch2.14.1+cu130.
Source ed51554 original V3.1 CPU/GPU numeric fixture PASS, GPU logp/PPO ratio max4.768e-7,
gradient3.725e-8, optimizer resume exact0. CPU actual baseline 298.2TPS, untrained V3.1 210.5TPS
different phases (not A/B speed). Tiny B2/T3 forward/backward CPU119/T4 753ms cold, no GPU speed claim.
Raw evidence ZIP personalPC C:/Users/byh02/Documents/Comon-QA/policy-colab-1230/bearo-policy-preflight-ed51554.zip
SHA256 2e558f8f687a22b95ce7a2ae8ea667bd6733fd68a8e62c7cdeb8f4a3bfef68b5;
[sanitized report](../../../source/tools/policy-experiments/colab-preflight-ed51554.json). Second notebook prepared,
larger actual rollout/GPU timing not yet executed.

tools/policy_torch.py, policy_mlp.py, policy_rollout.py currently **V3.1** only;
V4 dynamic token/relational/action pointer + CNN GRU needs equivalent learner and parity.
Actual field104×96≈40KB row bytes, raster4544×11×4≈200KB naive ~240GB/1M records.
Use immutable catalog descriptor dictionary/semantic hashes, dynamic delta rows, exact uint8
raster occupancy (quarter/1), mask/key compact layout, legal prefix sets and actor masks.
Stream shards, reconstruct exact JS input, verify old logp/value, recurrent boundaries, burn-in.
Separate CPU actual rollout bottleneck from GPU batched learner. Actual terminal win reward
and bounded potential shaping, no repeated farming harvest rewards. Truncation bootstrap,
not false loss/win. Optimizer/model/RNG/pool/schema/progress/metrics checkpoint + resume.
Canonical FP32 learning. INT8 PTQ on actual trained trajectories; QAT only evidence demands.
Strict integer WASM SIMD and exact JS fallback per immutable quantized hash;
no relaxed SIMD authority, no mid-match version change.

## 6. Commands + commit anchors

In be-a-hero-boss/source after repo-prescribed npm ci and vendor setup:

    npm run lint
    npm run check:session
    node tools/check-world-policy-space.mjs
    node tools/check-recurrent-policy.mjs
    node tools/check-world-policy-session.mjs
    node tools/check-v3-command-ceiling.mjs
    node tools/bench-world-policy.mjs
    node tools/check-policy-mlp.mjs
    node tools/evaluate-policy-skills.mjs --help
    node tools/check-policy-content-space.mjs
    node tools/check-policy-semantic-raster.mjs
    node tools/check-policy-spatial-encoder.mjs
    node tools/check-content-policy.mjs
    node tools/check-content-cache.mjs
    node tools/check-content-controller.mjs
    node tools/bench-raster-resolution.mjs
    node tools/bench-content-tick.mjs
    node tools/check-content-int8.mjs

Native Chrome Worker proof: personal PC Playwright install:
$env:PLAYWRIGHT_MODULE='C:/projects/bloom-soulmori/node_modules/playwright/index.mjs'
node tools/check-content-runtime-worker.mjs

Research commits ed51554 V3.1+Colab base, 5a85216 uv fix, b110e99 MLP/actual rollout,
601baac semantic raster+natural evaluator, 01e7b2f content-stability design, c598eea
resolution, 80a0ac0 warnings, f973bae dynamic model, 3c79e85 terrain cache,
f1846d0 quantization gate. Current HEAD includes prepared ragged/descriptor cache,
native worker test and quantized kernel/export; use git log for exact later commit.
Earlier complete npm check:session passed (existing competition/shadows/weapons/60 attacks/
hunt18 duels/gear/world/offerings/4peer), actual full main parity verified after route optimization.

## 7. Continuation order (important)

1. Verify latest branch clean and only research effects, exact representation/authority/performance.
   No ad hoc feature pruning or rule changes. Fixed FP32 and optional INT8 remain separate.
2. Complete V4 PyTorch equivalent learner: ragged pad/mask/owner-target gathers, dynamic
   target/ability conditional prefix and actual JS same masks, CNN bins + GRU/BPTT,
   old logp, values, hidden, gradients, optimizer resume, export/import actual CPU/GPU parity.
   V3.1 numerical evidence is not V4 parity. Pinned Colab setup.
3. Short actual natural checkpoint skills learning first, dynamic-only vs hybrid same capacity
   and rules, equal actor decision budget then equal wall-clock budget, >=3 training seeds/seat
   rotations. Actual attack/defense/loot/forge/etc events and gameplay outcome, no teacher label
   substitute. If no learning improvement, diagnose observations/action masks/reward/time horizon
   before increasing budget. PRD permits bare-handed boss challenge; incumbent village-ai.js has a weapon prerequisite. Verify actual legal bare-handed admission path without imposing a weapon gate or forcing that strategy. Do not launch big learning until structure/learner gate succeeds.
4. Content stability actual rollout-only variation (unmodified production), held-out new map/gear/
   monster stats, old semantically migrated checkpoint vs same-seed reset, old score preservation
   on unchanged semantics. Compare warm vs fresh equal training budget, zero-update and recovery time; no zero-shot guarantee.
5. Full selfplay opponent pool incumbent+past immutable checkpoints, heldout seeds and rotation,
   candidate 1 vs3 fixed opponents and matched baseline-only on identical distinct held-out seeds (seat rotation), not 4 copies each 25%. Terminal win/confidence and timeout separately, boss damage,
   first entry/forge, falls/stall/illegal, degenerate farming. Human fun separately.
6. Learned FP32 candidate first. Then calibrated INT8 full game comparisons, actual model package,
   runtime memory, CPU/worker/browser/touch 20TPS/60FPS/P95/P99/over50, multi-peer same
   quantized export deterministic rollback/ownership takeover. No inference of mobile from PC.
   Profile rare spike by phase/GC. If INT8 no meaningful full-path speed gain or play degraded,
   keep FP32 or mixed precision, not quantization merely for checkbox.
7. Only objectively improved, verified model PR→CI→main→Pages. Research incomplete stays branch.
   No new deployment until actual skill and runtime gate, no unrelated team changes.

**후속 실험은 [전투 학습](design/policy-v4-learning.md), [장기 전략](design/policy-strategy.md), [마왕전 학습](training/policy-arena.md) 순서로 이어졌다.**
기존 근접 성공 13/32와 네 판 중 두 판의 무장 도전을 유지했다. 마왕전 조작망을 추가해 기존 비교 네 판과 새 시드 네 판에서 각각 한 번 이겼다.
새 시드의 승리에서도 마왕전 입력과 선택 1,607개가 훈련 자료와 모두 같았다. 상대나 콘텐츠를 바꾼 여덟 판에서는 전패했다.
[경기 내 단기 적응 실험](design/policy-fast-memory.md)에서는 예고 길이와 공격 순서를 바꾼 16판에서 첫 두 차례 발동 뒤 반격이 강해졌다.
세 번째 발동 뒤와 경기 전체 생존은 나빠졌다. 기존 네 판과 근접 성과는 유지했다. 보상 오차를 더 반영하는 방식은 우위가 없었다.
다음 연구는 달라진 전투의 생존과 승률을 함께 개선하는 데 집중한다. 본편과 배포는 유지한다.
앞 절에서 미학습으로 표기한 V4와 INT8 수치는 후속 실험 이전 기록이다.
