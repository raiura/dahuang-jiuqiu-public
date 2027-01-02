# Dahuang Jiuqiu World Data

[简体中文](README.md) | English

> **Language note**: The software interface itself remains in Simplified Chinese; these English documents do not mean the interface has been localized.

This directory holds the public **world-template snapshot (a subset)** for reading, running, and reference when adapting: most files are the 2026-12-26 snapshot, and `factions.json` was added on 2026-12-28 from the current MongoDB raw documents. It is the public template snapshot in the source repository, not the complete runtime database and not a player save; the authoritative runtime data is still the user's local MongoDB.

> **Difference from the Release portable package**: The story export in the portable package is more complete (current `v2027.01.02` package: 10 factions / 11,418 beads / 140 scenes / 32 characters / 8 worldbooks / 5 responsive objects (应物) / 28 schedules / 117 gallery image slots). This directory is a public snapshot; it does not contain the full Thousand-Eyes Beads (千目凝珠) export, but `factions.json` now includes the 10 factions (exported on 2026-12-28 from the current database raw documents). This template snapshot does not include the 9 Xingluo Town scenes (added on 12-29), Yinshuang v3 eight expressions, or the CG wiring for those 9 scenes from the Release story; installed content is based on the story in the Release package.

## Snapshot contents (2026-12-26; `factions.json` added 2026-12-28)

| File | Contents | Count |
|:--|:--|--:|
| `games.json` | Game definitions | 1 |
| `characters.json` | Character definitions | 31 |
| `scenes.json` | Scenes and topology | 130 |
| `worldbookentries.json` | Worldbooks | 7 |
| `factions.json` | Factions and faction definitions (added 2026-12-28 from current MongoDB raw documents) | 10 |
| `characterschedules.json` | Character schedules | 10 |
| `calendarconfigs.json` | Calendar configurations | 2 |
| `gallery-v2.json` | CG metadata | 116 records (109 unique image URLs) |
| `objects.json` | Responsive-object definitions | 3 |
| `settings.json` | Redacted base configuration; key fields must be empty | 1 |

These JSON files are export wrappers with `timestamp` / `collection` / `count` / `docs`, not bare arrays. The 116 records in `gallery-v2.json` include same-image aliases; the current `v2027.01.02` Release story's 127 export records merge by image URL into 117 installed gallery image slots (the export also explicitly excludes 1 test-only gallery record). `factions.json` keeps the current database's raw fields (including `dynamics` and runtime-condensed relations), so its export time is later than the other 12-26 snapshots; it is still not a full production-database export.

## License note

This directory is part of Dahuang Jiuqiu's **creative content / setting data**, made public with the project for reading, running, and reference when adapting, and is **not relicensed under MIT**; for the MIT scope covering code and documentation and the rights boundaries, see the root [README](../../README.en.md) ([简体中文](../../README.md)) and [THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md).

## Not allowed in this directory

- User accounts, saves, conversation history, real user AI configuration, and full production database exports or unreviewed backups.
- `.bak` files, history cleanup, archaeology, and temporary migration files.
- Private documents, absolute local paths, and private-repository links.
- Third-party material whose public-use rights have not been confirmed.

## Updates

Long-term maintenance happens in DHJQBase; this repository receives approved public snapshots as part of periodic public releases. The current public branch is `master`; do not commit private data or unreviewed backups to this repository. Apart from `factions.json`, added on 2026-12-28, this snapshot is the 2026-12-26 frozen template; compared with the complete runtime database, it may omit test-only scenes or temporary configuration; the local runtime database is authoritative in practice.
