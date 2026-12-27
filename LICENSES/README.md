# LICENSES 目录

本目录保存随 Windows 便携包分发的第三方运行时许可文本；项目自身的 MIT 许可证在根目录 [`LICENSE`](../LICENSE)。第三方组件范围与说明见 [`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md)。

| 文件 | 内容 | 来源 |
|:--|:--|:--|
| `Node-LICENSE.txt` | Node.js 25.2.1 及其随附组件的 MIT 与第三方许可/声明（145,976 B） | 官方 `node-v25.2.1-win-x64.zip` 内 `LICENSE` |
| `MongoDB-LICENSE-Community.txt` | MongoDB Community Server 8.2.7 的 Server Side Public License (SSPL) v1（30,608 B） | MongoDB 8.2 安装目录 `LICENSE-Community.txt` |
| `MongoDB-MPL-2.txt` | Mozilla Public License 2.0（16,726 B） | MongoDB 8.2 安装目录 `MPL-2` |
| `MongoDB-THIRD-PARTY-NOTICES.txt` | MongoDB 第三方组件声明（145,335 B） | MongoDB 8.2 安装目录 `THIRD-PARTY-NOTICES` |
| `MongoDB-README.txt` | MongoDB README（含许可说明，2,094 B） | MongoDB 8.2 安装目录 `README` |
| `PinyinPro-LICENSE.txt` | pinyin-pro 3.29.2 的 MIT 许可（Copyright (c) 2022-present zh-lx） | npm 发布包 `https://unpkg.com/pinyin-pro@3.29.2/LICENSE`；对应 `public/js/lib/pinyin-pro.js` |

pinyin-pro 随公开源码仓与便携包分发；`public/js/lib/pinyin-pro.js` 是 pinyin-pro 3.29.2 浏览器包装，正文为压缩产物，故其 MIT 许可全文单列于本目录。npm 依赖的许可文件保留在便携包的 `backend/node_modules/<package>/` 内；公开源码仓不随仓分发 `node_modules`，如需查看请以 Release 便携包或自行 `npm ci --omit=dev` 后的安装树为准。轻量便携包删除了依赖包中的 `*.map` 文件，但未删除许可文件，也未修改运行时代码。
