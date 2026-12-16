const Logger = require('../utils/logger');
const { probe } = require('../utils/probeLogger');
const { Character, Scene, Faction } = require('../models');
const evolutionEngine = require('./evolutionEngine');

/**
 * FactionChangeDetector - 势力变化检测器（B2-2）
 *
 * 职责：检测游戏世界中各势力的动态变化，产生叙事信号
 * 设计原则：
 *   - 快照仅驻内存，不持久化（评审意见9.5）
 *   - 同势力同辰12时辰冷却，避免重复触发
 *   - 基于现有 character.js Schema（rank字段 + faction字符串）
 *
 * 检测规则：
 *   1. 首领迁移：rank=leader的NPC移动到其他场景
 *   2. 成员聚散：同一势力成员在场数量变化 > 2人
 *   3. 领地变更：势力相关场景标签变化（B2简化：TODO跳过）
 *   4. 势力冲突：不同势力NPC出现在同一场景
 */
class FactionChangeDetector {
  // 内存快照（计算即弃，不持久化）
  // ★TD-20261001-T4BUILD（D-9乙 甲案·定音 2026-10-01）：**键纳入 `saveId`**。
  //   改前 = `${gameId}:${factionName}`（**无 saveId**）⇒ 同 `gameId` 下多档串扰；
  //   且 `detect(gameId, saveId, gameTime)` 的 `saveId` 一路到了函数体**却没进键**（`:81` 形参有 / 键里无）。
  //   ★键的构造**只此一处**（`_snapshotKey`）—— 甲案的四处键串（原 `:89`/`:119`/`:135`/`:143`）
  //     与读键（原 `:306`）**同批改走它**，以结构方式杜绝「修一半」（§二之补③：写键改了读键没改 ⇒ 冷却恒真）。
  static _snapshots = new Map(); // key: `${gameId}:${saveId}:${factionName}`, value: { snapshot, lastTriggerTime }

  static COOLDOWN_HOURS = 12;

  /**
   * ★快照/冷却键唯一构造口（TD-20261001-T4BUILD · D-9乙 甲案）
   * @param {String} gameId
   * @param {String} saveId
   * @param {String} factionName
   * @returns {String}
   */
  static _snapshotKey(gameId, saveId, factionName) {
    return `${gameId}:${saveId}:${factionName}`;
  }

  /**
   * TD-FACTION-P3-2：检测命中 → 同步 Faction 实体 dynamics
   * 边界暗卫：只同步不创建实体；字符串势力（无 Faction 实体）静默跳过
   * @param {String} gameId
   * @param {String} factionName
   * @param {String} shiftReason 'leader_move' 等
   * @param {Object} [gameTime] {year, month, day, hour} 游戏内时间
   */
  static async _syncEntityDynamics(gameId, factionName, shiftReason, gameTime) {
    try {
      const { Faction } = require('../models');
      const entity = await Faction.findOne({ gameId, name: factionName });
      if (!entity) {
        Logger.debug(`[FactionChangeDetector] 势力「${factionName}」无实体，dynamics 同步跳过`);
        probe('势力-检测跳过', `势力=${factionName} 无实体（字符串势力兼容）shiftReason=${shiftReason}`);
        return;
      }
      entity.dynamics = {
        trend: entity.dynamics?.trend || 'stable',
        lastShiftAt: new Date(),
        shiftReason,
        gameTime: gameTime || entity.dynamics?.gameTime || null
      };
      await entity.save();
      Logger.info(`[FactionChangeDetector] 势力「${factionName}」dynamics 同步: ${shiftReason}`);
      probe('势力-检测同步', `势力=${factionName} shiftReason=${shiftReason} gameTime=${JSON.stringify(gameTime || null)}`);
    } catch (e) {
      Logger.error('[FactionChangeDetector] dynamics 同步失败（不阻塞信号）:', e.message);
    }
  }

  /**
   * TD-FACTION-P3 增补2：信号富化——实体卦象/态势随信号珠走（爻显影起点）
   * 无实体跳过（字符串势力兼容），实体 hexagram 空串也照常（待定态）
   */
  static async _attachEntityContext(gameId, factionName, data) {
    try {
      const { Faction } = require('../models');
      const entity = await Faction.findOne({ gameId, name: factionName }).lean();
      if (entity) {
        data.hexagram = entity.hexagram || '';
        data.trend = entity.dynamics?.trend || 'stable';
      }
    } catch (e) { /* 富化失败静默，不阻塞信号 */ }
    return data;
  }

  /**
   * 主检测入口
   * @param {String} gameId
   * @param {String} saveId
   * @param {Object} gameTime - {year, month, day, hour}
   * @returns {Object|null} 势力变化信号对象或null
   */
  static async detect(gameId, saveId, gameTime) {
    try {
      const factions = await this._buildFactionSnapshot(gameId);
      if (factions.size === 0) return null;

      const scenes = await Scene.find({ gameId }).lean();

      for (const [factionName, curr] of factions) {
        const snapshotKey = this._snapshotKey(gameId, saveId, factionName);
        const prevEntry = this._snapshots.get(snapshotKey);
        const prev = prevEntry ? prevEntry.snapshot : null;

        const cooldownValid = await this._isCooldownValid(factionName, gameId, saveId, gameTime);
        if (!cooldownValid) continue;

        if (prev) {
          // ★M19-1：易主只看 Faction.leaderId 变化（首轮 prev 空 ⇒ 不判）
          if (this._detectLeaderReplace(prev, curr)) {
            try {
              probe('势力-首领', `判=易主 势力=${factionName} 旧=${prev.leaderId || '-'} 新=${curr.leaderId || '-'} 结果=落珠`);
            } catch (_) { /* 埋点静默 */ }
            this._updateSnapshotAndCooldown(snapshotKey, curr, gameTime);
            // TD-FACTION-P3-2：易主命中 → 同步 Faction 实体 dynamics（只同步不创建）
            await this._syncEntityDynamics(gameId, factionName, 'leader_change', gameTime);
            return await this._buildSignal('leader_change', factionName, curr, true, gameId);
          }
          if (curr.leaderId) {
            const recentMoves = await evolutionEngine.getRecentMoves(gameId, saveId, curr.leaderId, { limit: 3 });
            if (this._detectLeaderTravel(prev, curr, recentMoves)) {
              // ★M19-2 丙方案：出行**不落珠**，只打探针；更新快照防每辰重复打
              // ★M19-P4（2026-11-02 · P3 观察）：探针必须**自洽** —— `_detectLeaderTravel` 有两条判真路径：
              //   ① 位置变（prev/curr leaderLocation 不同）② recentMoves 首颗场景 ≠ prev.leaderLocation（位置本身没变）
              //   ⇒ 若不标出来，探针会打 `从=X 到=X`（自相矛盾、看起来像 bug）。
              //   同族：会典 85 §十二 判例④「读数不自洽 ⇒ 人与 AI 都会猜错」。
              const _fromLoc = prev.leaderLocation || '-';
              const _toLoc = curr.leaderLocation || '-';
              const _posUnchanged = String(prev.leaderLocation || '') === String(curr.leaderLocation || '');
              const _recentScene = _posUnchanged
                ? String((recentMoves && recentMoves[0] && recentMoves[0].spacetime && recentMoves[0].spacetime.sceneId) || '-')
                : '';
              try {
                probe('势力-首领', `判=出行 势力=${factionName} 从=${_fromLoc} 到=${_toLoc} 触发=${_posUnchanged ? 'recentMoves' : '位置变'}${_posUnchanged ? ` 珠场景=${_recentScene}` : ''} 结果=不落珠(丙) 首轮=0`);
              } catch (_) { /* 埋点静默 */ }
              this._updateSnapshotOnly(snapshotKey, curr);   // ★M19：出行不改冷却
            }
          }
        } else if (curr.leaderId) {
          // ★M19：首轮（重启后 prev 空）只打探针、不判不落珠（裁决5）
          try {
            probe('势力-首领', `判=出行 势力=${factionName} 从=- 到=${curr.leaderLocation || '-'} 结果=不落珠(丙) 首轮=1`);
          } catch (_) { /* 埋点静默 */ }
          this._updateSnapshotOnly(snapshotKey, curr);   // ★M19：首轮不改冷却
        }

        if (prev && this._detectMemberGather(prev, curr, scenes)) {
          this._updateSnapshotAndCooldown(snapshotKey, curr, gameTime);
          return await this._buildSignal('member_gather', factionName, curr, true, gameId);
        }

        // 领地变更（B2简化：跳过，待作者手动标记场景标签后实现）
        // TODO: territory_change 检测
      }

      // ─── TD-20260908-FACTIONREL（S2）：势力间关系事件信号源·关系对（用名非ID）───
      // 顺序：先同场冲突（需双势力同场），再领地侵入（需他势力属地）+ 关系对信号
      const conflict = this._detectConflictSpark(factions, scenes);
      if (conflict && await this._isCooldownValid(conflict.factionName, gameId, saveId, gameTime)) {
        const snapshotKey = this._snapshotKey(gameId, saveId, conflict.factionName);
        this._updateSnapshotAndCooldown(snapshotKey, conflict.snapshot, gameTime);
        // 关系对：冲突A↔B（同场·用名非ID）
        if (conflict.otherFactionName) {
          try {
            const relSignal = await this._buildFactionRelSignal(conflict.factionName, conflict.otherFactionName, '同场', conflict.sceneId, gameId);
            this._probeFactionRel(relSignal);
            return relSignal;
          } catch (_) { /* 关系对信号失败·回退既有 single conflict_spark（静默·不阻塞） */ }
        }
        return await this._buildSignal('conflict_spark', conflict.factionName, conflict.snapshot, true, gameId);
      }

      // 领地侵入（A 成员/首领进入 B 领地·关系对）
      const intrusion = await this._detectTerritorialIntrusion(gameId, factions);
      if (intrusion && await this._isCooldownValid(intrusion.factionName, gameId, saveId, gameTime)) {
        const snapshotKey = this._snapshotKey(gameId, saveId, intrusion.factionName);
        this._updateSnapshotAndCooldown(snapshotKey, intrusion.snapshot, gameTime);
        const relSignal = await this._buildFactionRelSignal(intrusion.factionName, intrusion.targetFactionName, '领地侵入', intrusion.sceneId, gameId);
        this._probeFactionRel(relSignal);
        return relSignal;
      }

      for (const [factionName, curr] of factions) {
        const snapshotKey = this._snapshotKey(gameId, saveId, factionName);
        const prevEntry = this._snapshots.get(snapshotKey);
        this._snapshots.set(snapshotKey, {
          snapshot: curr,
          lastTriggerTime: prevEntry ? prevEntry.lastTriggerTime : null
        });
      }

      return null;
    } catch (error) {
      Logger.error('[FactionChangeDetector] 检测失败:', error);
      return null;
    }
  }

  /**
   * 埋点·势力关系-检测（S2·生产·用名非ID·静默）
   */
  static _probeFactionRel(relSignal) {
    try {
      const d = relSignal && relSignal.data;
      if (!d || !d.factionName || !d.targetFactionName) return;
      probe('势力关系-检测', `事件=faction_rel 主=${d.factionName} 对=${d.targetFactionName} 类型=${d.relationEvent || ''} scene=${d.sceneId || ''}`);
    } catch (_) { /* 埋点静默 */ }
  }

  /**
   * 检测势力间领地侵入（A 势力成员/首领进入 B 势力领地·关系对·用名非ID）
   * 数据源：Faction.territory.nodes[].sceneId（权威挂侧）+ 各势力成员 sceneDistribution
   * @returns {Promise<Object|null>} { factionName, targetFactionName, snapshot, sceneId }
   */
  static async _detectTerritorialIntrusion(gameId, factions) {
    try {
      const { Faction } = require('../models');
      const entities = await Faction.find({ gameId }).select('name territory.nodes').lean();
      // sceneId → 归属势力名（所有权映射·用于判定"进入他势力属地"）
      const ownerOfScene = new Map();
      for (const e of entities) {
        const nodes = e.territory && e.territory.nodes ? e.territory.nodes : [];
        for (const n of nodes) {
          if (n && n.sceneId) ownerOfScene.set(String(n.sceneId), e.name);
        }
      }
      for (const [factionName, snap] of factions) {
        for (const [sceneId, count] of Object.entries(snap.sceneDistribution)) {
          const owner = ownerOfScene.get(String(sceneId));
          if (owner && owner !== factionName) {
            return { factionName, targetFactionName: owner, snapshot: snap, sceneId };
          }
        }
      }
      return null;
    } catch (_) { return null; }
  }

  /**
   * 构建势力快照（实时统计，不写入DB）
   * @param {String} gameId
   * @returns {Map} key: factionName, value: snapshot
   */
  static async _buildFactionSnapshot(gameId) {
    const characters = await Character.find({
      gameId,
      'core.worldConnection.faction': { $ne: null, $ne: '' }
    }).lean();
    // ★M19-1：首领口径统一到 Faction.leaderId（一次批量查，不循环）
    const factionDocs = await Faction.find({ gameId }).select('name leaderId').lean();
    const leaderIdByFaction = new Map((factionDocs || []).map(f => [String(f.name || ''), String(f.leaderId || '')]));
    const charById = new Map(characters.map(c => [String(c._id || c.characterId), c]));

    const factions = new Map();
    for (const char of characters) {
      const faction = char.core?.worldConnection?.faction;
      if (!faction) continue;

      if (!factions.has(faction)) {
        factions.set(faction, {
          factionName: faction,
          memberIds: [],
          memberCount: 0,
          leaderId: null,
          leaderLocation: '',
          sceneDistribution: {}
        });
      }

      const snap = factions.get(faction);
      const charId = char._id || char.characterId;
      snap.memberIds.push(charId);
      snap.memberCount++;

      // TD-YAOTEST 实测抓获（2026-08-20 雷）：旧体系 rank==='leader' 与新体系 factionRole==='leader' 双修读取
      // ——P2 编辑链路只写 factionRole，不回写 core.worldConnection.rank，单读旧字段=首领永盲
      if (char.factionRole === 'leader' || char.core?.worldConnection?.rank === 'leader') {
        snap.leaderId = charId;
        snap.leaderLocation = char.runtimeState?.currentLocation || char.core?.worldConnection?.location || '';
      }

      const location = char.runtimeState?.currentLocation || char.core?.worldConnection?.location || 'unknown';
      snap.sceneDistribution[location] = (snap.sceneDistribution[location] || 0) + 1;
    }

    for (const snap of factions.values()) {
      // ★M19-1：Faction.leaderId 覆盖角色标记口径；查不到/为空才保留角色兜底
      const fLeader = leaderIdByFaction.get(String(snap.factionName || ''));
      if (fLeader) {
        snap.leaderId = fLeader;
        const leaderChar = charById.get(fLeader);
        snap.leaderLocation = (leaderChar && (leaderChar.runtimeState?.currentLocation || leaderChar.core?.worldConnection?.location)) || '';
      }
      snap.territoryCount = Object.keys(snap.sceneDistribution).length;
    }

    return factions;
  }

  /**
   * 检测首领迁移
   */
  /** ★M19-1：旧口径（位置变化）保留作回滚开关，**不再被调用**。 */
  static _detectLeaderMove(prev, curr, recentMoves) {
    if (!curr.leaderId) return false;
    if (prev && prev.leaderLocation && curr.leaderLocation && prev.leaderLocation !== curr.leaderLocation) {
      return true;
    }
    if (recentMoves && recentMoves.length > 0) {
      const latest = recentMoves[0];
      const movedTo = latest?.spacetime?.sceneId;
      if (movedTo && movedTo !== prev?.leaderLocation) return true;
    }
    return false;
  }
  /** ★M19-1：真·易主 = Faction.leaderId 变化（首轮 prev 空 ⇒ 不判） */
  static _detectLeaderReplace(prev, curr) {
    if (!prev) return false;
    return String(prev.leaderId || '') !== String(curr.leaderId || '');
  }

  /** ★M19-1：出行 = leaderLocation 变化（沿用旧逻辑；丙方案下不落珠） */
  static _detectLeaderTravel(prev, curr, recentMoves) {
    if (!curr.leaderId) return false;
    if (prev && prev.leaderLocation && curr.leaderLocation && prev.leaderLocation !== curr.leaderLocation) {
      return true;
    }
    if (recentMoves && recentMoves.length > 0) {
      const latest = recentMoves[0];
      const movedTo = latest?.spacetime?.sceneId;
      if (movedTo && movedTo !== prev?.leaderLocation) return true;
    }
    return false;
  }

  /**
   * 检测成员聚散（同一势力成员在场数量变化 > 2人）
   */
  static _detectMemberGather(prev, curr, scenes) {
    if (!prev || !prev.sceneDistribution || !curr.sceneDistribution) return false;
    const allScenes = new Set([...Object.keys(prev.sceneDistribution), ...Object.keys(curr.sceneDistribution)]);
    for (const sceneId of allScenes) {
      const diff = Math.abs((curr.sceneDistribution[sceneId] || 0) - (prev.sceneDistribution[sceneId] || 0));
      if (diff > 2) return true;
    }
    return false;
  }

  /**
   * 检测势力冲突（不同势力NPC出现在同一场景）
   * TD-20260908-FACTIONREL（S2）：扩为"对"返回——场景有≥2势力时，返回双方势力名，供关系对信号源使用
   * @returns {Object|null} { factionName(主), otherFactionName(对方·用名非ID), snapshot, sceneId } | null
   */
  static _detectConflictSpark(factions, scenes) {
    const sceneFactions = new Map();
    for (const [factionName, snap] of factions) {
      for (const [sceneId] of Object.entries(snap.sceneDistribution)) {
        if (!sceneFactions.has(sceneId)) sceneFactions.set(sceneId, new Map());
        sceneFactions.get(sceneId).set(factionName, snap);
      }
    }
    for (const [sceneId, fc] of sceneFactions) {
      if (fc.size >= 2) {
        const [factionName, snap] = fc.entries().next().value;
        // S2：取另一势力名（对方·用名非ID）——关系对的另一半
        const others = Array.from(fc.keys());
        const otherFactionName = others.find((n) => n !== factionName) || '';
        return { factionName, otherFactionName, snapshot: snap, sceneId };
      }
    }
    return null;
  }

  /**
   * 检查 12 辰冷却期
   *
   * ★TD-20261001-T4BUILD（D-9乙 甲 + 丙·定音 2026-10-01「按照推荐案继续」）
   *
   * ── 甲案（补键）：`saveId` 进键 ─────────────────────────────────────────────────────────
   *   读键走 `_snapshotKey`（唯一构造口），与四处写键**同批同源** ⇒ 结构上不可能"写读不同键"。
   *
   * ── 丙案（★单向重建·**不写库**）：冷却状态**不在内存里查表** ───────────────────────────
   *   照同族既有先例 **K-2 `catastropheDetector.js:150-166`** / **K-3 `rule-spatialAffinity.js:126-136`**：
   *   按 `{gameId, saveId, 势力, 事件类别}` 查 `chronicle-v2` **最近一颗同类珠的 `spacetime`**，
   *   与当前 `gameTime` 求**游戏时辰差**。★"落珠"本身就已把这件事持久化了 ⇒ **不需要新集合**（乙案判"缓"）。
   *   ★**只读**：本函数只 `findOne`，**零写**（含"重建"语义 —— 状态从既有珠**读**出来，不落任何新文档）。
   *   ★轴 = **游戏历**（与 `time-hierarchy` 轴①一致），**不是** `Date.now()`。
   *
   * ── 埋点（★D-9 甲「定点埋点定尺」·成对纪律）──────────────────────────────────────────
   *   同一次调用里**成对打印两把尺**：`detect` 收到的 `gameTime`（游戏时辰）与**该珠的 `spacetime`**
   *   （游戏时辰）⇒ 给出 `Δh`。★**缺一不算**（V-1 的反事实：摘掉落珠侧那一半 ⇒ 该读数不成立）。
   *   ★**恒打·含 0**（无珠时 `落珠游戏时辰=-`）。★定尺完成后可按一行级回退（本行是**埋点**不是判据）。
   *
   * ── 错误回退支（★保旧行为·⑤-19 指名承重行）──────────────────────────────────────────
   *   库查**抛错**时回退到内存 `_snapshots` 的旧判据（逐字 = 改前的 `:305-309`）——
   *   宁可"和改前一样会失忆"，也不可"库一坏就冷却恒真"。
   *
   * @param {String} factionName
   * @param {String} gameId
   * @param {String} saveId
   * @param {Object} gameTime {year, month, day, hour} 游戏内时间
   * @returns {Promise<Boolean>} true = 可触发
   */
  static async _isCooldownValid(factionName, gameId, saveId, gameTime) {
    const nowAbs = this._gameTimeToHours(gameTime);
    let recent = null;
    let source = '无珠';
    let dbErr = null;
    try {
      const { ChronicleV2 } = require('../models');
      recent = await ChronicleV2.findOne({
        gameId,
        saveId,
        ownerType: 'world',
        eventType: 'faction_change',
        'metadata._factionName': factionName
      }).sort({ 'spacetime.year': -1, 'spacetime.month': -1, 'spacetime.day': -1, 'spacetime.hour': -1, _id: -1 }).lean();
      source = recent ? '珠' : '无珠';
    } catch (e) {
      dbErr = e && e.message;
      const entry = this._snapshots.get(this._snapshotKey(gameId, saveId, factionName));
      source = '内存回退';
      const valid = (!entry || !entry.lastTriggerTime) ? true : (nowAbs - entry.lastTriggerTime) >= this.COOLDOWN_HOURS;
      this._probeCooldownScale(factionName, gameId, saveId, nowAbs, entry ? entry.lastTriggerTime : null, '内存时辰', valid, source, dbErr);
      return valid;
    }

    const beadAbs = (recent && recent.spacetime) ? this._gameTimeToHours(recent.spacetime) : null;
    const valid = beadAbs === null ? true : (nowAbs - beadAbs) >= this.COOLDOWN_HOURS;
    this._probeCooldownScale(factionName, gameId, saveId, nowAbs, beadAbs, '珠spacetime', valid, source, dbErr);
    return valid;
  }

  /**
   * ★定点埋点（D-9 甲·定尺）—— 两把尺**成对**打印（游戏时辰 × 游戏时辰），含 `Δh` 与判定。
   * ★报告器不是锚（④-38：契约面不得依赖埋点面）；★失败静默。
   */
  static _probeCooldownScale(factionName, gameId, saveId, nowAbs, otherAbs, otherName, valid, source, dbErr) {
    try {
      const { probe } = require('../utils/probeLogger');
      const delta = (otherAbs === null || otherAbs === undefined) ? '-' : (nowAbs - otherAbs);
      probe('势力-冷却尺', `势力=${factionName} gameId=${gameId} saveId=${saveId}`
        + ` 尺=游戏时辰 detect游戏时辰=${nowAbs} 落珠游戏时辰=${otherAbs === null || otherAbs === undefined ? '-' : otherAbs}`
        + ` (${otherName}) Δh=${delta} 窗=${this.COOLDOWN_HOURS} 判=${valid ? '可触发' : '冷却中'} 源=${source}`
        + (dbErr ? ` 库错=${dbErr}` : ''));
    } catch (_) { /* 埋点静默 */ }
  }

  static _gameTimeToHours(gameTime) {
    const H = 12, D = 30, M = 12;
    return (gameTime.year || 0) * M * D * H + (gameTime.month || 0) * D * H + (gameTime.day || 0) * H + (gameTime.hour || 0);
  }

  static _updateSnapshotAndCooldown(snapshotKey, snapshot, gameTime) {
    this._snapshots.set(snapshotKey, { snapshot, lastTriggerTime: this._gameTimeToHours(gameTime) });
  }

  /** ★M19：只更新快照、不动冷却（出行/首轮探针不占用易主冷却窗） */
  static _updateSnapshotOnly(snapshotKey, snapshot) {
    const prevEntry = this._snapshots.get(snapshotKey);
    this._snapshots.set(snapshotKey, { snapshot, lastTriggerTime: prevEntry ? prevEntry.lastTriggerTime : null });
  }

  static _buildNarrative(triggerReason, data) {
    const templates = {
      // ★M19-3：新易主专用；旧 leader_move 模板保留（存量珠 summary 不改）
      leader_change: `${data.factionName}首领易位，势力格局或将生变`,
      leader_move: `${data.factionName}首领异动，势力格局或将生变`,
      member_gather: `${data.factionName}人马异动，似有大事将起`,
      territory_change: `${data.factionName}领地生变，气运流转`,
      conflict_spark: `${data.factionName}与他势力狭路相逢，冲突一触即发`,
      // TD-20260908-FACTIONREL（S2）：势力间关系事件（同场/领地侵入·关系对·用名非ID）
      faction_rel: data.relationEvent === '领地侵入'
        ? `${data.factionName}之处，已有${data.targetFactionName}势力踏入辖境`
        : `${data.factionName}与${data.targetFactionName}同场相遇，两势力现于一处`
    };
    // B3-SEVERITY-FIX-20260611: 补全 severity 字段
    // 原因：原 _buildNarrative 返回 {title, summary, urgency}，无 severity
    //       timeEngine._scheduleHeartbeat 取 payload.narrative?.severity 为 undefined
    //       fallback 到 'minor'，虽结果正确但语义不透明
    // 映射：urgency='high' → 'major'（冲突火花），其余 → 'minor'
    const severity = triggerReason === 'conflict_spark' ? 'major' : 'minor';
    return {
      title: templates[triggerReason] || `${data.factionName}势力发生变化`,
      summary: templates[triggerReason] || '势力格局出现变化',
      urgency: triggerReason === 'conflict_spark' ? 'high' : 'medium',
      severity  // B3-SEVERITY-FIX: 显式声明
    };
  }

  /**
   * 势力间关系事件信号组装（TD-20260908-FACTIONREL·S2）
   * 携带**关系对**（主 factionName + 对方 targetFactionName·用名非ID）+ 关系事件类型
   * 检测器只做"对"经历传感器（同场/领地侵入）·不硬编码语义（结盟/独立/职能交AI凝练层·FS-2/FS-4）
   * @returns {Object} { type:'faction_change', triggerReason:'faction_rel', data, narrative }
   */
  static async _buildFactionRelSignal(factionName, targetFactionName, relationEvent, sceneId, gameId) {
    const data = {
      factionName,
      targetFactionName,        // 对方势力名（用名非ID·铁律）
      relationEvent,            // '同场' | '领地侵入'
      changeType: 'faction_rel',
      sceneId: sceneId || '',
      cooldownValid: true
    };
    if (gameId) await this._attachEntityContext(gameId, factionName, data);
    return { type: 'faction_change', triggerReason: 'faction_rel', data, narrative: this._buildNarrative('faction_rel', data) };
  }

  static async _buildSignal(triggerReason, factionName, snapshot, cooldownValid, gameId) {
    const data = {
      factionName,
      changeType: triggerReason,
      memberCount: snapshot.memberCount || 0,
      territoryCount: snapshot.territoryCount || 0,
      leaderLocation: snapshot.leaderLocation || '',
      relatedCharacters: snapshot.memberIds || [],
      cooldownValid
    };
    // TD-FACTION-P3 增补2：实体卦象/态势富化（信号珠爻显影起点）
    if (gameId) await this._attachEntityContext(gameId, factionName, data);
    return { type: 'faction_change', triggerReason, data, narrative: this._buildNarrative(triggerReason, data) };
  }
}

module.exports = FactionChangeDetector;