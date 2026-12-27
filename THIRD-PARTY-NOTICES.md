# Third-Party Notices / 第三方许可与声明

This file summarizes third-party components distributed with the Windows portable package (and, where noted, present in the public repository). Full license texts prevail over this summary. English is used for license references; a Chinese scope note is included below.

## 1. Project license and scope

- **Software code and documentation** in this repository are licensed under the MIT License; see [`LICENSE`](LICENSE).
- **Creative content** — story text, characters, scenes, worldbooks, schedules, other setting data (including `data/world/` and the story export in the Release package), and CG artwork — is original to or provided by the author unless otherwise noted. It is **not** relicensed under MIT; copyright remains with the author or the respective rights holder. It is distributed with the project/Release for play, reading, and personal study. See the project README (“许可证与作者立场” / “License and author positions”).
- **Community positions** ("users choose their AI provider" and "data belongs to users") are author positions, not license terms and not additional conditions on the MIT license.

本文件汇总随 Windows 便携包分发的第三方组件及主要许可信息。项目**代码与文档**按 MIT 许可；**故事、设定数据与 CG 等创作内容不按 MIT 再许可**；作者立场不构成许可条款。完整许可文本以 `LICENSES/` 及 `backend/node_modules/*` 内随包文件为准。

## 2. Bundled runtime

| Component | Version | License | Included files |
|:--|:--|:--|:--|
| Node.js (Windows x64) | 25.2.1 | MIT (Node.js and bundled components; full text includes third-party notices) | `runtime/node.exe`; `LICENSES/Node-LICENSE.txt` |
| MongoDB Community Server | 8.2.7 | Server Side Public License (SSPL) v1; MPL 2.0 and third-party notices for applicable components | `runtime/mongodb/bin/mongod.exe`; `LICENSES/MongoDB-LICENSE-Community.txt`, `LICENSES/MongoDB-MPL-2.txt`, `LICENSES/MongoDB-THIRD-PARTY-NOTICES.txt`, `LICENSES/MongoDB-README.txt` |

Notes:

- `LICENSES/Node-LICENSE.txt` is copied verbatim from the official `node-v25.2.1-win-x64.zip` distribution (145,976 bytes). It contains the Node.js MIT license and licenses/notices for components bundled in Node.js.
- MongoDB is distributed unmodified as a separate executable. Its use and redistribution are governed by its own licenses (SSPL v1 for the Community Server, plus applicable component licenses). Bundling MongoDB does not change the license of this project's code or documentation.
- The portable launcher runs `mongod.exe` only inside the extracted package directory and binds it to `127.0.0.1` by default.

## 3. npm dependencies (backend)

The portable package includes the production npm dependency tree in `backend/node_modules/`. Each package retains its own license material there (a `LICENSE`/`NOTICE` file, or license text inside its `README`); for example, `cookie-signature@1.0.7` carries its MIT text in `Readme.md`, and `sift@17.1.3` ships `MIT-LICENSE.txt`. The tree was installed with `npm ci --omit=dev`.

Direct production dependencies declared in `backend/package.json`:

| Package | Version | License |
|:--|:--|:--|
| axios | 1.13.4 | MIT |
| bcryptjs | 2.4.3 | MIT |
| cors | 2.8.6 | MIT |
| dotenv | 16.6.1 | BSD-2-Clause |
| express | 4.22.1 | MIT |
| gpt-tokenizer | 3.4.0 | MIT |
| joi | 18.0.2 | BSD-3-Clause |
| jsonwebtoken | 9.0.3 | MIT |
| lru-cache | 11.5.1 | BlueOak-1.0.0 |
| mongoose | 8.22.1 | MIT |
| pixelmatch | 7.2.0 | ISC |
| pngjs | 7.0.0 | MIT |

Installed-tree summary (122 unique package names across 127 package directories, including nested copies; declared licenses): **MIT 101, BSD-3-Clause 9, Apache-2.0 5, ISC 4, BSD-2-Clause 2, BlueOak-1.0.0 1**. No GPL, AGPL, or SSPL license was declared by an npm dependency in this tree. Non-MIT packages include `mongodb` / `bson` / related packages (Apache-2.0), `@hapi/*` and `joi` (BSD-3-Clause), `dotenv` (BSD-2-Clause), `lru-cache` (BlueOak-1.0.0), and `pixelmatch` / `semver` / `inherits` / `setprototypeof` (ISC).

To keep the lightweight package under the hosting size limit, `*.map` source map files under `backend/node_modules/` were removed. License files were not removed; runtime code was not modified.

## 4. Frontend JavaScript library

The public repository and the portable package also include one bundled frontend third-party library outside `backend/node_modules/`:

| Component | Version | License | Location | License text |
|:--|:--|:--|:--|:--|
| pinyin-pro | 3.29.2 | MIT (Copyright (c) 2022-present zh-lx) | `public/js/lib/pinyin-pro.js` (browser wrapper around the pinyin-pro CJS bundle; used by `scene-editor.html`) | `LICENSES/PinyinPro-LICENSE.txt` |

The pinyin-pro MIT license text was obtained from the published package: `https://unpkg.com/pinyin-pro@3.29.2/LICENSE`. The bundled file's SHA-256 is `BCAE37D8052DBAD8E1CF1AB08D4C18E3AEF9278633AC942DF75617F05FB32E9E`.

## 5. Creative content, images, and website assets

- Story text, characters, scenes, settings, and CG artwork are provided by the project author unless otherwise noted; they are not third-party runtime libraries and are not MIT-licensed. See section 1 and the project README.
- The lightweight Release package does **not** contain local CG image files. Its story data references remote PicGo URLs, which remain subject to the availability and terms of the image host.
- The full offline portable package (which bundles local CG files) is not attached to the public Release; contact the author or join QQ group **132826396** to request it.
- No separate third-party fonts or icon libraries are intentionally bundled outside the npm dependency tree, the Node.js distribution, and the pinyin-pro library above. If you believe a notice is missing, please contact the author via the repository Issues or QQ group so it can be corrected.

## 6. Source and verification

- Node.js license source: official `node-v25.2.1-win-x64.zip` from `https://nodejs.org/dist/v25.2.1/`.
- MongoDB license files source: local MongoDB Community Server 8.2.7 installation (`LICENSE-Community.txt`, `THIRD-PARTY-NOTICES`, `MPL-2`, `README`).
- Dependency inventory: `backend/package.json`, `backend/package-lock.json`, and the installed `backend/node_modules/*/package.json` in the portable package.
- Frontend library source: `pinyin-pro@3.29.2` published package license (`https://unpkg.com/pinyin-pro@3.29.2/LICENSE`); bundled file `public/js/lib/pinyin-pro.js` (324,357 bytes).
- These notices are provided for transparency and do not constitute legal advice. If you redistribute this project or the portable package, review the applicable third-party licenses yourself.
