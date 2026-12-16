# 世界定义数据共享

> **用途**: 共享开发世界数据（角色、场景、世界书、CG 库等）  
> **定位**: 初始种子 + 跨机搬运载体，**非运行时权威**——MongoDB 是唯一 system of record（2026-07-23，DS-2026-0723-DATA-POLLUTION 定音）
> **搬运纪律**: 搬运前必须先从源机 DB 执行 `export-world-data.js`；模板由 DB 导出而生，不允许手工编辑模板后直接搬运（除非同步修改 DB）
> **与 fixtures 的区别**: fixtures 是精简的测试数据，world 是完整的开发世界定义
> **文档版本**: v1.3（TD-018 脏数据清理：移除 worldlocationsnapshots 共享模板 + DS-2026-0723 双档闸门）

---

## 数据分类

### 世界定义数据（✅ 共享，放 `data/world/`）

| 集合 | 说明 | 大小 |
|------|------|:----:|
| `games.json` | 游戏定义 | 2.4 KB |
| `characters.json` | 角色定义（含 CG、命盘、观测协议） | 63.9 KB |
| `scenes.json` | 场景定义（含地图拓扑） | 290.3 KB |
| `worldbookentries.json` | 世界书条目 | 5.1 KB |
| `settings.json` | 基础设置 | 0.3 KB |
| `calendarconfigs.json` | 日历配置 | 12.7 KB |
| `characterschedules.json` | 角色日程 | 18.9 KB |
| `gallery-v2.json` ✨ | **角色 CG 库（拓展 CG 自由上传系统）** | 17.4 KB |
| `objects.json` ✨ | **应物定义** | 空（暂无数据） |

✨ = DEBT-2026-0711 新增（修复 export-world-data.js 漏导问题），但 `worldlocationsnapshots` 于 TD-018 移出共享清单

### 用户数据（❌ 不共享，各电脑私有）

- `users.json` — 用户账号
- `usersaves.json` — 存档
- `dialogues.json` — 对话历史
- `chronicle-v2.json` — 编年史
- `usercharacters.json` — 用户的角色实例
- `useraiconfigs.json` — 用户的 AI 配置
- `userSettings.json` — 用户设置
- `memories.json` — 角色记忆
- `experiences.json` — 经验值
- `galleries.json` — 旧版 CG 库

---

## 使用方法

### 电脑 A（数据源）：改完 MongoDB 后 → 导出 → 提交 → 推送

```bash
# 1. 扫描当前 gameId 分布（确认数据健康）
cd backend
node scripts/detect-gameids.js
# 期望输出：Canonical gameId: dahuang-jiuqiu-v3
#          ✅ 世界数据全部使用 canonical gameId

# 2. 导出世界数据到 data/world/
node scripts/export-world-data.js
# 输出：data/world/ 下 8-9 个 JSON（含 gallery-v2/objects，不含 worldlocationsnapshots）

# 3. 提交并推送
cd ..
git add data/world/
git commit -m "data(world): 更新世界定义数据 — 新增 XXX"
git push origin 大荒九丘V3
```

### 电脑 B（接收方）：拉取 → 导入 → 验证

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

# 3. 验证 gameId 状态
node scripts/detect-gameids.js
# 把输出报告复制一份到 data/sync/，与电脑 A 的报告对比应一致
```

**效果**: 电脑 B 的 `galgame` 数据库中，角色/场景/世界书/CG 库等定义与电脑 A 一致。但**存档、对话历史等用户数据不受影响**。

---

## 互不影响保障

| 行为 | 实现方式 |
|---|---|
| 默认不覆盖 DB 已有数据 | `import-world-data.js` 双档闸门 + missing-only 写入（DB 缺失才写）；`--dry-run` 可先审阅 diff 报告 |
| 集合非空必须显式放行 | `--force` 标志；template 权威字段更新另需 `--force-template` |
| 显式清空必须 opt-in | `--clean` 标志；★2026-09-29 起受 registry 保护的 5 个集合（characters/scenes/objects/games/worldbookentries）**默认拒绝**，须再加 `--force-clean=<集合名[,集合名]>`（★**逐集合点名**的逃生阀：**点哪个才清哪个**，不点名 ⇒ 拒绝执行·**对 `calendarconfigs`/`settings` 无效**）；★★**且任何集合的实际删除另需双闸 `--apply --allow-db`**（未给 ⇒ **连库之前拒绝执行**·零删·**点名 ≠ 确认**） |
| 单集合导出失败不阻断 | `export-world-data.js` try/catch 容错（DEBT-2026-0711） |
| 同步前可查基线 | `detect-gameids.js` 生成 JSON 报告到 `data/sync/` |
| 失败可回滚 | git 历史天然回滚 + `node backend/scripts/restore-version.js <collection> <timestamp>` 时间点回滚 |

**不会删除**你在本地创建的其他角色或场景。

> ★2026-09-29 附注：上面这句只在**不带 `--clean`** 的默认档位下成立。加了 `--clean`（受 registry 保护的 5 个集合还须 **逐集合点名** `--force-clean=<集合名>`，★不点名则整个命令拒绝执行；★★**且实际删除另需双闸 `--apply --allow-db`** —— **未给双闸同样在连库之前拒绝执行**，★**点名只是粒度、不是确认**）就是**清空目标集合再按模板重建** ⇒ 模板里没有的档（例如本地新建的角色/场景）**会一并消失且不可恢复**。详见 [`data/sync/README.md`](../sync/README.md) 的「核心保证」节。

---

## 工具脚本索引

| 脚本 | 用途 | 路径 |
|---|---|---|
| `export-world-data.js` | MongoDB → `data/world/*.json` | [backend/scripts/export-world-data.js](file:///f:/360MoveData/Users/Administrator/Desktop/FengYue/dhjqbase/backend/scripts/export-world-data.js) |
| `import-world-data.js` | `data/world/*.json` → MongoDB | [backend/scripts/import-world-data.js](file:///f:/360MoveData/Users/Administrator/Desktop/FengYue/dhjqbase/backend/scripts/import-world-data.js) |
| `detect-gameids.js` | 扫描所有集合 gameId 分布 | [backend/scripts/detect-gameids.js](file:///f:/360MoveData/Users/Administrator/Desktop/FengYue/dhjqbase/backend/scripts/detect-gameids.js) |
| `verify-data-integrity.js` | 数据一致性全面验证 | [backend/scripts/verify-data-integrity.js](file:///f:/360MoveData/Users/Administrator/Desktop/FengYue/dhjqbase/backend/scripts/verify-data-integrity.js) |

`data/sync/` 目录用于存放 detect-gameids 报告、跨电脑对比基线。详见 [data/sync/README.md](file:///f:/360MoveData/Users/Administrator/Desktop/FengYue/dhjqbase/data/sync/README.md)。

---

## 注意事项

1. **不要共享用户数据** — 每个人的游戏进度、对话历史是私有的
2. **角色 CG 使用 Picgo 直链** — 确保所有电脑网络可达
3. **定期同步** — 世界设定变更后及时 `git push`，团队成员及时 `git pull + import`
4. **canonical gameId** — 必须是 `dahuang-jiuqiu-v3`；如发现其他值，先跑 `migrate-gameid-canonical.js`（参考 [DEBT-2026-0707-GAMEID-CONFLICT.md](file:///f:/360MoveData/Users/Administrator/Desktop/FengYue/dhjqbase/docs/运志/DEBT-2026-0707-GAMEID-CONFLICT.md)）
5. **collection 名注意** — `gallery-v2` 带连字符（不是 `galleryv2`），`worldLocationSnapshot` → `worldlocationsnapshots`（mongoose 自动 camelCase → 小写）

---

## 历史演进

- **v1.0** — 初版，仅列 7 个世界数据集合；`gallery-v2/objects/worldlocationsnapshots` 漏导
- **v1.1** — DEBT-2026-0711 修订：
  - 补齐 3 个世界数据集合（`gallery-v2/objects/worldlocationsnapshots`）
  - 增加 detect-gameids 工具与工作流说明
  - 增加互不影响保障章节
  - 增加工具脚本索引
- **v1.2** — DS-2026-0723-DATA-POLLUTION 定音修订：
  - 明确模板新定位「初始种子 + 跨机搬运载体，非运行时权威」，MongoDB 为唯一 system of record
  - 导入工作流改为 `--dry-run` → `--force` / `--force --force-template` 双档闸门
  - 补搬运纪律「搬运前必须先 export」
- **v1.3** — TD-018 脏数据清理：
  - 将 `worldlocationsnapshots` 从共享世界定义集合移除（本质是带 `saveId` 的运行时快照，非世界定义）
  - 同步更新 `export-world-data.js` / `import-world-data.js` 的 `WORLD_COLLECTIONS`

---

*文档版本: v1.3*
*最后更新: 2026-07-24*
