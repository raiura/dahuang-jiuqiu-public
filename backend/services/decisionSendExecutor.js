/**
 * decisionSendExecutor —— 决断「**发传音**」执行器（★B6 · `TD-20261008-VOICE-BEAD`）
 *
 * ═══════════════════════════════════════════════════════════════════════════════
 * 定位（★为什么单独一个文件，而不是塞进 `decisionAutoWire`）：
 *   · `decisionJudge` **零写库**（本仓纪律：它只回答"怎么改"）；
 *   · `decisionScheduleWriter` 是**日程**的写口 —— **不是珠子的写口**；
 *   · ⇒ 「把决断里的 `send` 落成传音珠」这件事**既不属于判定、也不属于日程**，
 *     故单列本文件，**只做一件事：调 `messageBeadService.sendMessage`**。
 *
 * ★★唯一写口（`会典 89 §三`：一事一口）
 *   · 本文件**只调** `messageBeadService.sendMessage`，**不自己写库、不构造珠子**；
 *   · ⇒ 信物闸 / 信道开闸闸 / 同场景闸 / 到达门 / 防刷屏 **全部由它统一把守**；
 *     本文件**再判一次任何一条闸**都是"同一语义两处实现"（`会典 85 形态①`）。
 *
 * ★★逐条独立（**一条坏不许拖垮其余**）
 *   · 她的决断可能一次给多条 ⇒ 某条因"未开闸/无信物/同场景/防刷屏"被拒时，
 *     **其余仍须发出**；每条的结果**逐条回传**（便于 AI 接线侧审计）。
 *
 * ★可审计性（★`source:'ai'`）
 *   · 本口落的传音**一律** `source:'ai'` ⇒ 与作者口（`'author'`）**可区分**
 *     —— ★这是回答"这条到底是不是**她的意思**"的唯一凭据。
 *
 * ★留痕（本仓纪律：拒绝必留痕）
 *   · 成功：`传音-发出-成功`（含来源=ai、信道、字符数）
 *   · 失败：服务层**已各自留痕**（8 个拒绝分支全出针）⇒ 本文件**只补一条汇总针**
 *     `传音-决断`（避免同一件事打两遍针）
 * ═══════════════════════════════════════════════════════════════════════════════
 */

'use strict';

const MessageBead = require('./messageBeadService');

/** 留痕（★失败静默 —— 埋点永不成为故障源） */
function _probe(point, msg) {
  try {
    const { probe } = require('../utils/probeLogger');
    if (typeof probe === 'function') probe(point, msg);
  } catch (_) { /* 静默 */ }
}

/**
 * 执行一批"她要说的话"
 *
 * @param {Object} p
 * @param {String} p.gameId · p.saveId · p.characterId
 * @param {Object} p.gameTime   - 缺省时辰（每条可用 `item.gameTime` 覆盖）
 * @param {String} [p.fromSceneId] - 她所在场景（`trace`/留痕信道需要）
 * @param {String} [p.threadId] - 会话线（缺省由服务层给）
 * @param {String} [p.experienceLayer] - ★`plot`|`life`（**由决断形状判**·`decisionAutoWire.resolveExperienceLayer`）。
 *       本层**只下传、不重判**（一事一口）；缺省 ⇒ 服务层不写该 metadata 键。
 * @param {Array}  p.sends      - `[{ content, channel?, kind?, payload?, gameTime? }]`
 * @returns {Promise<{results:Array, sent:Number, failed:Number}>}
 *          `results[i]` = `{ ok:true, entryId, channel, arriveAtChen }`
 *                    或 `{ ok:false, code }`（★服务层的原始 code 透传，不翻译、不吞）
 */
async function executeSends({ gameId, saveId, characterId, gameTime, fromSceneId, threadId, experienceLayer, sends } = {}) {
  const list = Array.isArray(sends) ? sends : [];
  const results = [];

  // ★★P-3b（2026-12-12 雷定音）：**background 档不发主动传音**（回应/回话不受影响）。
  if (list.length && await require('./importanceTier').isBackground(characterId)) {
    try { require('../utils/probeLogger').probe('分层-跳过', `面=主动传音 角色=${characterId} 条数=${list.length} 档=background`); } catch (_) { /* 埋点静默 */ }
    return { skipped: 'background-tier', sent: 0, results: list.map(() => ({ ok: false, code: 'background-tier' })) };
  }

  for (const item of list) {
    const content = String(item?.content || '').trim();
    if (!content) {
      results.push({ ok: false, code: 'empty-content' });
      continue;
    }
    // ★每条可带自己的时辰（她一天里说的几句话本就该**错开**；也据此天然避开防刷屏）
    const gt = item.gameTime || gameTime;

    let res;
    try {
      res = await MessageBead.sendMessage({
        gameId, saveId, fromCharacterId: characterId,
        content,
        gameTime: gt,
        channel: item.channel,                 // ★缺省由服务层取 DEFAULT_CHANNEL（不在本层兜底）
        kind: item.kind,
        payload: item.payload,
        threadId,
        fromSceneId,
        // ★★TD-20261125-GUANWAI-G1C3（闲聊分层）：经验层**原样下传**给唯一写口落 `metadata.experienceLayer`。
        experienceLayer,
        // ★★来源 = `ai`（★本口存在的意义：让"她的意思"可审计）
        source: 'ai'
      });
    } catch (e) {
      // ★编程错误不许静默吞（本仓 P1-1 同族）：出声 + 如实回传
      _probe('传音-决断', `执行异常 角色=${characterId} 信道=${item.channel || '-'} 因=${e.message}`);
      results.push({ ok: false, code: 'executor-error', error: e.message });
      continue;
    }

    if (res && res.ok) {
      // ★成功针：来源可辨（本条即"她的意思"落到库里的证据）
      _probe('传音-发出-成功', `来源=ai 角色=${characterId} 信道=${res.channel || item.channel || '-'} `
        + `到达辰=${res.arriveAtChen} 字数=${content.length}`);
      // ★★TD-20261126-MULTIACTOR-PROBE（批0 · F-49）· `位置-声明对账`：**只观测，不解析文案、不阻断**
      //   一行结构化快照（权威位置=既有 `fromSceneId` 入参；回信珠 entryId/到达辰 = 写口返回值）；
      //   决策 `changes.location` / 同辰位移计划 / 终态在途数首版 null（零耦合，离线按角色+时间 join）。
      //   开关关 ⇒ `enabled()` 假 ⇒ 本块不执行（零查询零写盘）；失败静默。
      try {
        const MultiActorObserver = require('./multiActorObserver');
        if (MultiActorObserver.enabled()) {
          MultiActorObserver.recordPositionStatement({
            saveId,
            characterId,
            entryId: res.entryId,
            fromSceneId,
            content,
            arriveAtChen: res.arriveAtChen,
            gameTime: gt
          });
        }
      } catch (_) { /* 观测静默：探针不是业务 */ }
      results.push({
        ok: true, entryId: res.entryId, channel: res.channel,
        arriveAtChen: res.arriveAtChen
      });
    } else {
      // ★失败如实透传服务层的 `code`（拒绝已在服务层留痕 ⇒ 此处不重复打针）
      results.push({ ok: false, code: (res && res.code) || 'unknown' });
    }
  }

  const sent = results.filter((r) => r.ok).length;
  const failed = results.length - sent;
  // ★汇总针（一条针说清"这批说了几句话、成了几条"）—— 便于 field-test 一眼看出
  if (list.length) {
    _probe('传音-决断', `批次 角色=${characterId} 共=${list.length} 成=${sent} 败=${failed} `
      + `明细=${JSON.stringify(results.map((r) => (r.ok ? 'ok' : r.code)))}`);
  }
  return { results, sent, failed };
}

module.exports = { executeSends };
