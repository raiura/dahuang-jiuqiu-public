# Dahuang Jiuqiu Public Edition · 2027-01-02 Runtime Snapshot (v2027.01.02)

English | [简体中文](RELEASE-NOTES-20270102.md)

> **Language note**: The software interface itself remains in Simplified Chinese; this English document does not mean the interface has been localized.

| Item | Value |
|:--|:--|
| Public release | **2027-01-02** |
| Gitee Release tag | **`v2027.01.02`** |
| Baseline | **2027-01-02 code snapshot** (covering engineering updates from 2026-12-30 through 2027-01-02) |
| `appVersion` | **2.2.0** (`minAppVersion` remains 2.2.0) |
| `storyVersion` | **2027.01.02-alpha.1** |
| Release attachment | **Windows lightweight portable package (without CG)**; size and SHA-256 are those shown in the Release attachment area and `SHA256SUMS.txt` |
| Full offline package | **Not attached to the public Release**; an updated full offline package is available through the author / QQ group **132826396** |

> **Read this first**: this release is still the **lightweight package without CG**. Images in the story point to PicGo external links and require internet access and a working image host. For the full offline package with local CG, contact the author or join QQ group **132826396**. The previous `v2026.12.29` and `v2026.12.26` Releases and lightweight ZIPs remain available and are not overwritten.

## 1. What this release is

- This is a new public snapshot after `v2026.12.29`, covering the engineering work from 2026-12-30 through 2027-01-02: settings/time-space/schedule and scene editing, the roster container, world-map character layer, free-form closing input, emotion and CG presentation, inner-monologue and knowledge feeding, roster/relationship beads, and Xiangshu D1.
- **This is not a combat-system release**: the standalone Combat Framework P0 preview page (`combat.html`, a mock demo not linked from the main window) depends on `design/combat` assets that are not yet public, so it is **not included** in this public repository or package. It will be published in a separate batch after its assets move into a public directory.
- **Story data was re-exported read-only from the current database**: 10 factions / 11,418 beads / 140 scenes / 32 characters / 8 worldbooks / 5 responsive objects (应物) / 28 schedules / 127 gallery export records (117 installed image slots).
- Compared with the 12-29 story: **beads +3 (11,415→11,418), gallery export records +9 (118→127; installed slots +9), Yinshuang v3 portrait and eight expressions, and CG wiring for 9 Xingluo Town scenes**. Scene, character, worldbook, responsive-object, schedule, and faction totals are unchanged.
- Map coordinates: this snapshot also includes scene-coordinate updates — 7 new Xingluo Town scenes and Lianxiang Pavilion's back courtyard (怜香阁·后院) received map coordinates, and the garrison office (镇守府) y coordinate moved from 665 to 664; 销魂蚀骨楼·居室 and 星落镇外山坳·药棚 remain at 0,0 as in the previous snapshot.
- `data/world/` remains the **2026-12-26 public template snapshot plus `factions.json` (added 2026-12-28)**; it does not include the Yinshuang/CG/relationship updates. The installed runtime comes from the story inside the Release package.
- `appVersion` stays `2.2.0`; `storyVersion` is bumped to `2027.01.02-alpha.1`. Existing saves trigger the story upgrade path; back up `data` before upgrading.

## 2. Main updates

### 2.1 Settings, time-space, and scenes

- **Time-space/calendar page rework**: the time-space overview and calendar editor were reworked; the saved calendar snapshot stays immutable while editing.
- **Schedule editor rework**: search, single-entry saving, delete confirmation, and fixes for false dirty-state reporting.
- **Shared scene picker**: character schedule locations and new-game spawn points use the same hierarchical scene picker instead of manual paths. Scene entry cards, workbench polish, and activity-bar differentiation were updated accordingly.
- **Author-view “view save” selector**: the settings page can switch the save being read in read-only mode without changing the current playing save.
- **Roster container**: the main-window character rail moved into a roster container with a row-style full list, faction grouping, search, pinning, and secondary details.
- **World-map character layer**: characters gain a tri-state `showOnWorldMap` switch; the map and overview show a character layer, lower-layer character hints, quick entries, and region headcount badges; map visuals were also polished.

### 2.2 Free-form closing and “end and go”

- **Free-form closing input**: a free-text row above the close-dialogue button accepts up to **80 characters** of bracketed action or natural speech; `N/80` is shown live, with inline errors for overflow or disallowed content and no silent truncation.
- Common endings only fill the input and never send immediately; Enter inside the field triggers closing (IME composition is protected); closing a dialogue clears leftover input to prevent cross-scene leakage.
- **The player's own closing text is preserved**: it is inserted as a `player` segment before the AI closing segment in the closing bead.
- **“End and go”**: the destination is pre-checked read-only. For a unique remote destination, the flow first seals the dialogue and then uses the existing real movement chain. Ambiguous place names never trigger automatic movement; text-only closing without a destination never moves the player.
- The backend rejects invalid free-form input with HTTP 400 and an explicit reason before any lock or write; the frontend keeps the text and shows the reason instead of a generic sealing failure.
- Fixed the `sceneName` cold-cache `FALLBACK「某处」` short-circuit in destination pre-check and excluded the fallback “somewhere” candidate.

### 2.3 Emotions, expressions, and CG

- **Character emotions**: eight hand-drawn emotion icons, a single animated mood emblem above the head, and removal of the old emotion stripes; expression switching gains preloading/cache fixes for slow networks.
- **Yinshuang v3**: new brown-iris/ice-blue-demon-pupil v3 portrait and all eight expressions (`calm / happy / angry / sad / surprise / hurt / shy / serious`).
- **CG wiring for 9 Xingluo Town scenes**: Wenxiangshiwei Tower back room/guest room, Lianxiang Pavilion back-courtyard side room/pharmacy, Xiaohun Shigu Tower living room, Zhushi Street night-watch shed, mountain-foot herb shed, Zhennan residential street, and Caipo's home; `backgroundCG`, `gallery-v2`, and `data/world` were synchronized (the public `data/world` snapshot is not updated).
- The full offline package localizes these nine images and Yinshuang's expressions; the lightweight package uses PicGo external links.

### 2.4 Inner monologue, memory, and knowledge feeding

- **Monologue attribution and naming**: inner-monologue status/voice inputs use real character-name labels (B+S1); Director V2 rule 6.7 is tightened so “demeanor” is no longer authorized as a source of spoken lines (A1), reducing inner thoughts being arranged as speech; the thought-layer inner anchor reads only L1 game time; source-dialogue recall gains taint filtering and whole-sentence truncation.
- **Four-layer history feed V2**: new `knowledgeFeedComposer` / `knowledgeRelevance` / `subjectiveWorldDigestService`; thinking and directing share one precomputation; the roster is layered by in-book status (catalog counts, name lookup, category excerpts) so unacquainted names are not dumped into the model; `KNOWLEDGE_FEED_V2=off` falls back to the old feed.
- **Relationship-bead pair input fixes**: the pair prompt now spells out subject→target direction and that retelling old events is not a new event; target names resolve across both collections; head/tail windows avoid blind truncation; relationship label/meta are passed through.
- **Lu Cangxue ↔ Ye Guhan relationship backfill**: three Lu Cangxue-side qianlong beads and three relationship tags (life-saving grace / personal disciple / master-disciple) were added across the template and overlapping saves, without changing Ye Guhan's existing three beads.
- **Embedding configuration**: default dimension unified to 1024; 401/403 triggers an authentication circuit breaker of about 60 seconds; 4xx errors (except 408/429) are no longer retried with pointless backoff. The guide is updated in [AI-CONFIGURATION.en.md](AI-CONFIGURATION.en.md).

### 2.5 Xiangshu D1

- **Star default outlet**: shared `star-canonical-v1` UMD as the single Node/browser seven-field source; character static path, pre-save, dual star charts, and NPC/player derive all use the same outlet.
- **decisionJudge public labels**: the decision judge reads the public `xiangshu` labels (subject, basis, time basis) as a read-only consumer; prompts, AI output, policy, and persistence are unchanged.
- **Still limited**: legacy characters, saves, old JSON, and resonance were not bulk-migrated; strong-water Tianji/events, D2, combat, invitations, and SLG are not automatically enabled.

### 2.6 Sealing, stay/leave, and fixes

- **Ninth-breath sealing**: fixed the ceiling round returning early and losing the whole round, and the `sealRoundIndexOverride` default being misread via `Number(null)=0`; manual-close closing text now enters the sealed bead's `segments/flesh`, keeping zero writes during generation and no time advance.
- **Stay/leave resolution and narrative now share one source**: `nextSceneId` pass-through, sub-room reverse lookup, deduplication, unique exact-name priority, and exclusion of the current room as a destination; local-building disambiguation for multiple taverns with the same ground-floor hall name.
- Fixed thought-layer `aiConfig` not passing explicit CoT-off, audit whitelist/Director V2 anchor false positives, scene-name pre-check, and several other breakpoints, with regression tests added.

## 3. Data and compatibility

- **Data counts**: export reports 10 factions / 11,418 beads / 140 scenes / 32 characters / 8 worldbooks / 5 responsive objects / 28 schedules / 127 gallery records (an additional 1 test-only record is explicitly excluded); after same-image URL merging, import installs **117 gallery image slots**.
- New data: Yinshuang's eight expressions and v3 portrait, 9 scene-CG gallery records and matching `backgroundCG`, 3 Lu Cangxue→Ye Guhan qianlong beads (with 3 relationship tags), and character data updates such as the world-map layer switch.
- The test-only gallery record remains excluded via `excludedGalleryIds`, keeping the installed gallery display name “洗剑池”; `excludedByConfig` is recorded in the story manifest.
- **`storyVersion` upgrade**: when upgrading from 12-24/12-26/12-29 packages, follow `packaging/说明.en.txt`, keep the old `data` and `run\story-install.json`; the new package upgrades the story to `2027.01.02-alpha.1` while preserving old saves and runtime fields. This batch verified **12-29→2027.01.02**; 12-24/12-26 were not re-run in this batch.
- Local image paths inside old saves' `data.worldSnapshot` are not migrated automatically; story slots whose URLs you changed manually are updated by `_id`; self-added slots with different `_id` values are outside the migration scope. Back up `data` before upgrading.
- `data/world/` remains the 12-26 + factions snapshot and is not updated here; `v2026.12.29` and `v2026.12.26` assets remain available.

## 4. Release attachments and verification

- The attachment is a **lightweight ZIP** built from the public repository, with `SHA256SUMS.txt`; verify the SHA-256 and fully extract before use.
- **Story export check**: the read-only dry-run checked **12,237** references, resolved **12,237**, with **0** unresolved; 3 test-identity schedules were legitimately excluded, and 1 test-only gallery record was excluded via `excludedGalleryIds` and recorded in `excludedByConfig`.
- **Story contents**: all 10 JSONL files parse; 127 `gallery-v2` records merge by image URL into 117 installed image slots; local CG assets were removed and all story image/scene references point to PicGo external links.
- **Smoke tests**: before this release, isolated-port runs covered a fresh install, second start, and a **12-29→2027.01.02** upgrade (old save preserved), including loopback-only listeners, story-health counts, all-remote gallery references, and test API 404. An independent read-only audit has been completed and recorded internally.
- **Not covered**: real AI conversations, real browser clicks through every page, per-image rendering checks, the full Jest/Playwright suite, 12-24/12-26 upgrades, upgrades from earlier saves, gallery merge UI, and the Combat P0 page. External image availability depends on the current network and image host; this release does not guarantee permanent availability.

## 5. Known limitations and exclusions

- **Combat Framework P0 is not public**: `combat.html` and `public/js/combat` depend on non-public `design/combat` images and are not linked from the main window; they are not included in this public repository/Release. The page is a mock frontend demo only—no backend, AI, database, or settlement—and does not mean combat is complete.
- **Monologue attribution**: B+S1+A1 are implemented and deployed; experiments still show edge cases such as bracketed narration merging into speech, third-person inner thoughts leaking into speech, and double-readable quotations. No claim of statistical elimination is made; old monologues in historical saves are not rewritten.
- **Memory/knowledge feeding**: `KNOWLEDGE_FEED_V2` is enabled by default and can be explicitly set to `off`; roster layering/four-layer feeding were validated on current models and samples, not exhaustively on every model or old save; legacy-data migration/backfill is incomplete.
- **Xiangshu D1**: default outlet and decision consumer are connected; legacy characters/saves/resonance are not migrated; strong-water Tianji, D2, and others are not enabled.
- **Embeddings**: the default dimension is now 1024; update old configurations still set to 768 per the AI configuration guide; 401/403 circuit breaker lasts about 60 seconds, so wait briefly after fixing the key before retesting.
- **`data/world/`**: still the 12-26 + factions snapshot, without the Yinshuang expressions, 9 scene CGs, or relationship updates; the installed runtime uses the Release story.
- **Full offline package**: not attached to the public Release; an updated full offline package is distributed through the author / QQ group **132826396**. The lightweight package has no local CG and depends on PicGo.
- Existing items: the default admin password has no change UI; the portable edition is loopback-only; historical drift in old manual gallery records and player template beads is not cleaned; existing Phase construction open items remain documented separately.

## 6. License

- Software code and documentation: **MIT** ([LICENSE](LICENSE)).
- Story text, characters, scenes, worldbooks, schedules, and other setting data, and CG artwork: unless otherwise noted, original to or provided by the author and **not relicensed under MIT**; copyright remains with the author or rights holder. They are distributed with the project/Release for play, reading, and personal study; for other uses, contact the author.
- Third parties: Node.js (MIT), MongoDB Community Server 8.2.7 (SSPL v1; applicable components also carry MPL/third-party notices), npm production dependencies (their own licenses), and the frontend library `pinyin-pro` 3.29.2 (MIT). See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and `LICENSES/`.
- “Users choose their own AI service” and “data belongs to users” in the README are author positions, **not license terms and not additional conditions on MIT**.

## 7. Feedback and contact

- Bugs and usage questions: [Gitee Issues](https://gitee.com/light40boy/dahuang-jiuqiu-public/issues) of this repository. Redact logs first; do not post API keys, `config\local.env`, real saves, or personal data.
- Full offline package / private feedback: QQ group **132826396** (state your purpose).
- Previous release notes: [RELEASE-NOTES-20261229.en.md](RELEASE-NOTES-20261229.en.md), [RELEASE-NOTES-20261226.en.md](RELEASE-NOTES-20261226.en.md).

---

*2027-01-02 · Dahuang Jiuqiu public runtime snapshot*
