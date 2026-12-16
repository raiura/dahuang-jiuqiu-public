const express = require('express');
const router = express.Router();
const { UserAIConfig } = require('../models');
const Logger = require('../utils/logger');
const { encryptApiKeysDeep, decryptApiKeysDeep, maskApiKeysDeep } = require('../utils/encryption');

// 获取当前用户的AI配置（完整文档）
// 返回时所有 apiKey 字段脱敏，前端不接收真实密钥。
router.get('/', async (req, res) => {
    try {
        const userId = req.userId || req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, error: '未登录' });
        }

        let config = await UserAIConfig.findOne({ userId });

        // 如果不存在，创建默认配置
        if (!config) {
            config = await UserAIConfig.create({ userId });
            Logger.info(`[UserAIConfig] 为用户 ${userId} 创建默认配置`);
        }

        // FIX: 用户请求自己的配置，不应脱敏 API Key（否则前端保存时会用 '***' 覆盖真实密钥）
        // 安全策略：前端输入框 type=password 天然遮蔽，无需后端脱敏
        const decrypted = decryptApiKeysDeep(config.toObject ? config.toObject() : config);
        res.json({ success: true, data: decrypted });
    } catch (error) {
        Logger.error('[UserAIConfig] 获取配置失败:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// 保存AI配置（字段级部分更新）
// 只更新请求体中显式提供的字段，避免覆盖 presets / embeddingConfig / modules 等未传入数据。
// 对请求体中的 apiKey 字段递归加密后存储；返回时脱敏。
router.post('/', async (req, res) => {
    try {
        const userId = req.userId || req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, error: '未登录' });
        }

        const existingConfig = await UserAIConfig.findOne({ userId });
        const existingDecrypted = existingConfig
            ? decryptApiKeysDeep(existingConfig.toObject ? existingConfig.toObject() : existingConfig)
            : null;

        // 仅提取允许更新的字段，避免整体覆盖
        const allowedFields = [
            'apiKey', 'apiUrl', 'model', 'customModel', 'parameters',
            'memory', 'context', 'retry', 'modules'
        ];
        const updateData = { userId, updatedAt: new Date() };
        allowedFields.forEach(field => {
            if (req.body[field] !== undefined) {
                updateData[field] = req.body[field];
            }
        });

        // FIX: 若请求体中的 apiKey 为脱敏占位符（如 '***'），保留数据库中的真实密钥，防止误覆盖
        function preserveMaskedKeys(obj, existing) {
            if (!obj || !existing) return obj;
            if (typeof obj !== 'object') return obj;
            const result = { ...obj };
            for (const [key, val] of Object.entries(result)) {
                if (key === 'apiKey' && (val === '***' || val === '' || val === null || val === undefined)) {
                    result[key] = existing[key] || val;
                } else if (typeof val === 'object' && !Array.isArray(val)) {
                    result[key] = preserveMaskedKeys(val, existing[key] || {});
                }
            }
            return result;
        }
        const safeUpdateData = preserveMaskedKeys(updateData, existingDecrypted);

        // 递归加密所有 apiKey 字段
        const encryptedData = encryptApiKeysDeep(safeUpdateData);

        const config = await UserAIConfig.findOneAndUpdate(
            { userId },
            encryptedData,
            { upsert: true, new: true }
        );

        Logger.info(`[UserAIConfig] 用户 ${userId} 更新配置`);

        // FIX: 保存后返回解密的真实数据（拥有者有权查看自己的密钥）
        const decrypted = decryptApiKeysDeep(config.toObject ? config.toObject() : config);
        res.json({ success: true, data: decrypted });
    } catch (error) {
        Logger.error('[UserAIConfig] 保存配置失败:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// 获取AI预设列表
// 返回时对所有 apiKey 字段脱敏。
router.get('/presets', async (req, res) => {
    try {
        const userId = req.userId || req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, error: '未登录' });
        }

        const config = await UserAIConfig.findOne({ userId });
        // Mongoose 子文档数组直接递归遍历会因内部循环引用导致栈溢出，先 toObject
        const presets = (config?.toObject ? config.toObject() : config)?.presets || [];

        // FIX: 用户请求自己的预设，不应脱敏 API Key（否则应用预设时拿到 '***' 无法调用）
        // 安全策略：前端负责展示层脱敏，数据层保持真实密钥
        res.json({
            success: true,
            data: decryptApiKeysDeep(presets)
        });
    } catch (error) {
        Logger.error('[UserAIConfig] 获取预设失败:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// 保存单个预设
// 对 preset 中的所有 apiKey 字段递归加密后存储；返回时脱敏。
// ★G3（TD-20261025-AICFG-G3 · D6）：body 新增**可选**字段 setDefault。
//   传 setDefault === true ⇒ 该预设成为「用户选中的当前预设」：先按 id 做**唯一性**重算
//   （目标 true、其余预设全部 false），再 upsert ⇒ **isDefault 的唯一写口在服务端**，
//   前端不得自写 isDefault（避免多写口漂移；resolver 新序 ②a 只认 isDefault+有 key）。
//   不传 / 传其它值 ⇒ **旧行为逐字保留**（只 upsert 该条，其它预设的 isDefault 一字不动）。
router.post('/presets', async (req, res) => {
    try {
        const userId = req.userId || req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, error: '未登录' });
        }

        let { preset, setDefault } = req.body;
        if (!preset || !preset.name) {
            return res.status(400).json({ success: false, error: '预设名称不能为空' });
        }

        // 确保 preset 有 id
        if (!preset.id) {
            preset.id = 'preset_' + Date.now();
        }

        // ★G3b（TD-20261025-AICFG-G3b · 事1）：内置模板应用时 key 保留，防假档。
        //   病：内置模板**没有 apiKey**（前端 GET 侧模板档无 key 载体）；若前端口拿模板整档 upsert
        //   并命中**已有条目**，按旧逻辑 `presets[existingIndex] = preset` 会**整条替换**该预设 ⇒
        //   把库里那条的 apiKey 清空 ⇒ 造出「isDefault 有、key 无」的假档，而 resolver ②a 只认
        //   `isDefault && apiKey` ⇒ 命中不了 ⇒ 又落回旧预设 ⇒ 「应用了却没生效」。
        //   增强（**仅**影响「命中已有条目 + 传入 apiKey 为空/缺失」这一组合，其余路径逐字不变）：
        //   · 已有条目 + 传入 apiKey 空/缺 ⇒ **保留该条旧 apiKey**（不清空）；
        //   · 已有条目 + 传入 apiKey 非空 ⇒ 按原逻辑加密覆盖；
        //   · 未命中（新增）⇒ 原逻辑（空 key 仍空，不凭空造 key —— 假档守卫在服务端这一侧不越界）。
        //   ★空值判定必须在 `encryptApiKeysDeep` **之前**取（加密后空串仍是空串，但语义更直白），
        //     而旧密文的回填必须在加密**之后**赋值（旧值已是密文，二次加密会解不回来）。
        const incomingApiKey = preset.apiKey;
        const incomingApiKeyEmpty = !incomingApiKey
            || (typeof incomingApiKey === 'string' && incomingApiKey.trim() === '');

        // 递归加密 preset 中的所有 apiKey
        preset = encryptApiKeysDeep(preset);

        const config = await UserAIConfig.findOne({ userId });
        let presets = config?.presets || [];

        // 检查是否已存在同名预设
        const existingIndex = presets.findIndex(p => p.id === preset.id || p.name === preset.name);
        if (existingIndex >= 0) {
            // ★G3b 事1：已有条目 + 传入 key 空/缺 ⇒ 保留旧密文（赋值在加密之后 ⇒ 不会被二次加密）
            if (incomingApiKeyEmpty) {
                const oldApiKey = presets[existingIndex].apiKey;
                if (oldApiKey) {
                    preset.apiKey = oldApiKey;
                    Logger.info(`[UserAIConfig] 用户 ${userId} 预设 ${preset.name} 传入 apiKey 为空 ⇒ 保留旧密钥（G3b）`);
                }
            }
            presets[existingIndex] = preset; // 更新
        } else {
            presets.push(preset); // 新增
        }

        // ★G3 选中态唯一写口（D6）：仅在显式 setDefault === true 时重算唯一性
        //   （目标 true、其余 false）；不传 ⇒ 不进入本段，旧行为逐字保留。
        if (setDefault === true) {
            presets.forEach(p => { p.isDefault = (p.id === preset.id); });
        }

        const updated = await UserAIConfig.findOneAndUpdate(
            { userId },
            { presets, updatedAt: new Date() },
            { upsert: true, new: true }
        );

        Logger.info(`[UserAIConfig] 用户 ${userId} 保存预设: ${preset.name}${setDefault === true ? '（并设为当前·isDefault 唯一性已重算）' : ''}`);

        res.json({
            success: true,
            data: maskApiKeysDeep(decryptApiKeysDeep(updated.toObject().presets || []))
        });
    } catch (error) {
        Logger.error('[UserAIConfig] 保存预设失败:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// 删除预设
router.delete('/presets/:presetId', async (req, res) => {
    try {
        const userId = req.userId || req.user?._id;
        if (!userId) {
            return res.status(401).json({ success: false, error: '未登录' });
        }

        const { presetId } = req.params;

        const config = await UserAIConfig.findOne({ userId });
        let presets = config?.presets || [];
        
        // 过滤掉要删除的预设
        presets = presets.filter(p => p.id !== presetId);

        await UserAIConfig.findOneAndUpdate(
            { userId },
            { presets, updatedAt: new Date() }
        );
        
        Logger.info(`[UserAIConfig] 用户 ${userId} 删除预设: ${presetId}`);
        res.json({ success: true, data: presets });
    } catch (error) {
        Logger.error('[UserAIConfig] 删除预设失败:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

module.exports = router;
