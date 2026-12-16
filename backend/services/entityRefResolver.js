/**
 * entityRefResolver — 「**这个 id 指的是谁**」的唯一一处（TD-20261117-ENTITYREF · 件A）
 *
 * 施工令：docs/世录/施工令/TD-DRAFT-20261117-ENTITYREF_实体对象单入口与纯事件珠_施工令.md（§二 件A）
 * 同构先例：`services/ownerResolver.js`（**owner 侧**单入口·5 类归谁）——本文件补的是**target 侧**。
 *
 * ── 病（改前四处各算一遍·必然漂移·判例㉑「不许按来源打补丁」）──────────────
 *   写口 `routes/qianlong.js:784` `Character.findById(targetCharId)`（只认 NPC）
 *   读口 `services/playerRelationService.js` `resolveNameMap`（只查 characters）
 *   页面 `user-character.html` `npcById()`（只用 NPC 名单）
 *   编辑器 `public/js/qianlong-editor/bead-editor.js:212` `GET /api/characters`（只列 NPC）
 *   ⇒ 玩家自定义角色（`usercharacters`·`mem_*`）**既选不到、也写不进、也显示不出**。
 *
 * ── 语义边界（★本批红线·勿越）───────────────────────────────────────────
 *   · 只解「**关系标签的对象**」（`relationshipTags[].targetCharId`）与同类 target。
 *   · **不改** `targetCharIds` 作为**事件涉人**（谁在场/涉谁）的语义——那批消费者
 *     （firstMeeting / acquaintance / objectFame / relationNet）全部按 **id 成员匹配**，
 *     遇到玩家 id 只会**不命中**，不会崩、不会误报（实读确认）。
 *   · 本批只开 `character` + `playerCharacter`；应物/势力/天下大势**不开**（各自对象面语义待定）。
 *
 * ── 纪律 ─────────────────────────────────────────────────────────────
 *   · **用名非 ID**：本模块只负责给"名字"，渲染侧不得再裸出 id。
 *   · **未命中 ⇒ null**（宁缺勿滥·不按名猜、不模糊匹配）。
 *   · **失败静默**：查库失败 ⇒ 空 Map / null，绝不抛穿调用方（解析不是业务）。
 *
 * @module services/entityRefResolver
 */

'use strict';

const Logger = require('../utils/logger');
const ownerResolver = require('./ownerResolver');

/** 实体类（与 ownerResolver 的 ownerType 同值·同源，避免第二套枚举） */
const KIND_CHARACTER = ownerResolver.OWNER_TYPE_CHARACTER;                 // 'character' → characters
const KIND_PLAYER_CHARACTER = ownerResolver.OWNER_TYPE_PLAYER_CHARACTER;   // 'playerCharacter' → usercharacters

/** 本批认识的实体类（★Q1 定音：只此两类） */
const SUPPORTED_KINDS = [KIND_CHARACTER, KIND_PLAYER_CHARACTER];

/** 合法 id 形态（与 qianlong 路由的 isUsableId 同口径的**最简版**：空/占位/{[ 一律不查） */
const PLACEHOLDER_IDS = ['undefined', 'null', 'nan', '0', 'false'];

function isUsableId(raw) {
  if (raw === undefined || raw === null) return false;
  const s = String(raw).trim();
  if (!s) return false;
  if (PLACEHOLDER_IDS.includes(s.toLowerCase())) return false;
  if (/^[[{]/.test(s)) return false;
  return true;
}

/**
 * 批量解析：id → `{ kind, id, name }`
 *
 * @param {Array<String>} ids
 * @returns {Promise<Map<String, {kind:String, id:String, name:String}>>} 未命中的 key **不存在**
 */
async function resolveMany(ids) {
  const out = new Map();
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String).map((s) => s.trim()).filter(isUsableId))];
  if (!list.length) return out;

  // ① NPC（characters）——两个名字字段都要收（历史形态：name / characterName 并存）
  try {
    const { Character } = require('../models');
    if (Character && typeof Character.find === 'function') {
      const rows = await Character.find({ _id: { $in: list } }).select('name characterName').lean();
      for (const c of rows || []) {
        const name = String(c.characterName || c.name || '').trim();
        if (name) out.set(String(c._id), { kind: KIND_CHARACTER, id: String(c._id), name });
      }
    }
  } catch (e) {
    Logger.warn('[EntityRef] characters 解析失败（降级·不呈现未解析条目）:', e.message);
  }

  // ② 玩家自定义角色（usercharacters）——已命中的 id 不覆盖（两类 id 前缀不同·理论上不冲突）
  try {
    const { UserCharacter } = require('../models');
    if (UserCharacter && typeof UserCharacter.find === 'function') {
      const rest = list.filter((id) => !out.has(id));
      if (rest.length) {
        const rows = await UserCharacter.find({ _id: { $in: rest } }).select('name').lean();
        for (const u of rows || []) {
          const name = String(u.name || '').trim();
          if (name) out.set(String(u._id), { kind: KIND_PLAYER_CHARACTER, id: String(u._id), name });
        }
      }
    }
  } catch (e) {
    Logger.warn('[EntityRef] usercharacters 解析失败（降级·不呈现未解析条目）:', e.message);
  }

  return out;
}

/**
 * 单个解析（写口校验 / 轻量读口用）
 * @param {String} id
 * @returns {Promise<{kind:String, id:String, name:String}|null>} 未命中 ⇒ null
 */
async function resolveRef(id) {
  if (!isUsableId(id)) return null;
  const m = await resolveMany([String(id).trim()]);
  return m.get(String(id).trim()) || null;
}

module.exports = {
  KIND_CHARACTER,
  KIND_PLAYER_CHARACTER,
  SUPPORTED_KINDS,
  isUsableId,
  resolveMany,
  resolveRef
};
