# Dahuang Jiuqiu Public Edition · 2026-12-26 Frozen Snapshot (v2026.12.26)

[简体中文](RELEASE-NOTES-20261226.md) | English

> **Language note**: The software interface itself remains in Simplified Chinese; these English release notes do not mean the interface has been localized.

| Item | Value |
|:--|:--|
| Public release | **2026-12-28** |
| Gitee Release tag | **`v2026.12.26`** |
| Baseline | **2026-12-26 staged code freeze** + 2026-12-27 release-preparation patch |
| `appVersion` | **2.2.0** |
| `storyVersion` | **2026.12.26-alpha.1** |
| Release attachment | **Windows lightweight portable package (no CG)**, about 99 MB; size and SHA-256 are subject to the Release attachment area and `SHA256SUMS.txt` |
| Full offline package | **Not in the public Release attachments**; contact the author or join QQ group **132826396** |

> **Read this first**: The public Release attaches only the **CG-free lightweight package**. Images in the story point to PicGo external links, which require internet access and depend on image-host availability; for the full offline package with local CG, contact the author or join QQ group **132826396**.

## 1. What this version is

- Based on the **2026-12-26 code freeze**; story data remains the 12-26 export and is not re-exported from the current database.
- Adds the 2026-12-27 release-preparation patch: **revisions to the Chinese documentation, English versions, third-party licenses and notices, CG-free lightweight packaging, the portable-mode loopback-listening security patch, and the lightweight-package gallery upgrade compatibility fix**.
- **Does not include** the 2026-12-27 main-repository intelspread source-contamination relay fix (`6188d256`). This version is not on the 12-27 code line.
- Core gameplay matches the 12-26 public candidate: Terminal-State Roaming (终态游境), the Thousand-Eyes Beads (千目凝珠) Director chain enabled by default in all modes (the standard compatibility chain serves only as an automatic fallback or an explicit opt-out), expanded Xingluo Town content, claim audit and provenance labeling, and a stopgap fix for the spatiotemporal configuration page. This release preparation **does not change story content or gameplay**; runtime code receives only two small 2026-12-27 fixes (portable `HOST` listening and lightweight-package `gallery-v2` upgrade compatibility).
- At release time, `data/world/` was a **snapshot (subset)** of the public world templates: 1 game / 31 characters / 130 scenes / 7 worldbooks / 10 character schedules / 2 calendars / 116 gallery records (109 unique image URLs) / 3 responsive objects (应物); it did not contain `factions.json` at release time. The installed runtime database comes from the Release story package: 10 factions / 11,411 beads / 131 scenes / 32 characters / 8 worldbooks / 5 responsive objects / 28 schedules / 108 gallery image slots (118 export-manifest records, with 10 same-image aliases merged by URL).
- **2026-12-28 addendum (public repository)**: `data/world/factions.json` has been added with the 10 factions (exported from the current MongoDB raw documents); the Release attachment was not rebuilt—the story inside the package already contained these 10 factions. The other `data/world` files remain the 2026-12-26 snapshot.

## 2. Release changes relative to the 12-26 public candidate

1. **Public documentation revisions**
   - The README, AI configuration guide, content boundaries, world-template documentation, portable instructions, and release notes are synchronized to the release state.
   - Corrected outdated statements: the lightweight-package size; the actual dimension of `BAAI/bge-large-zh-v1.5` is **1024** (the page's old default may be 768 and must be changed manually); the embedding Base URL must be the full endpoint containing `/embeddings`; 「保存并测试」 (Save and test) saves first and tests only after saving succeeds, so a successful test means the current entries have been saved; the log list now includes `launcher.log` and rotated `mongo.log.*` files.
   - Added security notes on the default administrator credential risk, local-only listening, not mapping ports, and the absence of a password-change entry.
   - Wrote the contact guidance for the full offline package and QQ group into the README, portable instructions, and Release notes.
2. **English versions**
   - Added `README.en.md`, `AI-CONFIGURATION.en.md`, `PUBLIC-CONTENT.en.md`, `packaging/说明.en.txt`, `data/world/README.en.md`, and the English version of these release notes; a language switch was added at the top of the Chinese files.
   - The software interface itself remains in Chinese; the English documents do not mean the interface has been localized.
3. **Licensing and third-party notices**
   - `LICENSE` remains standard MIT, and the copyright line remains `Copyright (c) 2026 raiura <516677654@qq.com>`.
   - Clarified that MIT covers only software code and documentation; story/setting data and CG are original to or provided by the author and are not relicensed under MIT; the two community positions are explicitly non-license terms.
   - Added `THIRD-PARTY-NOTICES.md` and `LICENSES/`: the full official Node.js 25.2.1 MIT/third-party license text, MongoDB 8.2.7's SSPL/MPL/third-party notices and README, an npm dependency license summary and location notes, and the license and notice for the frontend library `pinyin-pro` 3.29.2 (MIT, Copyright (c) 2022-present zh-lx).
   - The portable package includes the English documentation and the above license files.
4. **Portable-mode listening security patch**
   - `backend/server.js` previously ignored the `HOST=127.0.0.1` set by the launcher; it now binds the listening address according to `HOST`.
   - In portable mode, measured testing confirms that the backend listens only on `127.0.0.1`; MongoDB was already bound to `127.0.0.1`. Development and other deployments without `HOST` set retain Node's default behavior.
   - **The default credentials are still `admin/admin123`, and there is still no interface for changing the administrator password**; use it only on a trusted local machine and do not map ports.
5. **Lightweight portable package**
   - Derived from the 12-26 complete candidate package: removed the local CG under `assets/` and `resources.json`, restored **583** local CG references in the story to **221 original PicGo external links**; removed the old candidate guide and `.bak` files; recomputed the story manifest, `contentHash`, and `package-manifest`.
   - The lightweight package's story hash changed from the full package's `682a79da…` to **`51be2e51f2dd2ec3d77066d0d6636681559a20aa749d3bbc4854f885ff484ba3`**. The change is because local resource paths were restored to external links and `resources` was removed from the manifest, **not because the story content was re-exported or rewritten**.
   - The lightweight package retains 10 factions / 11,411 beads / 131 scenes / 32 characters / 108 gallery image slots / 8 worldbooks / 5 responsive objects / 28 schedules; the export manifest still has 118 gallery records (10 same-image aliases).
   - To fit within Gitee's single-attachment size limit, `*.map` (source map) files under `backend/node_modules` were removed; license files were not removed, and dependency runtime code was not modified.
   - The original 12-26 complete candidate package is retained; it was not overwritten and was not uploaded to the public Release.
6. **Lightweight-package gallery upgrade compatibility fix**
   - In old 12-24 saves, gallery URLs are local paths. After the lightweight package restored them to PicGo external links, the import could not find old slots by `{url,gameId}` and its insert collided with the same `_id` (observed: `bg_dahuang` E11000), causing the `12-24 → lightweight` upgrade to fail.
   - Added a branch in `upsert` in `packaging/lib/import-story.js` for `gallery-v2`: when a document with the same `_id` exists in the same game, update that gallery slot's URL/content by `_id`; business identity for other collections is not relaxed. Added regression test `I-12` in the main repository's `backend/tests/story-import.test.js` (12/12 passed; the public repository does not include `tests/`) and re-verified with a real old 12-24 data upgrade smoke test (old save preserved; all 108 gallery slots use PicGo links).
   - This is a minimal 2026-12-27 compatibility fix required for old-save upgrades in the lightweight package; it goes beyond documentation-only changes and is recorded as such. It does not affect fresh installs or 12-26 story content.

## 3. Release attachments and verification scope

- The attachment is a lightweight ZIP built from the repository contents, accompanied by `SHA256SUMS.txt`; after downloading, verify the SHA-256 first and then extract it completely.
- The lightweight package has completed: per-file size/SHA-256 reconciliation between the ZIP and the extracted directory; story reference check (0 unresolved); fresh first-time import; 12-24 old package → 12-26 upgrade smoke test (saves preserved); the real `start-dahuang.cmd` / `stop-dahuang.cmd` entry points; and verification of the backend and MongoDB listening addresses.
- Story restoration check: after the external links in the 4 image-bearing files were reversed to local paths, they matched the complete package byte for byte; all 11,746 JSONL lines across the 10 files parsed; all 221 PicGo URLs are referenced by the story (no unused resources); and an HTTP HEAD check on 2026-12-27 returned `200` with `Content-Type: image/*` for all 221 URLs.
- **Not verified / not covered**: real AI conversations (no real key), page-by-page clicking in a real browser, image-by-image content/rendering comparison, the full Jest/Playwright suites, upgrades from 12-22/r3 or earlier saves, and clicking the gallery-merge UI. HTTP HEAD only proves reachability at the time of the check; the actual display of images after local images are removed from the lightweight package depends on your network and image host. If images are broken, check internet connectivity and proxy first.
- Unresolved items on the 12-26 freeze line are still disclosed truthfully; see section 5.

## 4. Running and security

- System: Windows 10/11 64-bit; the lightweight ZIP is about 99 MB, and at least 4 GB of free disk space is recommended. Node.js and MongoDB do not need to be installed; the bundled MongoDB cache is limited to 1 GB.
- First startup: after extracting completely, double-click `start-dahuang.cmd`; first initialization takes about 1–2 minutes; open `http://127.0.0.1:3100` and log in with `admin / admin123`; run `stop-dahuang.cmd` when finished.
- For detailed steps, upgrading from 12-24, logs, backups, uninstallation, and FAQs, see `packaging/说明.en.txt` in the root directory (简体中文: `packaging/说明.txt`); for AI configuration, see `AI-CONFIGURATION.en.md` (简体中文: `AI-CONFIGURATION.md`).
- **Security**: listens only on `127.0.0.1`; default credentials `admin/admin123` and no password-change interface. Do not map 3100/27017 to the LAN or the public internet, and do not store API keys/saves on shared computers. For multi-user access, wait for future password-change and access-control features.
- The lightweight package does not include local CG; images require internet access via PicGo. To obtain the full offline package, contact the author / QQ group **132826396** (do not post keys, saves, or `config\local.env` in the group).

## 5. Known limitations and unresolved items

- **Release gate**: `P0-Release` is still `needs_fix` (D1/D2 not signed off); the Hunter's Cabin pseudo-space bug — “entering a location never actually created” — is still `open`; H1/H1b still require final real-device verification. This version is a public snapshot, not proof that “all public-release acceptance is complete”.
- **First-start initialization window**: after `start-dahuang.cmd` returns ready, the backend may still be finishing administrator-account/data initialization for a few seconds. In this smoke run, an immediate login about 109.6 seconds after the first start returned 401; waiting and retrying succeeded. If login immediately after the first start reports a wrong username or password, wait a few seconds and retry; if it keeps failing, check the logs and report it.
- **Field-domain experiments**: field-domain no-response P0 and field-domain frame P0.1 remain test-only; `test-terminal-realm.html` is still an internal test page, and the related test APIs return 404 in production; these are not regular-player gameplay.
- **Roaming (游境)**: Terminal-State Roaming has entered the official pipeline, but which scenes are enabled depends on in-game data; it does not mean every scene has a complete roaming experience.
- **Six Vistas (六观)**: it is only scene setting / spatial language, not a factual boundary; it does not guarantee that the AI will not invent interiors or history.
- **Director chain**: it is not zero-fallback; on automatic timeout or when the Director does not finish, it uses the visible standard compatibility fallback. If there is no chain explanation / fallback marker, take a screenshot and record it.
- **Claim audit**: still being governed in stages; the default stance is conservative; `persona_facts_v1` is only a side-channel observation and is not used as a basis for formal isolation; `G-A2`, the worldbook “local-customs source”, and further governance of provenance and propagation chains are scheduled for later.
- **AI configuration**: quick model switching is not implemented; balance is only visible in the main-window settings and only supports official DeepSeek; token usage is not a complete ledger. The default recommended model and embedding dimensions are subject to the provider's console and actual output.
- **Story-package tools**: full-book import S2 is not yet integrated (S1 full-book export and the read-only “story-package reference check” are already available); the reference check only inspects references and is not equivalent to full-export acceptance. Local CG images exist only in `data\user-assets\` in the current extracted directory and are not automatically exported with story packages / complete books; real AI requires your own usable key.
- **Gallery**: imports use image URL as identity; after same-image aliases are merged, the installed state has 108 image slots (118 export-manifest records including 10 same-image aliases); the reference check reports 0 unresolved.
- **Old-save upgrade residue**: after a 12-24 save is upgraded, active gallery and scene entries use PicGo external links; however the old save's `data.worldSnapshot` may still contain old local image paths (168 occurrences in this smoke run's old save), which the current rendering path does not use. Story gallery slots whose URL the user changed manually will be reset to the story package's value by `_id` during upgrade (back up `data` first); local gallery slots the user added (different `_id`) are outside the migration scope; check gallery display afterward.
- **Lightweight-package specifics**: there is no local CG and the package relies on external PicGo; all 221 URLs were reachable via HTTP HEAD on 2026-12-27, but rendering was not checked image by image in a real browser; the full offline package is available only through the author / QQ group. This version does not include the 12-27 intelspread fix.

## 6. Licensing

- Software code and documentation: **MIT** ([LICENSE](LICENSE)).
- Story text, setting data such as characters/scenes/worldbooks/schedules, and CG artwork: original to or provided by the author unless otherwise noted, **not relicensed under MIT**, with copyright remaining with the author or the respective rights holder; provided with the project/Release for play, reading, and personal study; for other uses, contact the author.
- Third-party: Node.js (MIT), MongoDB Community Server 8.2.7 (SSPL v1, with MPL/third-party notices for applicable components), npm production dependencies (respective licenses), and frontend library `pinyin-pro` 3.29.2 (MIT) — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and `LICENSES/`.
- The statements “users choose their own AI service” and “data belongs to users” in the README are author positions, **not license terms and not additional conditions on MIT**.

## 7. Feedback and contact

- Feature and usage questions: this repository's [Gitee Issues](https://gitee.com/light40boy/dahuang-jiuqiu-public/issues). Redact before reporting; do not post API keys, `config\local.env`, real saves, or personal sensitive data.
- Full offline portable package / feedback that cannot be posted publicly: QQ group **132826396** (state your purpose).
- For a more detailed item-by-item verification checklist, refer to the documentation inside the 12-26 complete candidate package; the complete package is not among the public Release attachments and can be requested from the author through the channels above.

---

*2026-12-27 release preparation · 2026-12-28 public release · Dahuang Jiuqiu*
