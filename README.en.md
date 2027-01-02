# Dahuang Jiuqiu

[简体中文](README.md) | English

> A locally run AI role-playing world built around Thousand-Eyes Beads (千目凝珠).

> **Language note**: The software interface itself remains in Simplified Chinese; these English documents do not mean the interface has been localized.

Dahuang Jiuqiu is more than a chat page: it has characters, scenes, worldbooks, schedules, time progression, and memory structures. Players walk through the world, talk with characters, travel together, and advance through shichen (时辰, traditional two-hour periods); characters' experiences settle into beads that can be revisited and that participate in later narrative.

This repository contains only **publishable engineering code and documentation, together with the public world-template snapshot of Dahuang Jiuqiu**, for users to pull, read, run, and adapt.

## What it does

- **Characters and world**: character cards, the scene tree, worldbooks, factions, and schedules together form the world's foundational data.
- **Dialogue and narrative**: players talk with characters, and the system assembles context from the scene, who is present, and existing memories.
- **Thousand-Eyes Beads**: experiences, rumors, movement, relationships, and other content are recorded, revisited, and condensed as beads, rather than existing only as a string of chat messages.
- **Time and schedules**: the world has its own shichen (时辰), calendar, and character schedules; movement and events enter the same temporal order.
- **Local saves**: saves, user configuration, and AI keys stay on the user's own machine and are not distributed with the public repository.
- **Portable operation**: provides a lightweight Windows portable package, start/stop controls, story-package import/upgrade, and public-content review tools; CG images in the lightweight package use PicGo external links.

## Who it is for

- Players who want to experience Dahuang Jiuqiu locally.
- Developers interested in “memory structures + character narrative + world time”.
- Authors who want to rewrite characters, scenes, worldbooks, or narrative rules.
- People who want to build on this project.

## What it is not

- It is not an online SaaS that requires connecting to the author's server.
- It does not bundle any real or test API keys.
- It does not include the author's private discussions, production saves, real user data, or internal fix history.
- It does not treat a single AI reply as the whole worldview; world content is maintained jointly by code, templates, and beads.

## Current release

- **Public release**: **2027-01-02** (Gitee Release of this repository, tag `v2027.01.02`).
- **Baseline**: **2027-01-02 code snapshot**; `appVersion 2.2.0`, `storyVersion 2027.01.02-alpha.1`.
- **Highlights**: reworked time-space/calendar and schedule editors, shared scene picker, author-view save selector, roster container and world-map character layer; free-form closing text (≤80 characters) with “end and go”; character mood emblem, eight emotions, Yinshuang v3 portrait/expressions, and CG for 9 Xingluo Town scenes; name-based inner-monologue labels, Director V2 constraints on turning demeanor into spoken lines; four-layer history feed V2, roster by in-book status, relationship-pair input fixes, vector default 1024 and 401 circuit breaker; Xiangshu D1 star default outlet and decisionJudge labels. Story data was re-exported read-only from the current database: **140 scenes / 11,418 beads / 127 gallery export records (117 installed image slots) / 10 factions**. See [RELEASE-NOTES-20270102.en.md](RELEASE-NOTES-20270102.en.md).
- **Previous releases retained**: the `v2026.12.29` and `v2026.12.26` Releases, their lightweight ZIPs and [12-29](RELEASE-NOTES-20261229.en.md) / [12-26](RELEASE-NOTES-20261226.en.md) release notes remain available and are not overwritten.
- **Provided by the public Release**: the Windows **lightweight portable package** (without CG; the story and UI are retained; images use PicGo external links and require internet access).
- **The full offline portable package** (with local CG) **is not provided as a public Release attachment**. To obtain it, contact the author or join QQ group **132826396**; please do not post API keys, saves, or `config\local.env` in the group.

This repository contains the reviewed public code and documentation, plus the `data/world/` public world-template snapshot. The complete story export is provided only in the Release portable package (the lightweight package does not include local CG); player saves, real user configuration, and internal history are not distributed with the repository. Portable start/stop, story-package import/upgrade, resource localization, story-package reference checks, and full-book export tools are all in `packaging/` and `backend/` of this repository.

The project uses the MIT License; see [LICENSE](LICENSE) for the full text. **For the scope of MIT and the rights boundaries around creative content and third-party components, see “License and author positions” below.**

## How regular users run it

The Windows lightweight portable package is published on this repository's [Releases](https://gitee.com/light40boy/dahuang-jiuqiu-public/releases/tag/v2027.01.02) page. For release notes, see [RELEASE-NOTES-20270102.en.md](RELEASE-NOTES-20270102.en.md) ([简体中文](RELEASE-NOTES-20270102.md)). Previous [v2026.12.29](RELEASE-NOTES-20261229.en.md) and [v2026.12.26](RELEASE-NOTES-20261226.en.md) release notes are also retained. Download and **fully extract** it, then run:

```text
start-dahuang.cmd
```

After startup, the browser should open `http://127.0.0.1:3100`; if it does not open automatically, visit that address manually. On first startup, a local administrator account `admin` is created automatically with the initial password `admin123` (see [packaging/说明.en.txt](packaging/说明.en.txt) / [简体中文](packaging/说明.txt) for details). Run `stop-dahuang.cmd` when finished. You must configure the AI service yourself on the settings page; do not commit real keys to the repository or send them to others.

> **Security note**: The portable edition listens only on `127.0.0.1` by default (both the backend and MongoDB are loopback-only). The default credentials `admin/admin123` are only suitable for a local machine you fully trust; this version does not yet provide an interface for changing the administrator password. Do not map ports `3100` or `27017` to the LAN or the public internet, and do not store API keys or sensitive saves on shared computers. If you need multi-user or multi-machine access, wait for a future version with password change and access control; do not expose the ports yourself.
>
> **Lightweight package and CG**: The lightweight package does not include local CG images; character portraits, scene images, and so on in the story point to PicGo external links, and **displaying images requires internet access and depends on image-host availability**. To view CG offline or keep a collection, use the full offline package (contact the author / QQ group **132826396**). To reduce size, the lightweight package removes source maps (debug mapping files) from dependency packages; this does not affect program operation.

For portable usage instructions, see [packaging/说明.en.txt](packaging/说明.en.txt) ([简体中文](packaging/说明.txt)); for AI keys and model configuration, see the [AI API Configuration Guide](AI-CONFIGURATION.en.md) ([简体中文](AI-CONFIGURATION.md)).

## Upgrading from an older package (12-24 / 12-26 / 12-29 → 2027.01.02, keeping saves)

1. First run `stop-dahuang.cmd` in the old directory, and back up the old directory's `data` and `config`.
2. Extract the lightweight package completely into a **new regular directory**.
3. Copy the old directory's `data` **in full** into the new directory, and copy **`run\story-install.json`** from the old directory to the same location in the new directory (it makes the new package perform an “upgrade import” rather than a fresh first install).
4. Do not overwrite the new package's `config` directory as a whole: keep the new package's `config\portable.json`; the old `config\local.env` may be kept (it contains the local JWT / keys).
5. Start the new package. On first startup, story data is upgraded to `storyVersion 2027.01.02-alpha.1`; existing saves and runtime fields are preserved. Continue playing from your old save after the upgrade.
6. **If the old directory has no `run\story-install.json`, do not copy the old `data`**; use the freshly extracted package directly.
7. Keep the old directory until the new package is confirmed working, then decide whether to keep or remove it.

For more detailed steps and log information, see [packaging/说明.en.txt](packaging/说明.en.txt) ([简体中文](packaging/说明.txt)).

## How developers run it

This version was tested on Windows x64 with **Node.js 25.2.1** and **MongoDB 8.2.7**; other versions have not been verified. The backend is in `backend/`:

```powershell
cd backend
npm ci
Copy-Item .env.example .env
npm start
```

Connect only to an isolated test database; do not connect to or modify the author's production database. For development/testing, use your own random `JWT_SECRET` and keys; keep real keys only in your local `.env` or on the settings page, and never commit them. The project does not bundle any real or test API key.

> **Development-mode listening note**: The portable launcher sets `HOST=127.0.0.1`; when you run `npm start` directly without setting `HOST`, the backend listens on all network interfaces by Node's default behavior. If you do not need LAN access during development, set `HOST=127.0.0.1` or isolate it with a firewall; do not expose development ports to untrusted networks (this version's default administrator password has no password-change entry).

Before submitting changes, run the public-repository mechanical check (**provided only in the source repository; not included in the portable package**):

```powershell
node packaging/check-public-requires.js
```

It requires every relative `require` / `import` to resolve to a file shipped in the repository.

To configure AI, read the [AI API Configuration Guide](AI-CONFIGURATION.en.md) ([简体中文](AI-CONFIGURATION.md)).

## Directory tour

| Path | Contents |
|:--|:--|
| `backend/` | Express/MongoDB backend, narrative and time-progression services |
| `public/` | Browser frontend, panels, and styles |
| `js/` | Shared scripts for root pages |
| `packaging/` | Story packages, portable launcher, resource review, and public checks |
| `data/world/` | Public world-template **snapshot (subset)** of Dahuang Jiuqiu, not the complete runtime database |
| Root HTML | Mountain Gate landing page, main interface, settings, and editing entry points |

`data/world/` contains the public 2026-12-26 world-template snapshot (1 game / 31 characters / 130 scenes / 7 worldbooks / 10 character schedules / 2 calendars / 116 gallery records (109 unique image URLs) / 3 responsive objects (应物) / **10 factions**). `factions.json` was added on 2026-12-28 from the current MongoDB raw documents; the other files remain the 12-26 snapshot. It is not the same dataset as the complete story export in the Release portable package. After installation, the runtime database comes from the story inside this Release package (10 factions / 11,418 beads / 140 scenes / 32 characters / 8 worldbooks / 5 responsive objects / 28 schedules / 117 gallery image slots; the export manifest has 127 records with same-image aliases). This story updates Yinshuang v3 portrait/eight expressions, CG wiring for 9 Xingluo Town scenes, and adds 3 Lu Cangxue qianlong beads (with 3 relationship tags); the `data/world/` snapshot does not include these updates. For details on the data itself, see the source repository's [`data/world/README.en.md`](https://gitee.com/light40boy/dahuang-jiuqiu-public/blob/master/data/world/README.en.md) ([简体中文](https://gitee.com/light40boy/dahuang-jiuqiu-public/blob/master/data/world/README.md)); this directory is not included in the portable package.

## Public scope and long-term maintenance

- `DHJQBase` is the complete project, maintained over the long term and continuously updated.
- This repository is a periodic public release and does not mirror DHJQBase's private history.
- `data/world/` provides only the current public world-template snapshot (a subset); backups, player saves, real user configuration, and cleanup archives are not distributed with the repository.
- For the public scope and release rules, see [PUBLIC-CONTENT.en.md](PUBLIC-CONTENT.en.md) ([简体中文](PUBLIC-CONTENT.md)).
- For third-party runtime and dependency licenses, see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and `LICENSES/`.

## License and author positions

### License scope

- **Software code and documentation**: licensed under the [MIT License](LICENSE). You may freely use, modify, merge, distribute commercially, and redistribute in closed-source form, provided you retain the copyright notice and license notice.
- **Dahuang Jiuqiu creative content**: story text, characters, scenes, worldbooks, schedules, and other setting data (including the `data/world/` templates and the Release story export), as well as CG artwork, are original to or provided by the author unless otherwise noted, and are **not relicensed under MIT**; copyright remains with the author or the respective rights holder. They are provided with this project/Release for downloaders to play, read, and study personally; this does not grant an independent authorization to use the creative content, and other uses require permission from the author.
- **Third-party components**: Node.js, MongoDB, npm dependencies, and the frontend library `pinyin-pro` (MIT) bundled with the Release are distributed under their respective licenses; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and `LICENSES/` for details.

`LICENSE` is the standard MIT text and is not changed by the scope statement above; creative content and third-party components are not covered by the MIT grant.

### Author positions (not license terms, and not conditions on MIT)

The following two points are **author positions, not license terms, and not preconditions for use, modification, or distribution**; not following them does not invalidate the MIT grant and does not impose additional license restrictions. The author states them publicly as the project's values for downstream reference.

**1. Users choose their own AI service**

Users have the right to decide which model provider, which model, which keys, and which endpoints to use. The author opposes locking users to a specified provider, endpoint, or the author's relay server, and opposes removing the ability to configure them yourself.

**2. Data belongs to users**

Saves, account configuration, API keys, world modifications, and generated content belong to the user running the software, not to the author. This project does not send user data back to the author's servers; the author opposes modifications that silently collect, upload, or take away user data, and wants data to remain exportable and migratable.

If you distribute or modify this project, the author hopes (but does not require) that you state these two positions in your README or About page so downstream users are informed.

## Contributing and feedback

You are welcome to read, pull, and adapt the project. Do not submit keys, real user data, production saves, private paths, or material whose public-use rights have not been confirmed.

Public versions should remain runnable, reviewable, and reversible; new files must also pass reference-closure and secret checks.

For feature and usage questions, use this repository's [Issues](https://gitee.com/light40boy/dahuang-jiuqiu-public/issues). Redact logs and account information first; do not post API keys, `config\local.env`, or real saves in public areas. If you need the full offline portable package or cannot provide feedback publicly, you may join QQ group **132826396**; please also do not send keys, real saves, or personal sensitive information in the group.
