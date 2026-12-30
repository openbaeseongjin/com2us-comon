# V3.1 actual-world architecture comparison

## Hypothesis and fair comparison

The V2 model failed because of input aliasing (different threats and region
levels were identical), not because a 48-wide network was intrinsically too
small. V3.1 fixes observation and command expressivity before increasing model
size. Two models share the same 142 own features, 24 × 40 entity features,
24 masks, 6 conditional legal action factors, world rules, observation history
flags, route macros, reward and random seed/seat/opponents.

| Model      | Encoder                                                 | Memory                     | Parameters |
| ---------- | ------------------------------------------------------- | -------------------------- | ---------: |
| MLP3       | flattened masked own/entity rows and masks, 160→128→128 | no learned recurrent state |    252,768 |
| entity-GRU | own128, entity shared64, attention fusion192→128        | GRU128                     |    249,112 |

Capacity difference is 1.47%. Same action heads and separate value branch.
The MLP measures whether learned memory and entity inductive bias justify
added computation; neither is preferred just by network size. Real local
crowded synthetic inference (24 entity rows, 504 legal candidates, 40 warmup,
150 calls on Node26) was MLP mean/P95 .576/.715ms and GRU 1.293/1.729ms.
These are controlled measurements, not match FPS or learner throughput.

Primary precedent: [AlphaStar](https://deepmind.google/blog/alphastar-mastering-the-real-time-strategy-game-starcraft-ii/),
[OpenAI Five](https://arxiv.org/abs/1912.06680),
[PPO](https://arxiv.org/abs/1707.06347),
[options SMDP](https://www.ece.uvic.ca/~bctill/papers/learning/Sutton_etal_1999.pdf),
[Sample Factory](https://proceedings.mlr.press/v119/petrenko20a.html).
The methods suggest observation/memory and batch throughput decomposition,
not mandatory model size or an automatic win-rate improvement.

## Real game / GPU boundary gate

Fixed JS model and authoritative world collect per-seat contiguous sequences.
No Python gameplay recreation. Each record stores normalized float32 inputs,
old hidden, selected factors and legal masks per prefix, target pointer map,
old log probability, old value, actor-mask and reward. The controller uses
identical code for gameplay and collection; optional observer does not
mutate its behavior. On continued 4/8-tick options the actor is _not_ sampled
again: these ticks carry recurrent observation and critic loss only. Dummy actor
mask rows are ignored by actor objective. No scripted policy selected in place
of a learner in an evaluated seat. Existing pure scripted controller can be
an opponent; a fixed previous export can also be an opponent. Model file SHA
is checked on ingestion; output binary is fixed little-endian F32.

Potential shaping is discounted difference, not farming income: bounded
HP/material/gear/equipped/boss progress (own perspective), winner +8,
loser -2, actual match terminal potential 0. Truncated trajectories bootstrap
from final actual observation and state; a capped episode is not a victory
or a fictitious terminal loss. Gamma=.999 and lambda=.99 per 50ms tick;
the effective discount horizon is 50s, so long-term strategies still
need actual terminal-evidence evaluation and naturally occurring phase
curriculum. These coefficients are hypotheses, not tuned final settings.

Batched learner currently checks ratio≈1 on actually collected decisions
and value agreement on every tick. It truncates BPTT into fixed length 32,
using the old exact hidden at each segment start. For multiple updates,
compare chunk lengths 32/64/128 and replay burn-in from stored prior
observations; choose actual validation, no requirement to memorize old
teacher's fixed time windows. Sequence masks prevent padded steps from
advancing state or loss. Each bounded preflight runs one CPU/GPU optimizer
update and saves diagnostic checkpoint only. No candidate is deployable.
Two local Node worker subprocesses at most on standard Colab; independent
rollout time, batch transfer/packing, forward/backward and GPU memory recorded.
Only standard legitimate managed Colab runtime, no external distributed
sessions. Free T4 allocation and 2 logical CPU were root-observed on 12/30,
not a future guarantee.

## Actual-game comparison before full learning

Stage checkpoints from unmodified baseline games: natural actual entrance,
combat/loot, eligible forge, altar, castle, shadow, etc. Report opportunity
coverage and action outcomes separately, missing opportunity as uncovered,
not as fake passed/failed. Freeze identical checkpoint seeds & seat mapping
for both learners; use actual phase outcomes and full matches, not teacher
accuracy, for selection. Warm-up is optional, stage progression learned by
candidate; no artificial command injection or oracle teacher policy.

1. Compare in paired cohorts, at least three independent training seeds,
   matched observation / opponent policy / reward / stage mix.
2. Equal actor-decision samples first, then equal wall-clock time. Record
   decisions/s and simulated ticks/s, GPU optimizer time, VRAM, and all sample
   counts. Begin bounded pilot, extend only when competence/learning curve
   is demonstrable.
3. Measure each stage with actual event and trajectory criteria, including
   valid movement and target pursuit, enemy hit+loot, committed crafting
   and offering, actual boss entry/HP progress, defence and shadow outcome;
   avoid isolated click counts being treated as success.
4. Full match held-out seed and seat permutation, candidate vs 3 incumbents,
   candidate vs old checkpoints/mixed opponents, matched incumbent-only
   comparator. Win fraction/confidence bounds, time to first entry/forge,
   terminal outcomes, falls, retreat loops, boss progress, illegal actions,
   and repeated indefinite farming/stalling. Reward is not a win.
5. Select architecture based on sample efficiency, winning, inference and
   replay invariants, not only network parameter count. Export immutable
   candidate, fixed match hash and rollback exact, native browser/real touch.
   Promotion is a separate decision after clear evidence.

Current stage: research branch, source-level and JS numerical checks,
bounded CPU collector smoke. PyTorch actual GPU/CPU bridge notebook pending
normal Colab execution; no full stage training or new model deployment.
