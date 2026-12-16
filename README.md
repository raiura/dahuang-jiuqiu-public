# 大荒九丘 · 公开工程

这里只放可以公开的代码与大荒九丘本体，供用户拉取、阅读、运行与改造。

长期维护、私人文档、生产存档、真实用户数据与密钥都在 `DHJQBase`，不会进入本仓。

## 当前状态

- 当前为**私有验收候选**，尚未正式公开。
- 便携 ZIP、故事包导入升级与第二环境验证已有工程基础。
- 许可证尚未定音；正式公开前补齐，不以本文件替代许可证。

## 普通用户

正式发布后，下载对应 Release 的 Windows 便携 ZIP，解压并运行 `start-dahuang.cmd`。
不要在源码目录放入自己的真实密钥、生产数据库或私人存档。

## 开发者

需要 Node.js 与 MongoDB。源码后端位于 `backend/`：

```powershell
cd backend
npm ci
Copy-Item .env.example .env
npm start
```

请只在隔离测试库中测试；不要连接或修改作者生产库。便携打包逻辑见 `packaging/`。

提交前运行 `node packaging/check-public-requires.js`，确认所有相对 require/import 都有随仓目标。

## 大荒九丘本体

`data/world/` 只保留当前正式模板正本；历史备份、玩家存档、真实用户配置与清理档案不随仓分发。

## 公开边界与更新

本仓不是 DHJQBase 的历史镜像，而是阶段性公开版本。公开范围与发布规则见 `PUBLIC-CONTENT.md`。
