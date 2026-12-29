# Dahuang Jiuqiu Public Edition · 2026-12-29 Runtime Snapshot (v2026.12.29)

English | [简体中文](RELEASE-NOTES-20261229.md)

> **Language note**: The software interface itself remains in Simplified Chinese; this English document does not mean the interface has been localized.

| Item | Value |
|:--|:--|
| Public release | **2026-12-29** |
| Gitee Release tag | **`v2026.12.29`** |
| Baseline | **2026-12-29 code snapshot** (includes the 2026-12-28–12-29 governance of blocked chains) |
| `appVersion` | **2.2.0** (unchanged; `minAppVersion` remains 2.2.0) |
| `storyVersion` | **2026.12.29-alpha.1** |
| Release attachment | **Windows lightweight portable package (without CG)**, about 99 MB; size and SHA-256 are those shown in the Release attachment area and `SHA256SUMS.txt` |
| Full offline package | **Not attached to the public Release**; contact the author or join QQ group **132826396** |

> **Read this first**: this release is still the **lightweight package without CG**. Images in the story point to PicGo external links and require internet access and a working image host. For the full offline package with local CG, contact the author or join QQ group **132826396**. The previous `v2026.12.26` Release and lightweight ZIP remain available and are not overwritten.

## 1. What this release is

- This is a new public snapshot after `v2026.12.26`. Its focus is not new gameplay, but **clearing the blocked chains identified in the 2026-12-28–12-29 governance work**: identity leakage across saves, information provenance and hearsay false positives, backup OOM, opening materialization, voice timing, memory recall, yao verdicts, and the director contract.
- The code baseline is updated to 2026-12-29. The 2026-12-27 intelspread source-contamination relay fix, which the 12-26 release explicitly did not include, is included here.
- **Story data was re-exported read-only from the current database** rather than keeping the 12-26 freeze: 10 factions / 11,415 beads / 140 scenes / 32 characters / 8 worldbooks / 5 responsive objects (应物) / 28 schedules / 118 gallery export records (108 installed image slots).
- Compared with the 12-26 story: **scenes +9 (131→140), beads +4 (11,411→11,415)**, plus Xingluo Town rest rooms/resident street content. Character, worldbook, responsive-object, schedule, and faction totals are unchanged. The gallery export stays at 118 records: this export explicitly excludes 1 “洗剑池·AI实验场（实测专用）” gallery record because it shares the URL of the existing “洗剑池” image and would overwrite the public gallery display name if imported. Installed image slots remain 108.
- The test scene `scn_ai_explore_lab` already existed in the 12-26 public release; only the new test gallery record is excluded via `excludedGalleryIds`, leaving the public gallery display name unchanged.
- `data/world/` remains the **2026-12-26 public template snapshot plus `factions.json` (added 2026-12-28)**; it does not track the new story additions. The installed runtime database is defined by the story inside the Release package.
- `appVersion` stays `2.2.0`; `storyVersion` is bumped to `2026.12.29-alpha.1`. Existing saves trigger the story upgrade path; do not overwrite old `data` without a backup.

## 2. Main blocked chains addressed in this release

### 2.1 Per-save player identity and information provenance

- **Per-save player identity isolation**: player-character templates materialize only the character selected for that save; multi-save synchronization, character-card and editor read/write paths are isolated per save, and the global `isActive` bypass that let an active character in one save contaminate another has been retired from this chain.
- **Two-stage opening materialization**: opening-critical materialization completes first, with the remainder filled in afterward, reducing startup waits and the race in which dialogue reads a half-materialized save.
- **Hearsay does not silently become first-hand memory**: the sealing audit adds a “rumors heard in this scene (proves only that it was heard, not that it is true)” material section and criteria. A player's retelling can enter the legitimate relay chain, but presenting it as personal experience is still blocked.
- **Legitimate retelling is not falsely flagged**: in an offline A/B, the strict profile's false-positive rate on legitimate hearsay dropped from 100% to 0%, while negative detection remained 100%. This is an offline criteria result, not proof that every real-dialogue case has been exhausted.
- **Relay chains and relationship events**: hearsay retains origin, hop, and confidence; relationship changes are carried by events, and faction-internal chronicles are separated from publicly known lineage so outsiders do not suddenly know internal affairs.

### 2.2 Director chain, voice messages, and condensation

- **Emergent-director contract V2**: enabled by default outside tests; `EMERGENCE_CONTRACT_V2=off` is an explicit fallback. The actor draft's “wish to say”, demeanor, and inner intent feed the director's finalization; the director coordinates and finalizes rather than replacing the actor's authorship.
- **Voice-message timing and cross-day condensation**: voice messages enter the unified timeline, and cross-day messages are grouped and condensed by day, fixing wrong-date placement and cross-day ordering gaps.
- These changes clear blocked chains. The project does not claim that a single finished script proves “subjectivity emergence”; confirmed, falsified, and untested boundaries are documented separately.

### 2.3 Thousand-Eyes Beads recall and yao verdicts

- **Four native recall channels**: forgetting curve, field/hexagram resonance, vector, and important events. They are enabled by default outside tests (vector recall still depends on your configured embedding model; without one, the available fallback applies). Their division of labor is:
  - vector recall handles **exact original wording** and code-like details;
  - the forgetting curve handles **condensed imagery** resurfacing across time;
  - calendar anchors provide **exact elapsed days**;
  - field/yao resonance handles old events related to “here and now” and the hexagram.
- **Evidence boundary**: experiments support “exact wording via vector, condensed imagery via curve, elapsed days via program anchors”, and also show that **recall reaching the prompt ≠ the actor will say it**. Field-hexagram recall passed pre-registered blind tests, but outward expression remains limited.
- **Y-B7 yao-verdict coordinates**: Chen-condensation verdict input now includes the six-yao meanings and current-state coordinates; enabled by default outside tests. The second offline blind test met all four criteria: yao 2 share **94.4%→4.5%**, all six yao covered, largest single yao 54.5%, and paired blind comparison **15:0:2 (p=0.0001)**, breaking the long-standing domination of yao 2.
- **Experiments still off by default**: `fieldResonance`, `resonanceFlesh`, and `liveYaoResonance` remain off by default; they have supporting evidence and also falsified or unsupported boundaries, and are not enabled by this release. The endpoint-return direction hint for Y-B7 is loaded in code and still awaits the next live sealing verification.

### 2.4 Stability and content

- **Streaming backup against OOM**: backup now writes as a stream instead of serializing a large collection into one string; measured peak heap increment dropped from about **3366.6 MB to 67.8 MB (-97.99%)**.
- **Nine new Xingluo Town scenes** (rest rooms, resident street, and related interiors); 7 character schedules moved to the new locations; Xuanqiu-related setting and event-bead boundaries filled; editor save crash fixed.
- **Xiangshu D1 minimal governance**: star canonical, derive-bazi, season dual-track, and public labels are implemented as **read-only/isolated previews**. Default generation output, real consumer adapters, legacy-data migration, and runtime unification are **not switched on**; D2, combat, invitation, and SLG are not enabled.

## 3. Data and compatibility

- **Data counts**: export reports 10 factions / 11,415 beads / 140 scenes / 32 characters / 8 worldbooks / 5 responsive objects / 28 schedules / 118 gallery records (an additional 1 test-only record is explicitly excluded); after same-image URL merging, import installs **108 gallery image slots**. The 山门 record already points to the replacement image and the legacy 404 URL is no longer exported; the replacement table remains for compatibility and does not participate in the 108 count.
- **About the additions**: the 9 new scenes are in the Xingluo Town rest-room/resident-street area; the `data/world/` template snapshot does not include them. Users of the template should rely on the Release story or their own runtime database.
- **`storyVersion` upgrade**: when upgrading from a 12-24 or 12-26 package, follow `packaging/说明.en.txt`, keep the old `data` and `run\story-install.json`; the new package upgrades the story to `2026.12.29-alpha.1` while preserving old saves and runtime fields.
- **Old-save residue**: local image paths inside old saves' `data.worldSnapshot` are **not migrated automatically**; story slots whose URLs you changed manually are updated by `_id` during upgrade; self-added slots with different `_id` values are outside the migration scope. Back up `data` before upgrading.
- **Previous release retained**: `v2026.12.26` Release assets and `RELEASE-NOTES-20261226.en.md` remain unchanged and downloadable.

## 4. Release attachments and verification

- The attachment is a **lightweight ZIP** built from the public repository, with `SHA256SUMS.txt`; verify the SHA-256 and fully extract before use.
- **Story export check**: the read-only dry-run checked **12,222** references, resolved **12,222**, with **0** unresolved; 3 test-identity schedules were legitimately excluded (not counted among the 28), and 1 test-only gallery record was excluded via `excludedGalleryIds` and recorded in `excludedByConfig`.
- **Story contents**: all 10 JSONL files parse; 118 `gallery-v2` records merge into 108 installed image slots by image URL; local CG assets were removed and all story image/scene references point to PicGo external links.
- **Package reconciliation**: ZIP and extracted directory were reconciled file by file (missing/extra/size/SHA-256); the lightweight variant contains no `assets/`, source maps, `.bak` files, candidate guide, or real keys.
- **Smoke tests**: before this release, a fresh install (first start about 100–116 seconds, second start a few seconds) and a **12-26 → 12-29** upgrade (about 30 seconds, old save preserved) were run and re-verified on the final package, including isolated ports, loopback-only listeners, story-health counts, all-remote gallery references, and test API 404. The 12-24 → 12-29 path was not re-run in this batch; the `gallery-v2` same-`_id` migration compatibility fix remains in place (that path was verified for 12-24 → 12-26).
- **Runtime boundary**: the portable environment listens only on loopback; the default administrator remains `admin / admin123`, and there is still no password-change UI. Do not store keys or saves on shared computers, and do not expose ports 3100/27017.
- **Not covered**: real AI conversations (no real key), real browser clicks through every page, per-image rendering checks, the full Jest/Playwright suite, upgrades from 12-22/r3 or earlier saves, and gallery merge UI. External image availability depends on the current network and image host; this release does not guarantee permanent availability.

## 5. Known limitations and open items

- **A stage close-out is not completion of everything**: identity isolation and information propagation reached the P0 stage close-out (P0-A/P0-B and UC-ISO closed), while P1 semantic unification/annotation and P2 public interfaces/long-term metrics have not started. The `taintRule` threshold profile and whether formal sealing should include the player's identity ledger are still awaiting decisions.
- **Remaining internal items**: occasional source-attribution drift (the actor merging player-provided hearsay into an old impression), template-lag reminders for old saves, and a frontend warning for materialization gaps remain open. Connecting the worldbook “wind-object source” is a separate item and is not part of this release.
- **Memory recall**: `fieldResonance`, `resonanceFlesh`, and `liveYaoResonance` are off by default; Y3 “evolutionary stance echo” was not automatically supported; “re-enacted knot” layers 2/3 lack judgeable samples; the project does not claim that L-3 “autonomous mental life” has been proven.
- **Y-B7**: enabled by default outside tests, but the endpoint-return direction hint still awaits the next live sealing verification. If you observe abnormal yao touching or obvious repetition in real dialogue, keep logs and report it.
- **Xiangshu D1**: the four read-only previews are complete, but default generation output, real consumer adapters, legacy-data migration, and runtime unification are incomplete. A passing read-only preview does not mean production adoption.
- **Historical open items from 12-26**: release-gate sign-off, certain scene spatial descriptions, claim-audit scope, director-chain compatibility fallback, and other historical limitations are not automatically closed by this release; this is a public snapshot, not proof that all historical acceptance is complete.
- **First-start window**: after `start-dahuang.cmd` reports ready, admin/data initialization may continue for a few seconds; if the first login reports an unknown user or wrong password, wait a few seconds and retry.
- **Other**: the default admin password still has no change UI; AI configuration has no model quick-switch, balance display is DeepSeek-official only, token usage is not a complete ledger; full-book import S2 is not connected; the lightweight package depends on the image host.

## 6. License

- Software code and documentation: **MIT** ([LICENSE](LICENSE)).
- Story text, characters, scenes, worldbooks, schedules, and other setting data, and CG artwork: unless otherwise noted, original to or provided by the author and **not relicensed under MIT**; copyright remains with the author or rights holder. They are distributed with the project/Release for play, reading, and personal study; for other uses, contact the author.
- Third parties: Node.js (MIT), MongoDB Community Server 8.2.7 (SSPL v1; applicable components also carry MPL/third-party notices), npm production dependencies (their own licenses), and the frontend library `pinyin-pro` 3.29.2 (MIT). See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and `LICENSES/`.
- “Users choose their own AI service” and “data belongs to users” in the README are author positions, **not license terms and not additional conditions on MIT**.

## 7. Feedback and contact

- Bugs and usage questions: [Gitee Issues](https://gitee.com/light40boy/dahuang-jiuqiu-public/issues) of this repository. Redact logs first; do not post API keys, `config\local.env`, real saves, or personal data.
- Full offline package / private feedback: QQ group **132826396** (state your purpose).
- Previous v2026.12.26 release notes: [RELEASE-NOTES-20261226.en.md](RELEASE-NOTES-20261226.en.md).

---

*2026-12-29 · Dahuang Jiuqiu public runtime snapshot*
