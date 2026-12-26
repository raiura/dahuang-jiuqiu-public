# 大荒九丘本体数据

这里存放可公开的 2026-12-26 世界模板快照，供阅读、运行与改造参考。运行时数据权威仍是用户本机 MongoDB；这里的 JSON 是模板/种子，不是玩家存档。

## 正式文件

- `games.json`：游戏定义。
- `characters.json`：角色定义。
- `scenes.json`：场景与拓扑。
- `worldbookentries.json`：世界书。
- `characterschedules.json`：角色日程。
- `calendarconfigs.json`：历法配置。
- `gallery-v2.json`：CG 元数据。
- `objects.json`：应物定义。
- `settings.json`：脱敏后的基础配置，密钥字段必须为空。

## 不得进入

- 用户账号、存档、对话历史、真实用户 AI 配置与生产数据库导出。
- `.bak`、历史清理、考古与临时迁移文件。
- 私人文档、绝对本机路径与私有仓链接。

## 更新

长期维护在 DHJQBase；本仓按阶段性公开发布接收已批准正本。当前公开分支为 `master`，不要在本仓提交私人数据或未审备份。本快照是 2026-12-26 冻结模板；与完整运行库相比可能不含测试专用场景或临时配置，实际以本机运行库为准。
