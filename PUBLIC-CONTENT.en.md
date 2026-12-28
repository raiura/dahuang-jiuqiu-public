# Public Content and Release Boundaries

[简体中文](PUBLIC-CONTENT.md) | English

> **Language note**: The software interface itself remains in Simplified Chinese; these English documents do not mean the interface has been localized.

## Responsibilities of this repository

- It contains only public code, documentation, and the public world-template snapshot of Dahuang Jiuqiu, for others to pull, read, run, and adapt.
- DHJQBase is the complete, long-term-maintained project; this repository does not mirror its private history.

## What may be included

- Backend, frontend, portable launcher, and story-package code.
- The public world-template snapshot under `data/world/` (a 2026-12-26 subset, not the complete runtime database; `factions.json` was added on 2026-12-28 from the current MongoDB raw documents).
- Redacted configuration examples, public usage documentation, English documentation, and public architecture documentation.
- For third-party runtime/dependency licenses, see `THIRD-PARTY-NOTICES.md` and `LICENSES/`.

## What must not be included

- Keys, passwords, cookies, real user data, production saves, and database backups.
- Private discussions, internal Yunzhi / Shilu / Guizang / memory files, and unapproved design drafts.
- Local agent state, internal tools, test screenshots, temporary debug output, and historical backups.
- Third-party material whose public-use rights have not been confirmed.

## Release and portable-package boundaries

- The public Release provides only the **Windows lightweight portable package**: it retains the complete story data, engine, interface, and portable runtime; it **does not include local CG images**. Image references in the story are restored to PicGo external links, and displaying images requires internet access and depends on image-host availability.
- The public Release **does not attach the full offline portable package** (with local CG, about 945 MB); contact the author or join QQ group **132826396** to request it. Please do not post API keys, saves, or `config\local.env` in the group.
- The lightweight package does not change the MIT grant for code and documentation, nor the ownership of rights in story/CG creative content; see below and “License and author positions” in the README ([English](README.en.md) / [简体中文](README.md)).
- Documentation and licenses in the portable package should be distributed with the package: `README.md` / `README.en.md`, `AI-CONFIGURATION.md` / `AI-CONFIGURATION.en.md`, `PUBLIC-CONTENT.md` / `PUBLIC-CONTENT.en.md`, `packaging/说明.txt` / `packaging/说明.en.txt`, `LICENSE`, `THIRD-PARTY-NOTICES.md`, `LICENSES/`, and the release notes.

## License and rights boundaries

- **Code and documentation**: licensed under the MIT License (see [LICENSE](LICENSE)).
- **Creative content such as story and CG**: story text, characters, scenes, worldbooks, schedules, and other setting data (including `data/world/` and the Release story export), as well as CG artwork, are original to or provided by the author unless otherwise noted; copyright remains with the author or the respective rights holder; they are **not relicensed under MIT**, and this does not grant an independent authorization to use the material. They are distributed with the project/Release for play, reading, and personal study; for other uses, contact the author for permission.
- **Third-party components**: Node.js, MongoDB Community Server, npm dependencies, the frontend library `pinyin-pro`, and other components are distributed under their respective licenses. For license texts and notices, see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and `LICENSES/`; MongoDB uses SSPL v1, and the project's own code does not thereby become SSPL.
- **Author positions**: “users choose their own AI service” and “data belongs to users” in the README are author positions, **not license terms and not additional conditions on MIT**; not following them does not affect the MIT grant.

## Release gate

Each public release is generated as a new clean snapshot from an allowlist only; before release, it undergoes secret scanning, content/copyright review, third-party license verification, independent review, lightweight-package smoke testing, and a rollback record.

This release (`v2026.12.26`, made public on 2026-12-28) is based on the 2026-12-26 code freeze; story data is not re-exported. It adds only the 2026-12-27 documentation / English translations / licensing / lightweight-packaging changes, the portable loopback-listening patch, and the lightweight-package gallery URL migration compatibility fix. It **does not include** the 2026-12-27 main-repository intelspread source-contamination relay fix. Open items such as `P0-Release` are still disclosed in the release notes; this version is not proof that “all public-release acceptance is complete”.

Future updates are reviewed in separate batches; player saves, real user configuration, and internal history do not enter this repository.
