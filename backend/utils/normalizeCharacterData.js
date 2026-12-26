/**
 * normalizeCharacterData
 *
 * Phase 3: 统一消费端输入规范化。
 * 将 Mongoose 实例 / .lean() / plain object 统一转换为只读的 plain object，
 * 使后续 section builder 不依赖具体数据来源。
 *
 * 从 backend/services/dialoguePromptBuilder.js 拆出，避免循环依赖。
 */

// M-1（TD-20260918-BATCHM·2026-09-18）：修为归一唯一一处（本文件顶部引零依赖叶子·无环）
const { normalizeCultivation } = require('../models/schemas/cultivation');

function normalizeCharacterData(character) {
  if (!character) return null;
  const raw = character.toObject
    ? character.toObject({ virtuals: false, getters: true })
    : character;
  return {
    _id: raw._id,
    name: raw.name || raw.characterName || '未命名',
    characterName: raw.characterName || raw.name,
    // 2026-12-25 代词治理 P0：白名单补 gender（原漏拷导致角色卡无法渲染性别）
    gender: raw.gender || 'unknown',
    core: raw.core || {},
    congenital: raw.congenital || raw.core?.congenital || {},
    mingPan: raw.mingPan || {},
    observationProtocol: raw.observationProtocol || {},
    acquired: raw.acquired || {},
    acquiredHexagram: raw.acquiredHexagram,
    // TD-YAOCHAIN-P3 关2（2026-08-21）：透传存档级 houtian（getEntityState 合并态 / 路由投影态携带），
    // 前端/观测台查询路径桥接；角色模型本身无此字段 → undefined 兜底
    houtian: raw.houtian,
    // D7b（Y-6 体质格）：读侧渲染好的体质行（由 innateConstitutionService 在在场/感知读口挂载）
    innateConstitutionText: raw.innateConstitutionText || '',
    // 1C：近取诸身（模板文本 + 档级已系应物 bindings）——在场读口挂载，prompt 象物段消费
    nearBodyText: raw.nearBodyText || '',
    nearBodyBindings: Array.isArray(raw.nearBodyBindings) ? raw.nearBodyBindings : [],
    // E3-PROMPT Step4b（2026-08-25）：透传最近一次变卦（yaoHistory 末条——单角色路径由
    // dialoguePromptBuilder:534/610 从 saveContext.charYaoLastChange 合并；感知/独白链由调用方读档合并）
    yaoLastChange: raw.yaoLastChange,
    examples: raw.examples || {},
    prompt: raw.prompt,
    description: raw.description,
    faction: raw.faction,
    location: raw.location,
    identity: raw.identity,
    title: raw.title,
    role: raw.role,
    // TD-FACTION-P2-3：势力引用透传（消费端需读 factionId/factionRole·此前白名单丢）
    factionId: raw.factionId,
    factionRole: raw.factionRole,
    // TD-FACTIONREL-RANK：谱系称号透传（身份层·用名非ID·此前白名单丢→【身份】段读不到）
    factionTitle: raw.factionTitle,
    exampleDialogs: raw.exampleDialogs,
    appearance: raw._legacy?.appearance || raw.appearance || '',
    personality: raw._legacy?.personality || raw.personality || '',
    background: raw._legacy?.background || raw.background || '',
    goal: raw.goal || '',
    abilities: raw.abilities || '',
    // M-1（TD-20260918-BATCHM）：两壳 `cultivation` 已收口为对象形 ⇒ 此处**取归一后的 realm**
    //   （归一唯一一处·判例㉑）。保持既有**下游字符串契约**（`dialoguePromptBuilder:393`
    //   `${data.cultivation}` / `ScriptwriterAgent:540` 期望字符串）⇒ 多数消费方零改。
    cultivation: normalizeCultivation(raw.cultivation).realm || ''
  };
}

module.exports = normalizeCharacterData;
