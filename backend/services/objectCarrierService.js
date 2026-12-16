/**
 * objectCarrierService.js — ★Y-4h 载体实例物化（甲案核心·雷 2026-11-13 甲案定音 + 2026-11-13 夜「继续施工」）
 *
 * 甲案（DESIGN-…-KIND-CARRIER）：
 *   · **kind 档** = 类型（极阴媚骨"这一体质"）——**独占 L5+ 深史**（框架珠/来历）；
 *   · **carrier 档** = 载体（"她身上的这一份"）——新 objectId + `kind` 指针，**只写 L1–L4**（事件珠）；
 *   · 同一 carrier **唯一归属**（绑定唯一性闸 INNATE_OBJECT_ALREADY_BOUND 已在 saveStateService）。
 *
 * 本文件职责（唯一物化写口·判例㉑）：
 *   ① 校验：kind 档存在；kind 档自身不得是 carrier（防套娃）；host 角色存在；
 *   ② 幂等：同 (gameId, kindObjectId, hostCharacterId) 已物化过（carrier 已造且已绑该宿主）⇒ 返回既有；
 *   ③ 造档：薄 congenital（只 formType 继承 kind；hexagram/六爻/卦辞/name/fameScope 全部读 kind——
 *      #65 逐字段回落 objectKindMerge 已接消费面）；birthTime=当前档时刻；isVisible 继承 kind；
 *   ④ 绑定：走 saveStateService.setInnateObjectIds 唯一写口（objects 校验 + 唯一性闸 + 归一）；
 *   ⑤ 针 `应物-载体物化`（恒打含 0：类= 宿主= 载体= 结果=新造/幂等/失败 原因=）。
 *   ⑥ ★批①（TD-20261114-YINGWU-KIND-L5-MAT·雷 2026-11-14 定音）：`materializeKindBeads`
 *      把 kind 档 L5+ 类编年物化进绑定档（marker=源 entryId·幂等·可整批回滚·针 `应物-kind物化`），
 *      并在 materializeCarrier 新造/幂等两路挂钩（增强·失败不阻断）。
 *
 * 红线：不改 kind 档；载体档仍不**自产** L5+ 珠（生成器豁免不动；批①的物化=复制既有类编年，
 * 是甲案定音的显式例外·非生成器语义变更）；carrier 直写 bearerHistory 不允许（走事件珠）。
 */
'use strict';

const Logger = require('../utils/logger');

function _probe(text, name) {
  try { require('../utils/probeLogger').probe(name || '应物-载体物化', text); } catch (_) { /* 埋点静默 */ }
}

class ObjectCarrierService {
  /**
   * 物化载体（幂等）。
   * @param {Object} p
   * @param {string} p.gameId
   * @param {string} p.kindObjectId kind 档（类型·如 obj_极阴媚骨_…）
   * @param {string} p.hostCharacterId 宿主角色 id（char_）
   * @param {string} p.saveId 档 id（绑定写入面）
   * @param {string} [p.name] carrier 显示名（缺省 = kind 名；展示面读 kind，此名只作兜底/作者面）
   * @returns {Promise<{created:boolean, carrierId:string|null, bound:boolean, existing:boolean, reason?:string}>}
   */
  static async materializeCarrier({ gameId, kindObjectId, hostCharacterId, saveId, name } = {}) {
    const tag = `类=${kindObjectId || '-'} 宿主=${hostCharacterId || '-'}`;
    try {
      if (!gameId || !kindObjectId || !hostCharacterId || !saveId) {
        _probe(`${tag} 结果=失败 原因=缺参`);
        return { created: false, carrierId: null, bound: false, existing: false, reason: 'missing_params' };
      }
      const models = require('../models');
      const SaveStateService = require('./saveStateService');

      // ① 校验
      const kindDoc = await models.Object.findOne({ gameId, objectId: String(kindObjectId) }).lean();
      if (!kindDoc) {
        _probe(`${tag} 结果=失败 原因=kind档不存在`);
        return { created: false, carrierId: null, bound: false, existing: false, reason: 'kind_not_found' };
      }
      if (kindDoc.kind) {
        // ★防套娃：carrier 不能再作 kind（类型层只有一层）
        _probe(`${tag} 结果=失败 原因=套娃(kind自身是载体)`);
        return { created: false, carrierId: null, bound: false, existing: false, reason: 'nested_kind_rejected' };
      }
      // ★2026-11-17（雷定音）：玩家自定义角色也是书籍世界居民——宿主查找**回退**到 `usercharacters`
      //   （改前只查 NPC `characters` 集合 ⇒ 玩家宿主（mem_*）恒 `host_not_found`「宿主角色不存在」；
      //   绑定位本身两族同构：档级 `characterStates[玩家id].innateObjectIds` 已支持玩家键·端详批实测）。
      let host = await models.Character.findOne({ _id: String(hostCharacterId) }).select('_id').lean();
      if (!host) {
        host = await models.UserCharacter.findOne({ _id: String(hostCharacterId) }).select('_id').lean();
      }
      if (!host) {
        _probe(`${tag} 结果=失败 原因=宿主非角色`);
        return { created: false, carrierId: null, bound: false, existing: false, reason: 'host_not_found' };
      }

      // ② 幂等：找本 kind 的 carrier 档中、已被该宿主绑定的那个
      const carriers = await models.Object.find({ gameId, kind: String(kindObjectId) }).select('objectId').lean();
      if (carriers.length) {
        const save = await models.UserSave.findById(saveId).lean();
        const st = save && save.data && save.data.characterStates
          ? (typeof save.data.characterStates.get === 'function'
            ? save.data.characterStates.get(String(hostCharacterId))
            : save.data.characterStates[String(hostCharacterId)])
          : null;
        const boundIds = new Set((Array.isArray(st?.innateObjectIds) ? st.innateObjectIds : []).map(String));
        const hit = carriers.find((c) => boundIds.has(String(c.objectId)));
        if (hit) {
          _probe(`${tag} 载体=${hit.objectId} 结果=幂等`);
          // ★批①挂钩（TD-20261114-YINGWU-KIND-L5-MAT）：幂等路径亦补物化（自身幂等·失败不阻断）
          try { await this.materializeKindBeads({ gameId, kindObjectId: String(kindObjectId), targetSaveId: String(saveId) }); } catch (_) { /* 增强不阻断 */ }
          return { created: false, carrierId: String(hit.objectId), bound: true, existing: true };
        }
      }

      // ③ 造档（薄 congenital·只 formType 继承 kind；展示面全读 kind）
      const carrierId = `obj_carrier_${String(kindObjectId).slice(-6)}_${String(hostCharacterId).slice(-6)}_${String(Date.now()).slice(-6)}`;
      const carrierCongenital = { formType: kindDoc.congenital?.formType || 'tangible' };
      await models.Object.create({
        gameId,
        objectId: carrierId,
        name: name || kindDoc.name || carrierId,
        isVisible: kindDoc.isVisible !== false,
        kind: String(kindObjectId),
        congenital: carrierCongenital,
        birthTime: (await this._nowSpacetime(saveId)) || undefined,
        bearerHistory: []
      });

      // ④ 绑定（唯一写口·唯一性闸自动生效）
      const save = await models.UserSave.findById(saveId).lean();
      const stNow = save && save.data && save.data.characterStates
        ? (typeof save.data.characterStates.get === 'function'
          ? save.data.characterStates.get(String(hostCharacterId))
          : save.data.characterStates[String(hostCharacterId)])
        : null;
      const currentIds = (Array.isArray(stNow?.innateObjectIds) ? stNow.innateObjectIds : []).map(String);
      // ★绑定迁移（甲案）：宿主 innate 里若直接绑着 **kind id**（甲案前的旧绑定形态）⇒ 换成 carrier id
      //   （绑定实体=载体·kind 是类型层不直接绑定；不换会出现 kind+carrier 双显）。
      const migratedIds = currentIds.map((id) => (id === String(kindObjectId) ? carrierId : id));
      const nextIds = [...new Set([...migratedIds, carrierId])];
      await SaveStateService.setInnateObjectIds(saveId, String(hostCharacterId), nextIds);

      // ★批①挂钩（TD-20261114-YINGWU-KIND-L5-MAT）：新造+已绑后物化 kind L5+ 入本档（失败不阻断）
      try { await this.materializeKindBeads({ gameId, kindObjectId: String(kindObjectId), targetSaveId: String(saveId) }); } catch (_) { /* 增强不阻断 */ }
      _probe(`${tag} 载体=${carrierId} 结果=新造+已绑`);
      return { created: true, carrierId, bound: true, existing: false };
    } catch (e) {
      Logger.warn('[ObjectCarrier] materializeCarrier 失败:', e.message);
      _probe(`${tag} 结果=失败 原因=${e.message}`);
      // ★批③（TD-20261114-YINGWU-BIND-UI）：唯一性闸的 holders 透传给路由（409 提示「谁已持有」）
      return { created: false, carrierId: null, bound: false, existing: false, reason: e.message, code: e.code, holders: e.holders || [], missing: e.missing || [] };
    }
  }

  /**
   * ★TD-20261114-YINGWU-KIND-L5-MAT（批①·雷 2026-11-14 定音总纲 Q1 甲案）：
   * kind 档 L5+ 框架珠（类编年）**物化进绑定档**——绑定档读 [来历] 按 saveId 域取 kind 珠
   * （objectOriginLine.lineOf(kindId, saveId)），kind 珠若只在源档 ⇒ 绑定档诚实空。
   * 本口把 kind 档的 L5+ 珠复制进目标档（ownerId=kindId 不变·读侧零改）。
   *
   * 纪律：
   *   · 只复制 **layer≥5**（甲案红线：L1–L4 归载体·carrier 自产事件珠）；
   *   · `materializedFrom` = 源珠 entryId（TD-B2 丙案既有语义「档内副本指向源 entryId」）——
   *     幂等键 + 回滚键（deleteMany by marker）；
   *   · 源档**只读**；targetSaveId 显式（禁止全域）；
   *   · source 沿用源珠（qianlong_framework·**不加新 enum**·判例②）；
   *   · 针 `应物-kind物化`（恒打含 0）。
   *
   * @param {Object} p
   * @param {string} p.gameId
   * @param {string} p.kindObjectId kind 档（类型）
   * @param {string} p.targetSaveId 绑定档（物化写入面）
   * @param {string} [p.sourceSaveId] 源档（缺省=自动取 L5+ 珠最多的非目标档）
   * @param {boolean} [p.canonical=false] ★批①b（TD-20261114-YINGWU-KIND-CANON·雷定音 R4）：
   *   正本迁入模式——`materializedFrom=''`（模板珠自身为空·schema 语义），
   *   幂等键换为 (layer+ageTag+summary) 三元组（正本无 marker·按内容判重）。仅用于迁 __template__。
   * @returns {Promise<{copied:number, skipped:number, source?:string, reason?:string}>}
   */
  static async materializeKindBeads({ gameId, kindObjectId, targetSaveId, sourceSaveId, canonical = false } = {}) {
    const tag = `类=${kindObjectId || '-'} 档=${String(targetSaveId || '').slice(-8) || '-'}`;
    try {
      if (!gameId || !kindObjectId || !targetSaveId) {
        _probe(`${tag} 源=- 结果=失败 原因=缺参`, '应物-kind物化');
        return { copied: 0, skipped: 0, reason: 'missing_params' };
      }
      const models = require('../models');
      const Ch = models.ChronicleV2;
      const baseMatch = { gameId, ownerType: 'object', ownerId: String(kindObjectId), layer: { $gte: 5 } };

      let src = sourceSaveId ? String(sourceSaveId) : '';
      if (!src) {
        // ★选源纪律（批③ W2 + P3 告诫两级）：
        //   ①__template__（正本·R1 定音）有 L5+ ⇒ **恒优先**（不靠字典序侥幸——
        //     数字/大写开头的 saveId 会挤掉字典序，P3 边界告诫）；
        //   ②正本没有 ⇒ L5+ 最多的非目标档（次键 _id:1 求确定性）。
        const canonCount = await Ch.countDocuments({ ...baseMatch, saveId: '__template__' });
        if (canonCount > 0 && String(targetSaveId) !== '__template__') {
          src = '__template__';
        } else {
          const agg = await Ch.aggregate([
            { $match: { ...baseMatch, saveId: { $ne: String(targetSaveId) } } },
            { $group: { _id: '$saveId', n: { $sum: 1 } } },
            { $sort: { n: -1, _id: 1 } }, { $limit: 1 }
          ]);
          src = (agg[0] && agg[0]._id) || '';
        }
      }
      const tag2 = `${tag} 源=${String(src || '').slice(-8) || '-'}`;
      if (!src) {
        _probe(`${tag2} 结果=失败 原因=无源档（kind L5+ 零珠）`, '应物-kind物化');
        return { copied: 0, skipped: 0, reason: 'no_source' };
      }
      // ★P3 W1 须修：显式 sourceSaveId == targetSaveId 必须闸（自动路径有 $ne·显式路径没有——
      //   否则会把目标档已有副本当源再复制一轮·marker=副本 entryId ⇒ 双份）
      if (String(src) === String(targetSaveId)) {
        _probe(`${tag2} 结果=跳过 原因=源档即目标档`, '应物-kind物化');
        return { copied: 0, skipped: 0, source: src, reason: 'src_eq_tgt' };
      }
      const srcBeads = await Ch.find({ ...baseMatch, saveId: src }).lean();
      if (!srcBeads.length) {
        _probe(`${tag2} 结果=失败 原因=源档无 L5+ 珠`, '应物-kind物化');
        return { copied: 0, skipped: 0, source: src, reason: 'no_l5_beads' };
      }

      const srcEntryIds = srcBeads.map((b) => String(b.entryId));
      // 幂等键：常规模式=materializedFrom∈源 entryId 集；canonical 正本模式（批①b）=(layer+ageTag+summary) 三元组
      let done;
      if (canonical) {
        const existingCanon = await Ch.find({
          gameId, saveId: String(targetSaveId), ownerType: 'object', ownerId: String(kindObjectId), layer: { $gte: 5 }
        }).select('layer ageTag summary').lean();
        done = new Set(existingCanon.map((e) => `${e.layer}|${e.ageTag || ''}|${e.summary || ''}`));
      } else {
        const existing = await Ch.find({
          gameId, saveId: String(targetSaveId), ownerType: 'object',
          ownerId: String(kindObjectId), materializedFrom: { $in: srcEntryIds }
        }).select('materializedFrom').lean();
        done = new Set(existing.map((e) => String(e.materializedFrom)));
      }
      const keyOf = (b) => (canonical
        ? `${b.layer}|${b.ageTag || ''}|${b.summary || ''}`
        : String(b.entryId));

      let copied = 0; let skipped = 0;
      for (const b of srcBeads) {
        if (done.has(keyOf(b))) { skipped++; continue; }
        const doc = { ...b };
        delete doc._id; delete doc.__v; delete doc.createdAt; delete doc.updatedAt;
        // entryId required:true·模型 pre('save') 生成器在 validate 之后 ⇒ 本口自行生成（chnv2_ 前缀·同模型格式）
        doc.entryId = `chnv2_${Date.now()}_${Math.floor(Math.random() * 100000)}_m${copied}`;
        doc.saveId = String(targetSaveId);
        doc.materializedFrom = canonical ? '' : String(b.entryId);
        await Ch.create(doc);
        copied++;
      }
      _probe(`${tag2} 结果=新造${copied} 幂等${skipped}${canonical ? ' 正本=是' : ''}`, '应物-kind物化');
      return { copied, skipped, source: src };
    } catch (e) {
      Logger.warn('[ObjectCarrier] materializeKindBeads 失败:', e.message);
      _probe(`${tag} 源=- 结果=失败 原因=${e.message}`, '应物-kind物化');
      return { copied: 0, skipped: 0, reason: e.message };
    }
  }

  /** 当前档时刻（物化时刻锚）——读档 worldState.gameTime/worldState；取不到 ⇒ null（不落空壳） */
  static async _nowSpacetime(saveId) {
    try {
      const models = require('../models');
      const save = await models.UserSave.findById(saveId).select('data.worldState').lean();
      const gt = save?.data?.worldState?.gameTime;
      const ws = save?.data?.worldState || {};
      const t = gt && typeof gt === 'object' && (gt.year || gt.origin) ? gt : ws;
      if (!t || typeof t !== 'object' || !(t.year || t.origin)) return null;
      return {
        origin: t.origin || 1, epoch: t.epoch || 1, cycle: t.cycle || 1, era: t.era || 1,
        year: t.year || 1, month: t.month || 1, day: t.day || 1, hour: t.hour || 0
      };
    } catch (_) { return null; }
  }
}

module.exports = ObjectCarrierService;
