# V3.1 outcome-based natural checkpoint evaluation

This harness compares game skills using actual authority simulation, not a loss curve or a shaped training-reward total. It is a diagnostic evaluator for the existing game and observation/action contract. It does not train, alter the runtime, change rules, or certify a model for public release.

## Reproduction

From `be-a-hero-boss/source`:

```powershell
# Bounded pre-flight (two real starts, four stratified cases)
node tools/evaluate-policy-skills.mjs --smoke --seeds smoke-a,smoke-b --max-cases 4 --run-ticks 120

# Larger held-out diagnostic; use seeds not used for training/model selection
node tools/evaluate-policy-skills.mjs --seeds heldout-a,heldout-b,heldout-c --output artifacts/policy-skill-results.json

# Evaluate a frozen native recurrent/PyTorch-exported V3.1 weight JSON
node tools/evaluate-policy-skills.mjs --seeds heldout-a,heldout-b --model path-to-export.json --output artifacts/policy-skill-model.json

# External 3-layer MLP or other comparison adapter using the same V3.1 contract
node tools/evaluate-policy-skills.mjs --seeds heldout-a,heldout-b --adapter path-to-adapter.mjs --model path-to-weights.json
```

Optional bounds: `--skills travel,hunt,craft,offering,castle-entry,defense,shadow,boss-fight`, `--capture-ticks 7200`, `--run-ticks 2000`, `--per-seat 1`, `--max-cases 16`, `--greedy`. Bounds are explicit and included in results. Skill-specific horizon is also applied; using a short smoke horizon is not a failed proficiency gate.

The module also exports `collectNaturalCheckpoints({seeds, skills, captureTicks, perSeat})`, `selectCases(captures, skills, maxCases)`, `evaluateNaturalCheckpoint(entry, {name, createController, runTicks})` for later rollout/notebook comparison. Checkpoints remain in memory as native snapshots (including typed physics arrays) to avoid JSON corruption.

An external adapter exports `createPolicyController(model, {seed, greedy})`, returning:

- `initial()`: fresh controller memory.
- `decideObservation(tick, observation, legalRows, memory)`: returns `{command, memory}`. Receives only V3.1 self/entity/mask tensors plus action mapping metadata (keys and legal rows for pointer/hold management), never raw simulator snapshot or future states. The neural model should consume only the tensors and conditional action masks.
- Optional `validate(memory, tick)`.

The adapter factory receives only model weights, deterministic seed and evaluation mode; not the checkpoint or incumbent private strategy. The built-in `WorldPolicyController` uses its audited ordinary input-provider pathway. Every candidate command is matched against the actual current `WorldPolicySpace.choices` before passing it to the shared authority path. A raw challenge/forged input outside the candidate set aborts evaluation, not silently falls back. External adapters should treat observations/rows as read-only. No learner update or replay buffer is called.

## Natural sampling and comparison

1. Run the current incumbent's real four-seat game from its ordinary initial state until natural winner or a declared tick cap. Use the actual `createSessionHost` and `defaultDecisions`; no arrange, stat editing, forced event, debug action or synthetic resources.
2. Inspect actual post-tick summary and capture opportunities. Record untouched native authority checkpoint and deterministic digest; each case has seed, actual seat number, participant ID, tick and skill. Capture one opportunity per skill/seat/seed by default. Larger per-seat count can create correlated adjacent snapshots; do not treat those as independent evidence.
3. Repeat seeds with rotated seat IDs. A bounded selection interleaves requested skills and seeds and rotates seat ordering so early chronological states do not consume the whole budget.
4. Fork the exact same native checkpoint for each comparison controller, validating the digest after restore. Only the evaluated seat changes controller; other seats remain incumbent. Candidate memory is reset as an ordinary **controller takeover**; it does not invent prior experiences or grant hidden history. This tests local capability from states already achieved in real play, not whether the model can reach those states independently.
5. Compare against incumbent rules as a historical reference (not a neural model on the V3.1 mask). Recurrent and MLP comparison adapters both consume the same observation/action constraints. Use identical checkpoint lists, horizon, evaluation mode and deterministic seed.
6. Report opportunity counts, evaluated counts, successes, timestamps and actual outcome counters separately by skill/model. A naturally unreachable/missing opportunity is coverage zero, not model failure or synthetic training curriculum. No single aggregate reward, no winner claim from partial-control probes.

## Skill definitions

| Skill        | Natural checkpoint                                                  | Success evidence (plus counter details)                                                                                       | Max horizon |
| ------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------- |
| travel       | ordinary initial village at tick zero                               | own confirmed `world-enter` event                                                                                             | 180 ticks   |
| hunt         | alive field hunter, empty bag                                       | own `hunt-kill` AND `hunt-pickup`; report hits, harm, kills and pickups separately                                            | 600         |
| craft        | real village smith, stopped, weapon craft/upgrade affordable        | accepted weapon `world-gear` forge event; report all forges                                                                   | 400         |
| offering     | village owns actual spare weapon with available slot                | own confirmed `world-offer`; report weapon held at start/end and survival                                                     | 500         |
| castle-entry | armed village hero and no active challenger                         | own actual admitted challenge / arena entry                                                                                   | 600         |
| defense      | current nearby boss windup, positive timer ≤250ms and distance ≤250 | explicit parrySuccess, evade, airClear or guarded hurt event; report actual damage taken and falls over complete short window | 100         |
| shadow       | rival challenge active and actual public shadow admission allowed   | actual controlled shadow presence AND positive shadow damage to challenger                                                    | 900         |
| boss-fight   | player's own real admitted boss battle, boss still full HP          | actual own winner; report boss HP progress, own damage and falls separately                                                   | 2000        |

Tick = 50ms. Except defense (always measures entire short horizon), successful cases stop at the first verified outcome or game end. Parry/evade/guard events are explicit successful contact interactions, not just pressing buttons. Zero damage without a positive event is recorded but not declared successful defense because no actual threatened contact may have occurred. Offering and shadow outcomes are **capability indicators** only, not intrinsically good strategy: spending a spare is sometimes bad, interfering without winning is not necessarily useful. Boss-damage is recorded on the evaluated actor's challenge only; no damage by competing seats is awarded.

## Pre-flight and limitations

- On the real local PC, two 125-tick natural starts and four bounded movement/hunt cases restored with exact snapshot digest. This verifies the evaluator pathway, not training performance.
- A three-tick untrained native recurrent model received the actual V3.1 observations and produced accepted action candidates; a deliberately illegal raw challenge adapter was rejected. No model quality assertion follows.
- Same seed scenarios can repeat identical trajectories due to deterministic rules; report per-case evidence and do not claim independent statistical significance merely because seed strings differ.
- A naturally sampled corpus overrepresents incumbent-accessible states. Model-originated full rounds and held-out league match outcomes, representative human play tests, physical target device performance, and production replay/rollback gates are still mandatory. These isolated skills do not establish general competence or publication eligibility.
