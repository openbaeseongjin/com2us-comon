# Content-independent descriptor observation (research pre-flight)

## Intent

Adding/reordering an item, resource, slot, effect, ability, landmark or world entity must not require resizing learned layers or assigning arbitrary new fixed-ID embeddings. A new mechanic can still require a real engine command/semantic adapter and new experience. Stable geometry is not proof of zero-shot competence or a trained/deployed model.

The existing V3.1 production observation/action format is unchanged. This is a separate research adapter, `ContentSpace.schema = "catalog-ragged-1"`.

## Before / after

| Axis          | Existing V3.1                                                                                                                | Catalog-ragged-1 research                                                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Item features | Fixed twelve item positions in self tensor, item target IDs 24–35                                                            | One token per actual catalog item; stable item key and generic fields; dynamic pointer                                                             |
| Materials     | Fixed fang/shard/heart bag and visible-count columns                                                                         | Resource tokens per catalog/bag/recipe key; cost and visible loot relationship tokens                                                              |
| Equipment     | Fixed item/slot ordinal blocks                                                                                               | Item-to-slot relationship; equipped/owned/current level fields                                                                                     |
| Stat/effect   | Fixed weapon/stat interpretation                                                                                             | Effect relation points from item to stat descriptor, semantically typed known stat role                                                            |
| Ability       | Current primitive button enum and weapon ordinal                                                                             | Stable ability descriptors expose capability/recovery; actual choices point to ability key. New primitive input verbs still require engine support |
| Spatial       | Measured V3.1 cap 24 entities with up to 9 local monsters, 3 rivals, 6 local loot representatives, 6 generic distant markers | Ragged research observation of all local visible entities and all public generic map markers; no fixed entity count in model input                 |
| Target        | Fixed 48-slot head including items/landmarks                                                                                 | Pointer into runtime descriptor list, resolved by semantic key every decision                                                                      |
| Output        | Ordinary participant packet and authority rules                                                                              | Same exact legal packet through V3.1 adapter; no fabricated commands for synthetic catalog entries                                                 |
| Model shape   | 142 self + 24×40 entity                                                                                                      | 68 content-independent own-state features + N×96 stable descriptor fields + N×2 relation pointers, N variable                                      |

## Contract

`ContentSpace.observe(view, state, memory?)` returns:

- `self: Float32Array(68)`: stable mechanical state features; explicit names in `ContentSpace.selfFeatureIds`.
- `tokens: Float32Array(N * 96)`: row-major, fixed per-token width; explicit feature names in `ContentSpace.featureIds` (56 semantic descriptor fields and 40 spatial fields).
- `mask: Uint8Array(N)`: active rows. Consumers may pad to the batch maximum; padding has mask zero and no relations.
- `links: Int32Array(N * 2)`: owner and target row pointers, respectively, or -1. They are **gather indices**, not numeric embeddings.
- `keys: string[N]`: stable semantic identities for pointer remapping and action dispatch only. Keys, names, declaration indices and raw engine catalog ordinals are not network features.

Rows sort lexically by semantic key, independent of input order. Duplicate/dangling keys or unknown feature IDs are errors, not silently mapped to a different actor. Inserting a token can move existing rows, but old row values and linked semantic identities stay unchanged. A network must use a shared row encoder and masked attention/pooling/pointer computation; a flattened N-sized dense layer would defeat this contract.

`ContentSpace.describeCatalog(catalog, inventory)` is a pure encoder for capability and compatibility experiments. A catalog has `items`, `materials`, `slots`, `stats`, `abilities`, `landmarks`. Items describe stable id, slot, stat, progression values, craft recipe and upgrade cost list; a stat may specify `{value, role}`. Inventory is own `levels`, `bag`, `equippedBySlot`. Synthetic catalog rows are not engine permissions.

## Semantic tokens

| Kind      | Meaning                                                                                                                                                     |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| entity    | Current visible actor/drop or public minimap generic marker. Exact shared V3.1 spatial fields, with catalog ordinal column permanently zero.                |
| item      | Own equipped/owned/level, price readiness, current/next/max effect, weapon flag, offer availability. Target relation points to slot.                        |
| resource  | Own bag quantity and public catalog material definition.                                                                                                    |
| slot      | Equip slot occupied bit; dynamic slot identity.                                                                                                             |
| stat      | Own known stat total or public region density/count descriptor.                                                                                             |
| ability   | Current input affordance or static catalog weapon's basic attack profile: known range, cost, duration, damage, motion and present cooldown, when available. |
| landmark  | Known village destination, public field gate or revealed chest. Relative coordinate, interaction radius and actual legal availability.                      |
| cost      | Current next-step resource requirement, own quantity, shortage, affordable bit; owner=item, target=resource.                                                |
| effect    | Item's current/next/max effect; owner=item, target=stat.                                                                                                    |
| control   | Legal no-target/summon/choice/other control pointer.                                                                                                        |
| region    | Public current level or last observed level with normalized age. Density and typed visible loot-count relations belong to region.                           |
| encounter | Public challenge available/occupied and challenger health, related public boss-health stat.                                                                 |
| offering  | Public normal/heavy/special slot occupation, relation to stable catalog item.                                                                               |

Roles are stable broad mechanical semantics (damage, defense, health, regeneration, critical, movement, interaction, resource, unknown). New item or stat IDs do **not** produce new columns. An unsupported semantic role uses documented unknown, not a guessed known effect. A new stat with known semantic role can explicitly supply that role in the descriptor catalog.

The 56 generic IDs define category/role bits, relation-presence bits, known/observed/enabled/owned/equipped/affordable flags, level and quantities, generic current/next/max effect, positions/range, current cooldown/duration/attack window, cost/damage/arc/hit count/step, weapon/offer/occupancy/next-level capability. Amounts and values are divided by stable scales from code (resource quantity/64, item level/16, effect/damage/100, cooldown/10000ms, duration/1000ms, relative x/2240 and y/1600). No per-item/per-material learned ID table.

The 40 spatial IDs use the prior measured V3.1 visibility contract; typed visible marker's material or held weapon is linked to semantic resource/item token instead of `visibleKind` ordinal. Generic distant markers carry only public position/category/visible windup marker. The pattern/variant columns are **existing engine animation/mechanic enums**, not a content catalog ordinal; an unknown new attack pattern may need a semantic descriptor extension. Static known ability profiles for each weapon supplement those markers; actual contact/charge/special effects remain authority rules.

## Own mechanical state preserved

Self fields include lifecycle phase, local position/velocity/heading/current movement, HP/max HP/stamina/poise; attack stage, heavy/start/end, combo chain/reach/follow, rage, reaction/charge, recovery, dodge, parry/recovery/cooldowns, air/landing, invulnerability, counter/bounce/grip/berserk/rush; current regeneration-delay/hurt/shoulder/impact/axe-link/tired/chain/buffer/contact/parry-flash cooldowns; current pending choice/gate/altar dwell, aerial variant, public challenge/shadow admission/cooldown; previous primitive intent/direction/variant and macro remaining/duration. No previous catalog target ordinal is in self tensor.

Public challenge HP and offering selections remain in encounter/offering tokens. Region descriptors use directly observed current field level only; `memory.regionMemoryById[regionId] = {level,lastSeenTick}` is preferred, with V3.1 array translated by actual region order when supplied. Unknown level=0, age=1; known age saturated at 1200 ticks. Other region's live level is not observed. Region density uses generic minimap counts and visible loot's typed resource relation including count currently omitted from legacy candidate adapter, not hidden offscreen resources.

## Dynamic legal choices

`ContentSpace.choices(view, state, observation)` returns rows:

```js
{
    (intent,
        targetIndex,
        targetKey,
        abilityIndex,
        abilityKey, // -1/null when no ability
        direction,
        variant,
        durationTicks,
        command); // actual ordinary legal packet
}
```

The fixed primitive intent/direction/motion/variant/duration vocabulary is the engine interface, not an item-specific head. A model selects an intent/target/ability/direction/duration/variant among conditional masks from actual rows. Target and ability scores come from shared pointer scoring over ragged descriptors. Stable targetKey/abilityKey must be retained across macro ticks, remapped to the current descriptor row index, and invalidated when missing or no longer legal.

For this pre-flight the legacy V3.1 authority candidate generator is used **only as a current engine adapter**: `WorldPolicySpace.spatial(view)` supplies its unchanged curated spatial keys, avoiding its fixed inventory/self loop. `WorldPolicySpace.spatial(view,{ragged:true})` supplies all public observed/minimap entities to this research adapter. Existing legal candidate rows and packets are deep-equal to the V3.1 generator, except pointer metadata is dynamically mapped. A future larger real catalog needs its engine registry/legality/navigation adapter to expose new actions; synthetic entries only demonstrate compatible descriptor geometry and semantics. A future map beyond the known V3.1 threat capacity must migrate the legal adapter, not silently claim all new entities are controllable merely because observed. Ragged batching grows with actual visible/public content size, not learned weights, but compute/memory must be measured; public spatial raster can complement or replace distant marker tokens in a later contract.

## Evidence and unresolved work

Run `node tools/check-policy-content-space.mjs`.

- Synthetic declaration reorder is byte-identical (rows and pointers).
- Inserting a new item/slot/material/stat/effect/ability/landmark changes row count and pointers while every existing semantic token and linked key remains exactly equal. Removing an item removes its effect/cost without altering retained item descriptor; numeric stat edits affect only corresponding semantics.
- Actual field/boss gate admission by ordinary mapped command; all dynamic choice commands accepted by actual validator and deep-equal existing V3.1 candidate packets.
- Dense field fixture has 32 visible loot rows, all present in research observation rather than artificial 24-row observation cap. The legacy curated legal action vocabulary is deliberately not claimed expanded.
- All spatial visibleKind ordinal columns are zero; links preserve visible material identity; hidden distant type/HP and opposite region-level changes do not alter observation. Current and remembered region level/age, own combat recovery/chain/follow/cooldown, incoming shadow telegraph and offering link discrimination verified.
- No training, release, quality grade or learned zero-shot compatibility claim.
