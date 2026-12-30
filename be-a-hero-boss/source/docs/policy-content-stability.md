# V4 content-stable semantic policy proposal and measured prototypes

## Design objective

The game continues to evolve. Adding a weapon, creature, region or item should
not change the number of neural weights or force discarding existing learning.
This is not a promise of zero further training: a visually or mechanically
new feature can require adaptation, and a previously trained policy may still
underperform a fresh model on a final distribution. Compare fine-tuning and
restart on the same held-out mechanics/regions.

The problem in V3.1 is deeper than the MLP vs CNN choice. The actual observation
allocates fixed positions 23–28 weapon IDs, 29–31 resource IDs, 32–67 three
columns per 12 items, 110–120 landmark IDs/distances, 128–141 two named region
and three material counters, entity feature34 ordinal type, action target
24–35 item order and 36–44 specific landmark indices. A new content ID is a
shape or semantic break. V3.1 remains a verified compatibility baseline;
these are research-only V4 candidate changes.

## Observation / action contracts

| Layer                       | Stable information                                                                                    | Varying content                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| runtime core                | phase, own life, motion, stamina, timers and exposed combat state                                     | current physical values                            |
| world entity token          | relative spatial position, visible HP/poise, motion, current telegraph                                | arbitrary visible monsters, rivals and drops       |
| item/resource/ability token | generic kind, capability, ownership, availability, current cost and effect relation                   | any number of items/materials/slots/abilities      |
| landmark token              | semantic role and relative position, reachable/locked                                                 | varying regions, entrances, interactables          |
| action                      | conditional legal intent/pointer/direction/button/duration/variant                                    | per-snapshot candidate count and stable target key |
| map spatial                 | validity/obstacle/self/rival/hostile/resource/portal/interact/current warning origin, target and area | current world geometry, count and position         |

Use a shared fixed-width token encoder, relation by semantic owner/target key
and dynamic pointer logits. Content identifiers are lookup keys, not learned
ordinal inputs. Masked or absent tokens do not contribute to pooling or action
normalization. Visible new entities may legitimately change pooling/attention,
and legal new choices change softmax normalization: function preservation
applies to unchanged semantic inputs/action sets, not new gameplay behavior.
Actual legal input contract remains engine-owned; a genuinely new mechanic must
have a descriptor and command mapping, not an AI-side invented rule.

### Spatial input

Global 56×40 cells represent actual current public field minimap; map 2240×1600
wu means 40wu/cell. For another map current world bounds normalized to grid,
physical cell dimensions carried separately. Local 48×48 world-aligned grid
cell permanently10wu, covers ±240wu (current 220wu conservative visible
radius). Known map geometry may appear in both; local details obey line of
sight, global dots expose only actual public minimap marker/telegraph color.
Castle/shadow arena has full visible actors and committed warning target;
no future attack RNG. Current flat terrain has no height-specific mechanic;
if added use meaningful additive channel/version surgery, not reinterpret
blocked or valid. Multiple resources and hostiles in one cell are composited
bounded occupancy; exact target identity and counts stay in dynamic tokens.

Initial 10-channel standalone measured prototype: separate 3×3 depthwise-separable stride-2 filters, 10→16→32, followed by masked
mean/max gives 64 values per raster. 954 params/raster, 465,172 MAC combined.
No giant rendered RGB frames, no art palette as policy semantics. Cell
translation +4 cells inside bounds exactly shifts final map by one cell;
arbitrary translation is _not_ invariant because of stride phase. Global
mean/max is permutation insensitive to positions at pool stage; explicitly
retain directional geometry via target bearings/dynamic token positions and
test spatial-only alternative with positional bins rather than claiming
universal expressivity. Current actual raster source geometry is shared with
navigation; no duplicated collision constants. Inference cost tests:
dual convolution mean0.994/P95 1.119ms on PC with full masks, 10% observed
mean0.652/P95 0.761ms (200 synthetic calls). Real phase dual raster generation
field0.35–0.65ms, village0.46–0.95ms, castle0.095–0.263ms and shadow0.15–0.18ms
from actual baseline snapshots. These are not full end-to-end hybrid p95.

### Transfer and experiment

- Dynamic structured-only and dynamic CNN+structured should share the same
  observation semantics, action representation, capacity band and actual
  world. Use equivalent capacity budget before comparing sample efficiency,
  then wall-clock throughput. Compare prior fixed V3.1 separately to identify
  content-shape benefit, not conflate it with CNN benefit.
- Additive input migration by semantic IDs: preserve old weights in matching
  columns, zero new downstream column contribution, initialize new upstream
  filters/features to non-degenerate values so gradients can learn. Test
  old logits/value/hidden exact on unchanged inputs, mask permutation, new
  masked rows, new zero-effect channels. Current spatial encoder passes
  channel reorder and addition output exactness. New semantics require
  explicit migration/version and future old-opponent adapter; unknown changed
  meaning does not silently reuse a weight.
- Domain randomization for actual shape/content variations: split real
  training vs genuinely held-out geometry/cost/stats (not only same seed).
  Use test/rollout-only config variants with release rules unchanged; record
  differences. Compare old learned weights transferred vs same-seed reset,
  after equal sampled actions and elapsed time. No from-scratch benchmark can
  substitute for actual transfer cost or terminal performance. Existing
  prototype tests synthetic content/geometry insertion only, not a learned
  adaptation result.
- Historical opponents keep immutable schema/model manifest/hash per match.
  Store optimizer state and semantic mapping version in training checkpoint;
  new schema can use explicit compatible migration or old separate model.
  Production runtime remains deterministic, no mid-match neural updates.

External basis: OpenAI Five [paper, figure 17 and transfer surgery](https://cdn.openai.com/dota-2.pdf)
used semantic minimap 10×10 and nearby 8×8 two convolution layers plus unit sets,
scalars and memory, and function-preserving model changes when game
interface changed. Its final from-scratch training caveat prevents a promise
that transfer always beats retraining. [AlphaStar](https://deepmind.google/blog/alphastar-mastering-the-real-time-strategy-game-starcraft-ii/)
uses entity-based observation and pointer/action subsets; [Procgen](https://proceedings.mlr.press/v119/cobbe20a.html)
motivates held-out environment variation. None proves performance on BE A HERO.

Current state: V3.1 numerical CPU/GPU and existing game gates passed; V4 semantic
raster source and standalone spatial encoder preflight passed. Dynamic content
contract and combined model remain research implementations, no training
or promotion. Candidate can proceed to actual natural-world validation only
after exact legal action coverage and DNN shape/transfer tests.

## Resolution ablation (actual 100 baseline field snapshots)

Run node tools/bench-raster-resolution.mjs. Same scene, actor markers and
current occupied wall geometry, different raster sampling. High-resolution
samplings are references for this information-loss comparison, not a
collision-ground-truth proof. Each timing includes raster paint + independent
encoder and uses one raster at a time on user PC Node26, not game FPS.

| Raster      | marker cell aliases / co-visible pairs | blocked ref cells missed | P95 ms |
| ----------- | -------------------------------------: | -----------------------: | -----: |
| global56x40 |                                30/4031 |                  0/13800 |  1.460 |
| global28x20 |                                87/4031 |               3000/13800 |   .195 |
| local48x48  |                                  8/161 |                  0/16990 |  1.200 |
| local24x24  |                                 12/161 |               1136/16990 |   .224 |

Reduced raster has materially lower compute, but loses 21.7% global and
6.7% local reference blocked samples and merges additional markers.
Conservative max-coverage rasterization might trade misses for overblocking;
measure if needed instead of assuming. Keep the 56/48 default research
candidate for now; choose actual learning/throughput results before
shipping either shape.

## Stable warning-area channel

Add a single semantic channel for present visible telegraph footprint,
not a per-monster/per-attack channel. Current actual attack spec/committed
actor state rasterizes visible sector/capsule/circle/cross/wave ring:
pattern is stable mechanic, not content ID. Field global minimap remains
generic marker only, including no off-screen warning footprint; local
warning geometry is only extracted for current visible actors (220wu and
wall LOS). Arena publicly visible committed warning footprint encoded
in global and local. This is an observation of the warning, not a physics
collision substitute or a future RNG oracle. Actual natural field and
castle warning snapshots produced 125 and 290 local warning-area cells,
respectively. Previous 10-channel performance experiments remain explicitly
labelled initial version; integrated 11-channel cost measured separately.

## Inference quantization — apply only after FP32 research gates

The user requires inference-aware model design including quantization.
Preserve the FP32 model as canonical training source and exact behavior
baseline. Quantized runtime is a distinct immutable export (new model hash,
calibration set version, quantization schema/method, scale tensors, kernel
version) frozen for the life of a match. Do not update it mid-match.

1. First measure exact FP32 optimizations and simulation frame cost. At
   current ~244k parameters FP32 weight storage is around 0.93MiB. W8 weight
   payload theoretical ~0.23MiB before scale/bias overhead; actual binary
   transfer, compressed network package and runtime allocations must be
   counted. INT8 storage compression is not proof of compute acceleration.
2. Candidate: symmetric signed INT8 weights, per-output-channel scale
   (matrix shape remains same after new content tokens). Dynamic activation
   INT8 per token/row for affine/GRU/pointer matmul, or calibrated static
   activations for small convolution, with deterministic clipping and
   rounding. Keep masks, relation indices, action softmax/selection,
   world geometry and GRU hidden/checkpoint FP32 initially; compare mixed
   precision and sensitive layers. Accumulate integer products in int32
   with explicit length/overflow bound and convert scaled outputs to FP32.
3. Compare pure JS scalar INT8 (control) to strict WebAssembly SIMD kernel
   and FP32 browser baseline; signed i8 extend→i16, strict i32x4 dot_i16x8_s,
   no relaxed SIMD or nondeterministic approximate math in authority
   path. SIMD support/fallback must be capability checked, and mixed peer
   kernel numerical differences must not alter deterministic action output.
   Browser backend kernel/format contract includes rounding and padding.
4. Calibrate on actual diverse natural field/village/boss/shadow records,
   with genuinely separate held-out seeds and content/map variants; report
   saturation, layer error, logits/value/hidden errors, action agreement under
   deterministic greedy and fixed sampled random numbers, actual full-game
   outcomes vs FP32, bootstrapped/sequence long-memory drift. Weight-only
   INT8 vs W8A8 and sensitive-layer FP32. If PTQ changes play materially,
   consider QAT on actual game objective with revalidated transfer and
   baseline. INT4 later only if actual browser kernel and outcome tests
   show a net benefit, not solely smaller weights.
5. Gate: actual same four-seat sequential tick P95/worst plus whole-engine
   20TPS and native Chrome/touch render60 target; actual model binary package,
   memory & CPU; node/browser byte-identical quantized checkpoint/replay,
   online rollback/ownership takeover across peers. FP32 vs INT8 need not
   have byte-identical internal states (quantization changes values) but
   action and gameplay agreement must be measured before selecting it.
   Across peers using _the same deployed quantized export_, exact replay is
   non-negotiable.

Primary technical basis: [ONNX Runtime quantization](https://onnxruntime.ai/docs/performance/quantization)
describes activation calibration/static vs dynamic and hardware/kernel
dependent performance; [TorchAO W8A8 configuration](https://docs.pytorch.org/ao/stable/api_reference/generated/torchao.quantization.Int8DynamicActivationInt8WeightConfig.html)
describes INT8 dynamic per-token activations/per-channel weights.
Neither measures this game's browser inference. Use [WebAssembly core SIMD
semantics](https://webassembly.github.io/spec/core/) for strict integer
lane operations. No optional relaxed dot-product numerical variation in
rollback authority. The research branch contains no learned deployable
weights or quantized gameplay release.
