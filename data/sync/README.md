# 跨电脑数据同步工作流

> **用途**: 多台电脑协作开发时，保证 MongoDB 数据一致
> **文档版本**: v1.4（DEBT-2026-0711-CROSS-PC-SYNC v1.0 创设 + DEBT-2026-0711-SYNC-SCRIPT 瘦身 + 会典 59 关联 + DS-2026-0723 双档闸门与模板降级）
> **核心工具**: [`detect-gameids.js`](../../backend/scripts/detect-gameids.js)
> **强制规则**: [`.trae/rules/06-数据同步与主力机对齐.md`](../../.trae/rules/06-数据同步与主力机对齐.md)
> **架构会典**: [59-跨电脑数据同步与主力机识别](../../docs/会典/59-跨电脑数据同步与主力机识别.md)

---

## ⚠️ 最重要的一条：主力机识别

**所有非主力机的 MongoDB 数据必须与主力机对齐。** 主力机由 [.project-identity.json](../../.project-identity.json) 的 `mainMachine.macs` 字段定义（当前主力机 MAC: `18:C0:4D:9C:AF:4A`）。

详见 [.trae/rules/06-数据同步与主力机对齐.md](../../.trae/rules/06-数据同步与主力机对齐.md)。

---

## 适用场景

- 两台电脑协作开发（本次 DEBT-2026-0711 的直接需求）
- 团队成员 git pull 后首次启动
- 跨环境数据一致性审计
- 改完 MongoDB 后基线确认
- **新电脑接入时**——先确认本机是主力机还是非主力机

---

## 核心原则

1. **`data/world/*.json` 是 git 共享的世界数据**（10 个集合：games/characters/scenes/worldbookentries/settings/calendarconfigs/characterschedules/gallery-v2/objects/worldlocationsnapshots）；定位为**初始种子 + 跨机搬运载体**，MongoDB 才是唯一 system of record（DS-2026-0723 定音）
2. **`import` 双档闸门不覆盖 DB 已有数据**——目标集合非空必须 `--force`；DB 已有字段一律不动（missing-only 写入），你独有的角色/场景/存档永远不会被覆盖删除
3. **改库后必须 export → commit → push**——三步缺一不可
4. **canonical gameId 必须是 `dahuang-jiuqiu-v3`**——出现其他值说明环境不干净
5. **本机"不动"是当前策略**——发现 demo_game_001 等历史残留不影响 export 流程（DEBT-2026-0711 用户决策）
6. **数据方向：main → others（单向流动）**——主力机是唯一数据源（DEBT-2026-0711-SYNC-SCRIPT v1.1）
7. **搬运纪律：搬运前必须先 export**——模板由 DB 导出而生，不允许手工编辑模板后直接搬运（除非同步修改 DB）（DS-2026-0723 定音）

---

## 完整工作流

### 主力机：改 MongoDB → detect → export → commit → push

```bash
# 1. 改 MongoDB 数据（直接操作或通过应用 API）

# 2. 扫描当前 gameId 分布
cd backend
node scripts/detect-gameids.js
# 期望看到：
#   Canonical gameId: dahuang-jiuqiu-v3
#   ✅ 世界数据全部使用 canonical gameId

# 3. 导出世界数据到 data/world/
node scripts/export-world-data.js
# 输出：data/world/ 下 9-10 个 JSON

# 4. 提交并推送
cd ..
git add data/world/ backend/scripts/export-world-data.js data/sync/
git commit -m "data(world): 更新世界定义 — <变更简述>"
git push origin 大荒九丘V3
```

### 电脑 B（接收方）：pull → import → detect → verify

```bash
# 1. 拉取最新代码与数据
git pull origin 大荒九丘V3

# 2. 导入世界数据到本地 MongoDB（双档闸门，DS-2026-0723 起）
cd backend
node scripts/import-world-data.js --dry-run   # 先审阅 diff 报告（不写库）
node scripts/import-world-data.js --force     # 例行同步：补缺写入，不覆盖 DB 已有字段
# 确认要接受模板权威（authority: template）字段更新时：
node scripts/import-world-data.js --force --force-template
# 可用 --collection <name>（可多次）只导入指定集合
# 加 --clean 标志可先清空目标集合（谨慎使用！）
# ★2026-09-29 起：`--clean` 的**实际删除**要过**两道独立的门**（缺一道都执行不下去）——
#   ① **受 registry 保护的 5 个集合**（characters/scenes/objects/games/worldbookentries）
#      对 --clean **默认拒绝**（响亮报 ERROR 并不删）⇒ 确需核平重建时须**逐集合点名**：
#        --force-clean=<集合名[,集合名]>（★点名即"只碰这一批集合"；**不点名 ⇒ 拒绝执行**）
#   ② ★★**双闸** `--apply --allow-db`（**对所有集合都要求**，含不在受保护名单里的）
#      —— 意图（我要写）+ 权限（我准你碰库）**分开**·★执行权只在主会话。
#      ★**未给双闸 ⇒ 整个命令在连库之前直接拒绝执行**（零 deleteMany）。
#      ★**点名 ≠ 确认**：`--force-clean` 只开①那道门，**不代替**②。
#   ⇒ 完整的清库重建形态（三件齐）：点名 + 双闸 +（必要时）--collection
#     node scripts/import-world-data.js --clean --apply --allow-db --force-clean=characters --collection characters
#   要点两个就都点名：`--force-clean=characters,scenes`
#   ★只想先看清"将删什么、不可恢复多少"：用 `--dry-run`（**干跑不删 ⇒ 不受②限制**）
#   ★`--force-clean` 是**显式逃生阀**（★2026-09-29 CLEANGUARD2 起**粒度=逐集合**），
#     对 calendarconfigs / settings **无效**（值面守卫：给不给点名、给不给双闸都拒）。

# 3. 验证 gameId 状态
node scripts/detect-gameids.js
# 把输出报告复制到 data/sync/，与电脑 A 的报告对比应一致

# 4. 启动后端
npm start
```

---

## 主力机自检（接入新电脑/AI 时必做）

```bash
# 查看本机是否在主力机列表
cat .project-identity.json | grep -A2 mainMachine

# 跨平台查本机 MAC
# Windows
powershell -Command "Get-NetAdapter | Where-Object Status -eq Up | Select-Object MacAddress"
# Linux/macOS
ifconfig | grep -E "ether|HWaddr"
```

**判断**：本机 MAC 出现在 `mainMachine.macs` 列表中 → 主力机。否则 → 非主力机。

---

## 一键同步

直接在主力机跑 `export` + `git push`，在非主力机跑 `git pull` + `import`，两步走完。

- ⚠️ **非主力机执行 `git push` 应先确认**：本机 MAC 不在 `.project-identity.json.mainMachine.macs` 中。
- ⚠️ **主力机执行 `git pull` 应先确认**：可能覆盖本地最新改动。

详见 [`.trae/rules/06-数据同步与主力机对齐.md`](../../.trae/rules/06-数据同步与主力机对齐.md)。

---

## 工具脚本

### `detect-gameids.js`

**功能**：扫描所有 21 个集合，统计 gameId 字段分布，输出：
- 终端 ASCII 表格（人类可读）
- `data/sync/gameid-audit-YYYYMMDD-HHmmss.json`（机器可读）

**支持环境变量**：`MONGODB_URI`（默认 `mongodb://localhost:27017/galgame`）

**报告结构**（跨电脑 diff 友好）：
```json
{
  "metadata": { "timestamp": "...", "canonicalGameId": "dahuang-jiuqiu-v3", ... },
  "collections": { "characters": { "total": 4, "gameIds": { "dahuang-jiuqiu-v3": 4 } }, ... },
  "summary": { "nonCanonicalGameIds": [], "nonCanonicalCount": 0 }
}
```

### `export-world-data.js`

**功能**：从 `galgame` 库导出 10 个世界集合到 `data/world/*.json`

**特性**：
- ✅ 进度日志（每个集合开始/结束都打 log）
- ✅ 单集合 try/catch（某集合失败不阻断整体）
- ✅ 清理 `__v` 字段、重置 `createdAt/updatedAt` 时间戳
- ✅ 数据质量检查（characters/scenes/characterschedules/gallery-v2 各自校验）

### `import-world-data.js`

**功能**：从 `data/world/*.json` 导入到 `galgame` 库（DS-2026-0723 重写为双档闸门）

**特性**：
- ✅ 目标集合非空必须 `--force`，否则拒绝执行
- ✅ DB 缺失的文档/字段才写入（missing-only，不覆盖 DB 已有值）
- ✅ `runtime` authority 字段冲突永远跳过；`template` authority 字段冲突默认跳过并在 diff 报告逐字段列出，仅 `--force-template` 时写入
- ✅ `--dry-run` 只打印 diff 摘要不写库；`--collection <name>`（可多次）只导入指定集合
- ✅ `--clean` 标志先清空（显式 opt-in）；★2026-09-29 起判定分**三层**（**值面** · **档面** · **确认门**）：受 registry 保护的 5 个集合（characters/scenes/objects/games/worldbookentries）**默认拒绝**，须显式给出 `--force-clean=<集合名[,集合名]>`（★**逐集合点名**的逃生阀：**点哪个才清哪个**，不点名 ⇒ 拒绝执行；**对 calendarconfigs / settings 无效** = 值面无条件拒）；★**且所有集合（含未在册者）的实际删除另需双闸 `--apply --allow-db`**（★**未给 ⇒ 在连库之前拒绝执行**·零 `deleteMany`；**点名 ≠ 确认**）；其余集合语义不变（★但同样要双闸才真删）
- ✅ 无 registry 的 5 个集合（settings/calendarconfigs/characterschedules/gallery-v2/worldlocationsnapshots）维持全量 upsert，报告中标注「无 authority 保护」
  - ★2026-09-29 就地更正：原文写「**7 个**」并含 `games`/`worldbookentries` —— 当日 GAMES-P2 把 `games: 'game'`、WBENTRY-P2 把 `worldbookentries` 纳入 `COLLECTION_TO_ENTITY`（⇒ 已在 registry 在册）⇒ 7 → **5**；且 `worldlocationsnapshots` 已由 TD-018 移出共享模板（见 `data/world/README.md:27`），不在 `WORLD_COLLECTIONS`（9 个）内
- ✅ `String(_id)` 强制转换（兼容 ObjectId/字符串混用）

---

## 互不影响保障

| 保障点 | 实现方式 | 验证 |
|---|---|---|
| 默认不覆盖 DB 已有数据 | import 双档闸门 + missing-only 写入（DB 缺失才写） | [import-world-data.js](../../backend/scripts/import-world-data.js) `--dry-run` diff 报告 |
| 集合非空必须显式放行 | `--force` 标志；template 权威字段另需 `--force-template` | [import-world-data.js](../../backend/scripts/import-world-data.js) |
| 显式清空必须 opt-in | `--clean` 标志；★受 registry 保护的 5 个集合（characters/scenes/objects/games/worldbookentries）另需 `--force-clean=<集合名[,集合名]>`（★**逐集合点名**：点哪个才清哪个，不点名 ⇒ 拒绝执行·**对 `calendarconfigs`/`settings` 无效**）；★★**且任何集合的实际删除另需双闸 `--apply --allow-db`**（未给 ⇒ **连库之前拒绝执行**·零 `deleteMany`·**点名 ≠ 确认**） | [import-world-data.js](../../backend/scripts/import-world-data.js) |
| 单集合失败不阻断 | export try/catch | [export-world-data.js:74-79](../../backend/scripts/export-world-data.js#L74-L79) |
| 同步前可查基线 | detect 报告 | `data/sync/gameid-audit-*.json` |
| 失败可回滚 | git 历史 + 备份版本文件 | `git revert <commit>`；`node backend/scripts/restore-version.js <collection> <timestamp>` |
| 错误连接不破坏本地 | import 失败中断 | mongoose 连接断开前不写 |

**核心保证（★2026-09-29 就地改写·见下方"原文留痕"）**：
- **默认档位**（不带 `--clean`）下，`import-world-data.js` **不删除任何数据**，也**不覆盖** DB 已有字段（missing-only 写入；template 权威字段冲突另需 `--force-template` 才写）；`export-world-data.js` **不写入** MongoDB。
- ★**但"只做加法"不成立于 `--clean`**：`--clean` 走 `cleanCollection()` 的**唯一 `deleteMany` 出口**，会**清空目标集合**再按模板重建 ⇒ 模板里没有的档**不可恢复**（受 registry 保护面同理）。
- ★**放行面共五道，缺一道都执行不下去**：`--force`（集合非空）· `--force-template`（template 权威字段覆写）· `--clean`（清空）· `--force-clean=<集合名[,集合名]>`（清空**受 registry 保护的那 5 个集合**时另需的显式逃生阀）。★**2026-09-29 CLEANGUARD2（就地下方改写的第二处）：该阀的粒度 = 逐集合点名** —— **点哪个才清哪个**（点名的集合自己就是目标集合），**不能一把作用于 5 个**；**不给名单 ⇒ 整个命令在连库之前拒绝执行**（零 `deleteMany`）。**对 `calendarconfigs` / `settings` 无效**（值面守卫，给不给点名都拒）。
- ★★**第五道 = 双闸 `--apply` ∧ `--allow-db`（2026-09-29 CLEANLOCK · 生产事故后的修复批）**：`--clean` 的**实际删除**（**对所有集合**，含上面 5 个之外的未在册集合）还须这两件**同时**给出 —— ★**意图与权限分开**，注释逐字「**执行权只在主会话**」（`INV-20260929-DGWRITE §三` 五部件①的"双闸家族"范式）。★**未给 ⇒ 在连库之前 `exit 1`**（零 `deleteMany`、零计数）并**报出"将删什么"**；★**点名 ≠ 确认**（`--force-clean` 只管第④道）；★**干跑不是弱化**（`--dry-run` 本来就不删 ⇒ 不受本道限制）。
  ★**事故档**（本道的来路）：`TD-20260929-CLEANLOCK_P2施工回执_小地道.md` §事故复现 —— 事故形态 = `--clean --force-clean=characters --collection characters`（**报了名字、没有双闸**）⇒ 静默真删生产库 `characters` 5 档。

> **原文留痕三（2026-09-29 · CLEANLOCK · 同上就地改写）**
> 改写前（CLEANGUARD2 当日落盘的文字）：「`--clean` 标志先清空（显式 opt-in）；★2026-09-29 起分两层：受 registry 保护的 5 个集合……**默认拒绝**，须显式给出 `--force-clean=<集合名[,集合名]>`……其余集合语义不变」/「**放行面共四道**……」
> 改写理由：CLEANLOCK 批把 `--clean` 的**实际删除**又加了一道**确认门**（双闸）⇒ ①「**四道**」这个计数**已不成立**（→ **五道**）；②"逐集合点名"**只是粒度，不是确认** —— 照旧文字做的人会**报个名字就真删**（★**那正是 2026-09-29 生产事故的形态**）⇒ 判例 **③-7（措辞与实现必改其一）**。**修订人：小地道（P2 施工）· 日期：2026-09-29。**

> **原文留痕二（2026-09-29 · CLEANGUARD2 甲案 · 同上就地改写）**
> 改写前（CLEANGUARD 当日 P4 落盘的文字）：「`--force-clean`（清空**受 registry 保护的那 5 个集合**时另需的显式逃生阀 —— **免确认、可与 `--collection` 无关地一次作用于 5 个集合**；**对 `calendarconfigs` / `settings` 无效**）」
> 改写理由：`--force-clean` 的语义**当天又被收窄了一层**（P3 §二.③ 登记、负责人 2026-09-29 批"逐集合点名 或 汇总确认" ⇒ 择**甲案**）⇒ 上面那句「**免确认、一次作用于 5 个集合**」**已不成立**，照它做的人会**照写旧命令而被拒** ⇒ 判例 **③-7（措辞与实现必改其一）** ⇒ 就地改写。**修订人：小地道（P2 施工）· 日期：2026-09-29。**

> **原文留痕（2026-09-29 · 就地改写的理由）**
> 原文：「**核心保证**：`import-world-data.js` 不会删除任何数据，也不会在默认档位覆盖 DB 已有字段；`export-world-data.js` 不会写入 MongoDB。两边都是"只做加法"。」
> 改写理由：这句是**活的操作文档**里的**安全承诺**，而它**自 2026-07-23 起就与实现不符**（`--clean` 本来就是删除出口；2026-09-29 CLEANGUARD 又给它加了一层门）⇒ 照这句话做的人**不会预期"清库"存在**，更不会预期"还要 `--force-clean`" ⇒ 属判例 **③-7（声明不得超发：措辞与实现必改其一）** ⇒ 按 `build-with-docs §②`「已失效的结论要就地改写，不要只追加」处理，**原句逐字留在本 blockquote**（判例 ④-22 的证据留痕）。
> 修订人：离昭（P4 文档同步）· 日期：2026-09-29。

---

## 故障排查

### "数据不同步"

1. 检查是否漏跑 `export-world-data.js`（git 提交只改了 .js 没改 data/world/）
2. 检查是否漏跑 `import-world-data.js`（pull 完没重启后端就以为同步了）
3. 跑 `detect-gameids.js` 对比两边报告

### "gameId 不一致"

1. 跑 `detect-gameids.js` 看两边分布
2. 如果发现 `mem_xxx_xxx` 或 `dhjq1` 等历史值：
   - 在本机跑 `node scripts/migrate-gameid-canonical.js`（参考 [DEBT-2026-0707-GAMEID-CONFLICT.md](../../docs/运志/DEBT-2026-0707-GAMEID-CONFLICT.md)）
3. 如果发现 `demo_game_001` 等历史 demo 数据：
   - **本机不动决策**（DEBT-2026-0711）：可以接受带着走，不影响功能
   - 如要清理：手动 `db.gallery-v2.deleteMany({ gameId: 'demo_game_001' })`

### "import 后找不到"

1. 检查 `import-world-data.js` 的 `validGameIds` 列表（[import-world-data.js:75-85](../../backend/scripts/import-world-data.js#L75-L85)）
2. 检查 collection 名拼写（注意 `gallery-v2` 带连字符）
3. 检查后端是否重启（Node.js 进程内模型有缓存）

### "export 失败"

1. 看 `[WorldExport] ✗ <collection> FAILED` 错误信息
2. 检查 MongoDB 是否运行（`mongosh galgame` 测试连接）
3. 检查 JWT_SECRET 是否设置（`backend/.env`）
4. 失败集合会被记录，**其他集合继续导出**

---

## audit 报告管理

`detect-gameids.js` 每次运行生成新文件到 `data/sync/`：

- ✅ **进 git 跟踪**：作为工程状态记录，便于跨电脑对比
- ⚠️ **避免无脑全 commit**：建议每次 PR 仅选择"代表当前状态的最新一份"
- 🗑️ **定期清理**：超过 30 天的历史报告可手动删除

**当前状态**：`data/sync/` 下的 `gameid-audit-*.json` 是 2026-07-11 detect 工具首次运行的基线。

---

## 关联文档

- [data/world/README.md](../../data/world/README.md) — 世界数据共享规范
- [DEBT-2026-0711-CROSS-PC-SYNC](../../docs/运志/DEBT-2026-0711-CROSS-PC-SYNC_两台电脑数据同步施工令_v1.0.md) — 本工作流的施工令
- [DEBT-2026-0707-GAMEID-CONFLICT.md](../../docs/运志/DEBT-2026-0707-GAMEID-CONFLICT.md) — 同类问题历史修复

---

## 文档版本

- v1.0 — 初版（DEBT-2026-0711-CROSS-PC-SYNC 创设）
- v1.1 — 加入主力机识别（DEBT-2026-0711-SYNC-SCRIPT v1.1）
- v1.2 — 瘦身规范层（删除一键同步脚本方案 + skill，工作流回归最小集）
- v1.3 — 关联会典 59（跨电脑数据同步与主力机识别）
- v1.4 — DS-2026-0723-DATA-POLLUTION 定音：MongoDB 为唯一 system of record，模板降级为「初始种子 + 跨机搬运载体」；import 工作流改为 `--dry-run` → `--force` / `--force --force-template` 双档闸门；补搬运纪律「搬运前必须先 export」
*创建时间: 2026-07-11*
*维护者: 小地道（小地理·施工）*