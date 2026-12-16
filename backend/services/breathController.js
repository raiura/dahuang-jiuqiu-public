const Logger = require('../utils/logger');
// ★2026-09-24：`sceneTopologyService` 的 require 已删 —— `calculateComplexity` 改判为结构判据后，
//   本文件**再无任何地图/拓扑调用**（原唯一用处是那行缺 await 的 `getEdge`，见该函数内「原值留痕」）。
//   保留死 require 会误导后继读者以为本模块依赖地图（同族：`TD-TERRITORY-WBSOLO` 登记过的 C20 死 require）。
const SceneNameResolver = require('./sceneNameResolver');
// TD-20260915-MOVEMENT-PHASE 案C：phase 词表单源化——一律引用 constants/beadExpansion 基座，禁止字面量
const { MOVEMENT_PHASE } = require('../constants/beadExpansion');

/**
 * ★TD-20261019-MOVEFLOW-NARRATIVE P2 · 相位的中文标签（**只给 prompt 用**）
 *
 * 做了什么：把 `MOVEMENT_PHASE` 的五个词表值映射成模型读得懂的相位名。
 * 为什么需要：prompt 里出现 `journey`/`arrival` 这种英文枚举，会把模型带出中文叙事语境
 *   （同族病：`currentWeather='RAIN'` 直接进 prompt）。
 * ★为什么不把中文写进 `constants/beadExpansion` 的词表：那张表是**珠子字段值**的权威
 *   （`segments[].phase` 落库就是 `journey` 这些值），给它加中文会动契约面；
 *   这里只是"呈现层的一次翻译"，住在呈现层（本文件）。
 * ★为什么用 `Object.freeze` 且键从 `MOVEMENT_PHASE` 取：键名写错会当场变成 `undefined`
 *   （`SEGMENT_PHASE_LABEL[phase] || JOURNEY` 会掩盖它），故下面用**词表值**做键、不抄字符串。
 */
const SEGMENT_PHASE_LABEL = Object.freeze({
  [MOVEMENT_PHASE.DEPARTURE]: '启程',
  [MOVEMENT_PHASE.JOURNEY]: '路途',
  [MOVEMENT_PHASE.ARRIVAL]: '抵达',
  [MOVEMENT_PHASE.MUTATION]: '突变'
  // ★C-5 乙（雷 2026-10-23）：原 `[MOVEMENT_PHASE.REDIRECT]: '改道'` 已退役。
  //   恢复方式（反向补丁）见 docs/世录/施工令/TD-20261023-REDIRECT-RETIRE_改道相位退役登记.md §四
});

/**
 * ★TD-20261019-MOVEFLOW-NARRATIVE P2（乙-2）· 「走到几成」的中文数字表。
 *
 * 做了什么：`computeProgress()` 把 0.1~1.0 的进度折成「一成…十成」。
 * 为什么不用 `(x*10).toFixed(0) + '成'`：prompt 是**中文散文语境**，出现阿拉伯数字
 *   「已行8成」会把模型往"数值/面板"语体带（同族病：`currentWeather='RAIN'` 直接进 prompt）。
 * ★为什么表长 11（含空串）而不做负数/越界保护分支：下标由 `computeProgress` 先钳在 1..10，
 *   这里只负责"对号入座"——把钳位写在**一处**（生产者），消费端不再各钳一遍。
 */
const PROGRESS_CN_NUM = Object.freeze(['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']);

/**
 * ★TD-20261019-MOVEFLOW-NARRATIVE P2（补丁·问题#2）· "已逾估算"的唯一文案。
 *
 * 做什么：当玩家的**实际息号**超过 `maxBreaths`（那只是 `calculateDynamicBreath` 的**预估**，
 *   不是天花板）时，`positionText` 一律用这一句，而不是继续写"已行十成"。
 * 为什么不能继续写"十成"：第 6 息仍写"已行十成"、分母又还是 5 ⇒ 玩家看到 `6/5 · 十成`，
 *   是**自相矛盾**的真机读数（施工令 §22.2-2）。"十成"只有在"息号 ≤ 预估"时才诚实。
 * ★为什么不改成"分母 9"：见 `computeProgress()` 的 `extendable` 注释（成数会倒退）。
 * ★为什么文案放常量而不内联：它是**一个口径**（prompt 与回包同一句），
 *   将来雷要改说法只改这一行（同族：`SEGMENT_PHASE_LABEL` 单点）。
 */
const PROGRESS_BEYOND_ESTIMATE = '已逾估算';

/**
 * ★**惰性**取移动叙事的常量块（`movementNarrative.MOVEFLOW_AI`）。
 *
 * 为什么惰性：`movementNarrative` 会用 `{system,user}` 去调 AI，而 prompt 的**字数上限**
 *   必须与它的截断上限同源（否则 system 说 220、截断按 300）。让本文件反向依赖它会形成
 *   "呈现层 → AI 层"的静态环风险（`movementNarrative` 现在不 require 本文件，但将来可能）；
 *   惰性 require 把这条边延到**调用时**，加载次序不再耦合。
 * ★为什么不在本文件写一份默认值兜底并`||`合并：那就是第二个来源（同值不同源）。
 *   这里只在 `require` 失败时整体退回"全开 + 220 字"——那是**故障态**，不是第二权威。
 */
function _aiCfg() {
  try {
    return require('./movementNarrative').MOVEFLOW_AI;
  } catch (_) {
    return null;
  }
}

/**
 * BreathController - 息数计算 + 渐近收束 Prompt 注入
 * 职责：
 *   - 计算动态息数（事后识别方案 B）
 *   - 管理渐近收束三级 Prompt（7/8/9 息）
 *   - 提供息数叙事模板（按 phase 选择）
 *
 * 息数体系（离散四级）：
 *   - 凝缩态：1 息（同区域移动，无爻变激活）
 *   - 流动态·轻：3-5 息（1 次爻变 + 简单叙事）
 *   - 流动态·重：5-7 息（多次爻变 + 复杂转折）
 *   - 变爻态·极：7-9 息（突发事件 + 情感高潮，9 为阳极强制上限）
 */
class BreathController {

  /**
   * 动态息数计算（事后识别方案 B）
   * AI 自由生成叙事，系统每息检测是否触发爻变，触发则追加息数
   * 上界封顶：9（阳极）
   * 下界保底：1（凝缩态）
   *
   * @param {Object} params - { baseBreaths, yaoTriggerCount, complexityBonus }
   * @returns {Object} { maxBreaths, minBreaths, baseBreaths, yaoTriggerCount, complexityBonus }
   */
  static calculateDynamicBreath({ baseBreaths = 3, yaoTriggerCount = 0, complexityBonus = 0 }) {
    const calculatedMax = baseBreaths + yaoTriggerCount * 2 + complexityBonus;
    return {
      maxBreaths: Math.min(calculatedMax, 9),  // 阳极封顶
      minBreaths: Math.max(calculatedMax, 1),  // 保底
      baseBreaths,
      yaoTriggerCount,
      complexityBonus
    };
  }

  /**
   * 计算象态类型（condensed/flow/yao）
   *
   * @param {Object} params - { maxBreaths }
   * @returns {Object} { type: 'condensed'|'flow'|'yao', reason: String }
   */
  static determineBreathType({ maxBreaths }) {
    if (maxBreaths <= 1) {
      return { type: 'condensed', reason: '凝缩态' };
    }
    if (maxBreaths <= 5) {
      return { type: 'flow', reason: '流动态·轻' };
    }
    if (maxBreaths <= 7) {
      return { type: 'flow', reason: '流动态·重' };
    }
    return { type: 'yao', reason: '变爻态·极' };
  }

  /**
   * 复杂度评分
   * complexityBonus = 参与角色数 × 1 + 场景跨度（同区域=0 / 跨区域=1 / 跨地域=2）
   *
   * @param {Object} params - { entities, fromScene, toScene }
   * @returns {Number} complexityBonus
   */
  // ★★TD-20261116-SM8（雷裁·WATCH-20261116-SM67 面③）：跨区域判据补「调用点预解析注入」——
  //   `parentOf`（前缀去尾段）对两树错位的 14 档是假话（注释「去尾段即 parentRef」不成立）：
  //   听雪庐→坊市（去尾段皆 `…/luoxing` ⇒ span=0·但意图父 luoxing vs qingqiu ⇒ 应=1）等 68 条边
  //   失配（全少算 1·星落镇↔剑宗内 16 边今日活跃真实被咬）。修法（不异步化·不动单测同步形）：
  //   调用点预解析 parentRef 注入（fromParent/toParent）·本函数优先用注入值判真·缺失时回落前缀。
  static calculateComplexity({ entities = [], fromScene, toScene, gameId = null, fromParent = null, toParent = null }) {
    const entityCount = entities.length;

    let span = 0;
    if (fromScene && toScene) {
      const fromRegion = fromScene.split('/')[0];
      const toRegion = toScene.split('/')[0];
      if (fromRegion !== toRegion) {
        span = 2;  // 跨地域
      } else {
        // ★★2026-09-24 主会话改判（**原实现见下方「原值留痕」**）——
        //   · 为什么改：雷 2026-09-24 定音「**移动辰珠的内部的息是对移动辰珠的展开，和去一个新的场景
        //     消耗几辰，其实没有直接的联系。我之所以用息不用刻就是这个原因。息代表了事件和交互的节律，
        //     而不是时间的流式，一息可长也可短。**」
        //     ⇒ ★**「息」与「辰」是两套语汇**（`元册 24/25/26` 定音：辰珠内部相位单位统一用「息」，
        //       「刻不在皇极经世中」；对话珠/移动珠/战斗珠**三珠同构**）⇒ **不该用「辰」给「息」定档**。
        //   · 改法：按**结构**判「跨区域」—— 同丘、但父级不同（= 不同镇）即跨区域。
        //     结构依据：`sceneId` 是 `/` 分隔路径，**去掉尾段即 parentRef**
        //     （`models/scene.js` 的 pre-save 同法：`parts.slice(0, -1).join('/')`），本处不查库、不查地图。
        //   · ★副产（两条）：① `getEdge` 这次调用与它的**缺 `await`** 缺陷
        //     （`MASTER-20260922-SCENE-DISTANCE §九-D-1` 已登记）**整段消失**；
        //     ② 本判据**不依赖地图 `timeCost` 数据** ⇒ **不被该渠 P2 填数阻塞**。
        //   · ★历史来源：`TRACK-2026-0710-SCENE-MAP-REFEATURE:157` 逐字「**同镇内移动耗时固定 1 辰
        //     （由 movementDetector 凝缩态实现）**」⇒ 「同镇内恒 1」是 2026-07-10 老线的设计；
        //     原实现那行 `timeCost > 1` 是它搬家时留下的**孤儿代理**。
        //   · 口径不变：仍是 `同区域=0 / 跨区域=1 / 跨地域=2`（只换判据，不换档位语义）。
        const parentOf = (p) => String(p).split('/').filter(Boolean).slice(0, -1).join('/');
        // ★SM-8（TD-20261116-SM8）：优先用调用点注入的 parentRef（权威树·治错位档「前缀去尾段」假话）·
        //   缺失时回落前缀（既有形态保底——`parentOf` 对两树一致的场景与错位档的前缀父重合时仍对）。
        const fromP = fromParent || parentOf(fromScene);
        const toP = toParent || parentOf(toScene);
        if (fromP !== toP) {
          span = 1;  // 跨区域（同丘不同镇）
        }
        // ★原值留痕（判例 ④-22·原实现如下，不再执行）：
        //   // 检查 edge timeCost
        //   try {
        //     // 登记留观：缺 await 旧缺陷，TD-WB-SOLO W2·待后续批
        //     const edge = SceneTopologyService.getEdge(fromScene, toScene, gameId);
        //     if (edge && edge.timeCost > 1) { span = 1; }   // ★缺 await ⇒ edge 是 Promise ⇒ 恒假
        //   } catch (e) { /* 忽略同步错误 */ }
      }
    }

    return entityCount + span;
  }

  /**
   * 渐近收束 Prompt 注入（三级 + ★G2 预抵达）
   * 第7息："风渐收，路渐平，叙事焦距开始收缩。"
   * 第8息："新场域的轮廓已在水墨横轴尽头显影，准备锚定初印象。"
   * 第9息："阳极。此辰之象已成，落子。"
   * ★G2（2026-10-20）：`当前息 === planned - 1` 时为「下一拍即抵达」预收束
   *   （5 息路线 = 第 4 息；与既有 7/8/9 三级**合并**，不改旧三级语义）。
   *
   * @param {Number} currentBreath - 当前息数（1-based）
   * @param {Number} maxBreaths - 本珠估算总息数（planned）
   * @returns {Object|null} { level, text, instruction } 或 null
   */
  static getContractionPrompt(currentBreath, maxBreaths) {
    const cur = Math.max(0, Number(currentBreath) || 0);
    const planned = Math.max(1, Number(maxBreaths) || 1);
    let base = null;
    if (cur === 7) {
      base = {
        level: 'warning',
        text: '风渐收，路渐平，叙事焦距开始收缩。',
        instruction: 'AI开始闭合叙事线，不引入新冲突'
      };
    } else if (cur === 8) {
      base = {
        level: 'focus',
        text: '新场域的轮廓已在水墨横轴尽头显影，准备锚定初印象。',
        instruction: '聚焦新场域的第一印象描写'
      };
    } else if (cur === 9) {
      base = {
        level: 'terminal',
        text: '阳极。此辰之象已成，落子。',
        instruction: '强制终止移动，不引入任何新元素，完成抵达描写'
      };
    }

    // ★★G2 · A（2026-10-20 · ARRIVAL-SEAL 令）：**下一拍即抵达**的收束引导。
    //   病：旧表只认 7/8/9 息（为 9 息硬顶写死）⇒ 5 息路线的第 4 息**没有"这是最后一拍"**的引导，
    //   第 4 息还在写"路上"，第 5 息（庄到达审计）才 abrupt 落定 → 玩家看不到"到了"的过程。
    //   落法：只在**生成点**（偶数息）且 `当前息 === planned - 1` 时注入。
    //   · planned=5 ⇒ 第 4 息；planned=7 ⇒ 第 6 息；planned=9 ⇒ 第 8 息（与既有 focus 合并）；
    //   · planned=3 ⇒ 第 2 息；planned=1 ⇒ 无生成点，不触发。
    //   ★为什么与 7/8/9 合并而不是替换：9 息路线既有三级收束（7 warning / 8 focus / 9 terminal）
    //     有既有语义与测试钉着；G2 只在"下一拍抵达"这一条上**增补**一句，不改旧三级。
    const preArrival = cur >= 2 && cur % 2 === 0 && cur === planned - 1;
    if (preArrival) {
      const pre = {
        level: 'pre_arrival',
        text: '下一拍即抵达目的地。',
        instruction: '把这一息收束到目的地的门前：收路上描写、让视线望见目的地，不引入新冲突/新场景'
      };
      if (base) {
        return {
          level: base.level,
          text: `${base.text} ${pre.text}`,
          instruction: `${base.instruction}；${pre.instruction}`
        };
      }
      return pre;
    }

    return base;  // 1-6 息不注入收束 Prompt
  }

  /**
   * 息数叙事模板（按 phase 选择）
   *
   * @param {String} phase - MOVEMENT_PHASE 五相之一（constants/beadExpansion.js）
   * @param {Object} params - { breathIndex, totalBreaths, fromScene, toScene }
   * @returns {String} 模板文本
   */
  static getPhaseTemplate(phase, { breathIndex, totalBreaths, fromScene, toScene, gameId = null }) {
    // GW-013 工序4：展示名走 SceneNameResolver 同步缓存（拼音永不进文案）。
    // ★TD-20261018-MOVESTATE（P3 反核订正·2026-10-18）：本行原写「冷缓存回退『此处/彼处』」—— **错**。
    //   · 真正的冷缓存/未命中回退是 `SceneNameResolver.FALLBACK = '某处'`（sceneNameResolver.js:14）；
    //   · 下方 `'此处'/'彼处'` 只在 **入参为空**（`fromScene`/`toScene` 未给）时才出现，与缓存温度无关；
    //   · ★另有一条**命名空间错配**（P3 实证）：`resolveSync(gameId||'_any', sceneId)` 的 key 是
    //     `<gameId|_any>|<sceneId>`，而 `warm()` 只暖 `<gameId>|<sceneId>`；全仓无 `warm(null,…)`
    //     ⇒ **传 `gameId=null` 的调用方常态拿到「某处」**（`recordMovementFlow` 即此形态·生产 0 调用）。
    //     ⇒ 冷缓存是次要的，**命名空间错配才是主因**。
    const fromName = fromScene ? SceneNameResolver.resolveSync(gameId, fromScene) : '此处';
    const toName = toScene ? SceneNameResolver.resolveSync(gameId, toScene) : '彼处';

    const templates = {
      [MOVEMENT_PHASE.DEPARTURE]: [
        `你从${fromName}出发，踏上前往${toName}的旅途。`,
        `${fromName}的灯火在身后渐远，前路隐于薄雾之中。`,
        `辞别${fromName}，向着${toName}的方向行去。`
      ],
      [MOVEMENT_PHASE.JOURNEY]: [
        `途经{scene}，{observation}。`,
        `{scene}的轮廓在道旁一掠而过，似有若无。`,
        `行路间，{observation}。`
      ],
      [MOVEMENT_PHASE.ARRIVAL]: [
        `终于抵达${toName}，{arrival_sensation}。`,
        `${toName}的轮廓在前方显影，象的落点已至。`,
        `一步踏入${toName}，{arrival_sensation}。`
      ],
      [MOVEMENT_PHASE.MUTATION]: [
        `行至此处，爻象忽变——{mutation_event}。`,
        `一股{force}自{direction}袭来，旅途的象态为之扭转。`,
        `前方异象突生，{mutation_event}。`
      ]
      // ★C-5 乙（雷 2026-10-23）：原 `[MOVEMENT_PHASE.REDIRECT]: [...]` 两条改道模板已退役。
      //   原文照引与反向补丁见 TD-20261023-REDIRECT-RETIRE 退役登记档 §三/§四。
    };

    const phaseTemplates = templates[phase] || templates[MOVEMENT_PHASE.JOURNEY];
    // 根据 breathIndex 选择模板：第1息用第1个，第2息用第2个，循环
    const index = (breathIndex - 1) % phaseTemplates.length;
    return this._fillTemplateSlots(phaseTemplates[index], { toName });
  }

  /**
   * ★TD-20261018-MOVESTATE 任务1（P2）：兜底模板的槽位就地填充。
   *
   * 为什么必须在这里填：本函数产出的 `text` 会**三路原样外流**——
   *   ① 落进 `movementMeta.segments[].text` 与 `bead.flesh`（真库 46 颗里已见字面量 `{scene}`）；
   *   ② `MovementBeadService.formatMovementBeadContent` 原样拼进【移动辰珠】Prompt 段；
   *   ③ 观测台/地图窗口读同一串字面量。
   * 而全仓对 `{scene}` / `{observation}` / `{arrival_sensation}` 等**没有任何下游渲染器**
   * （改动前实查：backend 里针对这几个单花括号占位符的 `replace` 替换点为 **0**；
   * 唯一像的 `sceneObjectCatastrophe.js:40` 只替换它自己的 `{name}`/`{element}`，
   * 与本模板无关）⇒ 它们不是"等 AI 填"，
   * 是**模板兜底分支忘了填**：有 `generateFn`（AI 真生成）时根本走不到本函数，走到本函数时
   * 已经没有后续渲染阶段可等。⇒ 兜底文案可以平淡，但**绝不能把 `{...}` 写进珠子**。
   *
   * 槽位语义：`{scene}` 用**目的地展示名**——路径上没有"中途场景"数据可比，而
   * `SceneNameResolver.resolveSync` 已在本函数上方 warm 过（拼音永不进文案）；
   * 其余观测类槽位（observation/arrival_sensation/mutation_event/force/direction/reason）
   * 是 AI 才写得出的细节，兜底只给中性短语，保"可读"不保"文学性"。
   *
   * ★未知槽位**不静默吞掉**（保留字面量）：将来模板新增占位符时，
   *   锚 `movement-state-derive.test.js` 的"全相位扫描不得含 `{`"会**当场变红**，
   *   而不是悄悄产出空串/漏字。
   */
  static _fillTemplateSlots(template, { toName }) {
    const fills = {
      scene: toName,
      observation: '沿途风物无心细看',
      arrival_sensation: '风物扑面而来',
      mutation_event: '前路气息骤改',
      force: '异气',
      direction: '侧方',
      reason: '道路不通'
    };
    return template.replace(/\{(\w+)\}/g, (raw, key) => (
      Object.prototype.hasOwnProperty.call(fills, key) ? fills[key] : raw
    ));
  }

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 · 单段叙事的 **user 段**（原有"现串"，本批只修病、不换骨架）
   *
   * 做了什么：把"这一息在故事里的位置 + 相位要求 + 上下文 + 收束指令"写成一段 user 文本。
   * 为什么保留这个函数名与"返回字符串"的形状：`movementBeadEngine.recordMovementFlow:1557`
   *   仍在调它（**死路**·生产 0 调用，本令 §六「不动」）——删名/改返回值会顺手咬到它。
   *   ★生成点（生产活路）走的是 `buildSegmentMessages()`（system/user 分层），本函数只是它的 user 半段。
   *
   * ★★本批修的两条病（P1 普查 C 表）：
   *   ① **`fromScene/toScene` 是 sceneId 原文**（生产值形如
   *      `dahuang/jiuqiu/qingqiu/luoxing/fangshi/chasi`，会原样进 prompt ⇒ AI 读到一串拼音路径，
   *      "展示名自由"铁律（GW-013）在 prompt 层被绕过了）。改为**展示名**；
   *   ② **`entities`/`edge` 收而不用**（零引用 ⇒ "注释与实现不符"）：
   *      · `entities` **补实现**：只取姓名进 prompt（id/拼音永不进，同「展示名自由」）；
   *      · `edge` **删形参**：P1 实测全模板 **571 条边 `transitionText` 非空 0 条** ⇒
   *        传进来也只能拼出空串（"收了不用的形参"是谎）。★将来边描写落库时，
   *        在 `buildSegmentPromptContext` 这**一处**加回即可，**不必改本函数签名**。
   *
   * ★为什么展示名走 `sceneCtx`（而不是 `SceneNameResolver.resolveSync(gameId, sceneId)`）：
   *   见 `:160-163` 自陈的**命名空间错配**——`resolveSync` 的 key 是 `<gameId|_any>|<sceneId>`，
   *   而生产里 `warm()` 只暖 `<gameId>|<sceneId>`，全仓无 `warm(null,…)`
   *   ⇒ 传空 gameId 的调用方常态拿到「某处」。本函数是**同步**的，没法自己 warm，
   *   所以让上游（`movementNarrative.buildSceneContext`，异步）把名字解析好放进 `sceneCtx`。
   *   `resolveSync` 只作**最后兜底**（有 gameId 时至少命中同一命名空间的缓存）。
   *
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 乙-2 追加三个**可选**入参（`history/progress`）：
   *   本函数是**唯一装配点**的下半段，`[前文]`/`[此刻]` 两段只能从这里进 prompt；
   *   缺省（旧调用方/单测只给旧参数）⇒ 两段**整段不出现**，输出与改前逐字相同。
   *
   * ★乙-3 再追加一个可选入参 `playerInput`：
   *   · 它是**本息（正在生成的这一息）要回应的玩家原话**，不是上一息的历史；
   *   · 缺省/空 ⇒ `[玩家]` 段整段不出现（"沉默=继续"）；
   *   · 只透传给 `buildSegmentPromptContext`（上下文唯一插入点），本函数不自己拼。
   *
   * @param {Object} params
   * @param {Array}  [params.history]  前面各息 `[{breathIndex, text}]`（供 `[前文]`）
   * @param {Object} [params.progress] `computeProgress()` 的产物（供 `[此刻]` 的"走到几成"）
   * @param {String|null} [params.playerInput] 玩家本息原话（供 `[玩家]`；空 ⇒ 段不出现）
   * @returns {String} user 段文本
   */
  static generateSegmentPrompt({ breathIndex, totalBreaths, fromScene, toScene,
                                  pathHexagram, entities, phase,
                                  gameId = null, sceneCtx = null, residualQi = null,
                                  history = [], progress = null, playerInput = null }) {
    const contraction = this.getContractionPrompt(breathIndex, totalBreaths);
    // ★展示名优先取上游解析好的（异步·命名空间正确）；缺失才退回同步缓存（可能是「某处」）
    const fromName = (sceneCtx && sceneCtx.fromName)
      || (fromScene ? SceneNameResolver.resolveSync(gameId, fromScene) : '此处');
    const toName = (sceneCtx && sceneCtx.toName)
      || (toScene ? SceneNameResolver.resolveSync(gameId, toScene) : '彼处');
    const phaseLabel = SEGMENT_PHASE_LABEL[phase] || SEGMENT_PHASE_LABEL[MOVEMENT_PHASE.JOURNEY];
    // ★「第 N/M 息（相位）」是**给模型的节律锚**，不是给玩家看的文案
    //   （模型复述它由 movementNarrative._normalizeNarrative 机械剥掉）
    // ★P2 补丁（问题#2）：越过预估后分母用 `progress.total`（= 实际息号），不再写 `9/5`
    //   —— prompt 里同样不许自相矛盾（模型会把"第 9/5 息"这种假读数写进正文）。
    //   ★只认 `beyondEstimate` 这一格：没给 progress / 未越界的旧调用方**逐字不变**。
    const displayedTotal = (progress && progress.beyondEstimate && Number.isFinite(Number(progress.total)))
      ? Number(progress.total)
      : totalBreaths;
    const base = `第 ${breathIndex}/${displayedTotal} 息（${phaseLabel}）。从「${fromName}」前往「${toName}」，路径卦象「${pathHexagram || '未明'}」。`;

    let phaseHint = '';
    if (phase === MOVEMENT_PHASE.DEPARTURE) phaseHint = '描写启程动机与初始场域印象。';
    else if (phase === MOVEMENT_PHASE.ARRIVAL) phaseHint = '描写抵达新场域的第一印象与落定感。';
    else if (phase === MOVEMENT_PHASE.MUTATION) phaseHint = '描写途中突变与爻变触发。';
    // ★C-5 乙（雷 2026-10-23）：原 `else if (phase === MOVEMENT_PHASE.REDIRECT) phaseHint = '描写改道原因与新路径。';` 已退役
    else phaseHint = '描写路途中的观察、对话或心理活动。';

    // ★★上下文**唯一插入点**（纪律 5：将来加"路径边描写/时辰氛围"只改 buildSegmentPromptContext）
    // ★乙-2：`breathIndex/totalBreaths/phase/progress/history` 也一并下传 —— 它们不是"新的一段数据源"，
    //   而是"这一段 prompt 本来就有的参数"，只是原先没往这个钩子里递（`[此刻]` 要用它们）。
    const contextText = this.buildSegmentPromptContext({
      sceneCtx, residualQi, entities, history, progress, breathIndex, totalBreaths, phase,
      // ★乙-3：玩家本息原话也走**同一个**钩子（纪律 5：上下文只有一处可插入）
      playerInput
    });

    const contractionText = contraction ? `\n[收束指令] ${contraction.text} ${contraction.instruction}` : '';

    return `${base}${phaseHint}${contextText}${contractionText}`;
  }

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 · prompt **system 段**（世界观 + 输出约束）
   *
   * 做了什么：把"世界观/视角/输出约束"从 user 段里**分出来**，走 system 角色。
   * 为什么：模型对 system 的服从度高于 user（同一段话放 system 里，"只写一段/不解释"
   *   这类约束的违约率明显低）；`modelProvider.js:111` 是**唯一**支持 `{system,user}` 的一层
   *   ⇒ 结构化 prompt 能一路直达到请求体，不需要任何一层再"拆字符串"。
   * ★为什么约束文本与字数上限都来自 `movementNarrative.MOVEFLOW_AI`（惰性 require）：
   *   上限**只许有一个来源**——若这里再写一个 `220`，雷改 `MAX_CHARS` 时会出现
   *   "system 说 220、截断按 300"的两处漂移（本仓"同值不同源"的病，见 `AI_BOOST_TOKENS` 注释）。
   *   ★被放弃的方案：在 `breathController` 里另立一份 prompt 常量 —— 那等于 prompt 有两处权威。
   * ★被放弃的方案②：把世界观塞进 user 串开头 —— 那就回到"一段糊"，AI 会把参数和设定一起复述。
   */
  static buildSegmentSystemPrompt() {
    const cfg = _aiCfg();
    // ★取不到常量块（= `movementNarrative` 加载失败）⇒ 返回**空 system**
    //   （退化成"只有 user 段"的旧形态：还能生成，只是少了输出约束）。
    //   ★这里**故意不写一份默认 prompt 兜底**：那会成为"世界观"的第二个来源，
    //     将来改了口吻却有一份藏在呈现层生效（本仓"同值不同源"的病，见 `AI_BOOST_TOKENS`）。
    if (!cfg) return '';
    return String(cfg.SYSTEM_PROMPT || '').replace(/\{MAX_CHARS\}/g, String(cfg.MAX_CHARS));
  }

  /**
   * ★★TD-20261019-MOVEFLOW-NARRATIVE P2 · 上下文**单点钩子**（纪律 5）
   *
   * 做了什么：把"能拿到的上下文"拼成若干 `[段] 内容` 行；拿不到的段**整段不出现**
   *   （而不是写 `[天象] 未知` —— 空值一律静默会掩盖"取数失败"，但写"未知"也是在
   *   教 AI 编；这里的选择是**不提供这一格**，并让 `sceneCtx.missing` 在数据侧留痕）。
   *
   * 七段（各有独立开关 `MOVEFLOW_AI.CONTEXT_INCLUDE_*`，默认全开）：
   *   ★`[此刻]` **乙-2 新增**：第 N/M 息 + 相位 + **走到几成**（+ 全程长度）——
   *           这是"消息珠每轮都知道聊到哪儿了"的移动珠对应物（施工令 §16.3）。
   *   `[场景]` 起点/终点的展示名 + description（P1 实测：93 个场景里 88 个有描写，均 46.5 字）
   *   `[天象]` 天气（`worldState.weather` 优先，"雨"这种中文）· 天象层（`celestial.layers.day`）
   *   `[同行]` 同行角色**姓名**（不发 id/拼音）
   *   ★`[前文]` **乙-2 新增**：前面各息的正文，逐息一行 `第N息：…`，后随一句
   *           `[前文约束] 前文仅供衔接，勿复述。` —— 这是"对话珠靠历史注入所以不重复"的
   *           移动珠对应物（施工令 §十六/§17.5；范式来源 `dialoguePromptBuilder:1483` 的
   *           `--- 第 N 轮 ---`）。
   *   `[余气]` `residualQi` 的**投影**（张力/五行气/是否已见爻变）——
   *           ★这是 `元册 27`「息间余气传递律」的闭环：AI 写了上一息 ⇒ 规则把它投影成余气
   *           ⇒ 喂回下一息。
   *   ★`[玩家]` **乙-3 新增**：玩家**这一息**说了/做了什么（原话）；无则**整段不出现**。
   *           范式 = 对话珠 `【用户输入】`（`dialoguePromptBuilder:702-705`）。
   *           ★它**不是** `[前文]` 的一部分：见下方 ⑦ 的三层注释（含"为什么不并进前文"）。
   *
   * ★★**乙-2 推翻了一条旧口径（必改注释·施工令 §17.6）**：
   *   本条原文写「**原文不回传**（"不传原文，只传余气"），否则两息会互相抄袭」。
   *   ⇒ **本批正是要推翻它**：2026-10-19 实测（探针）息 2 的 prompt ≈445 与息 4 的 prompt ≈445
   *   **几乎同长**，输入相同 ⇒ 输出雷同（息 2/息 4 同头）。**不回传前文恰恰是重复的成因**，
   *   不是它的解药。⇒ 现在的口径是：**必须回传前文，否则两息会重复**；
   *   而"互相抄袭"由 `[前文约束]`（勿复述）与系统提示词的输出约束共同抑制，
   *   不是靠"藏起前文"来假装。
   *   ★被放弃的方案：只回传"上一息"一段（省 token、也像"衔接"）——
   *   实测的重复是**隔息同头**（息 2 与息 4 之间隔着一个安检息），只给上一息等于把
   *   造成重复的那一段藏起来，正好无效。
   *   ★为什么另立 `HISTORY_MODE='narrative'` 开关（默认 `all`）：`施工令 §17.5` 的原话是
   *   "各息正文"，而奇数息是**规则安检文案**（"三息·验象：本命当位"），它进 `[前文]` 可能
   *   把模型带成"写元信息"的语体。**这一点只能靠实测判断**（§十一 感受回填）⇒
   *   本批不押注：默认按令的原文走 `all`，实测觉得被带偏就**只改 env**
   *   （`MOVEFLOW_AI_HISTORY_MODE=narrative` ⇒ 只喂偶数息/生成点），不必改代码。
   *
   * ★为什么不在这里直接读库/读存档：本函数是**纯函数**（同一入参同一输出）。
   *   数据获取全部在 `movementNarrative.buildSceneContext`（异步、可缓存、可单独锚）——
   *   "取数"与"拼装"分开，才谈得上"只改一处"（纪律 5）。
   *   ★`totalTimeCost`（路线全长）也**不在这里取**：它要一次 `SceneTopologyService.getPath`
   *   （异步 + 查场景表），而本函数必须保持同步纯函数 ⇒ 由调用方算好塞进 `progress`。
   *
   * @param {Object} params
   * @param {Object|null} params.sceneCtx - `buildSceneContext()` 的快照
   * @param {Object|null} params.residualQi - 上一息留下的余气（可为 null）
   * @param {Array} params.entities - `[{id, name?}]`；只取 `name`
   * @param {Array} params.history - 前面各息 `[{breathIndex, text}]`（★**不含**本息）
   * @param {Number|null} params.breathIndex - 本息息号（1-based）；缺 ⇒ `[此刻]` 不出现
   * @param {Number|null} params.totalBreaths - 本珠估算总息数；缺 ⇒ `[此刻]` 不出现
   * @param {String|null} params.phase - 本息相位（`MOVEMENT_PHASE` 之一）
   * @param {Object|null} params.progress - `computeProgress()` 产物；缺 ⇒ 用息号现算（无全程长度）
   * @param {Object|null} params.cfg - 常量块注入缝（测试用；缺省读 `MOVEFLOW_AI`）
   * @param {String|null} [params.playerInput] - 玩家**本息**原话（乙-3；空/空白 ⇒ `[玩家]` 不出现）
   * @returns {String} 以 `\n` 开头的上下文块（无内容时返回 `''`）
   */
  static buildSegmentPromptContext({
    sceneCtx = null, residualQi = null, entities = [], cfg = null,
    history = [], breathIndex = null, totalBreaths = null, phase = null, progress = null,
    playerInput = null
  } = {}) {
    const aiCfg = cfg || _aiCfg();
    // 无常量模块（理论上不会发生）⇒ 退回"全开"，宁多给一点上下文也不静默关掉
    const on = (key) => (aiCfg ? aiCfg[key] !== false : true);
    // ★"有没有这个数"的判据只有一处（`null/undefined/''/NaN` 一律算"没有"）：
    //   `breathIndex` 缺省时 `[此刻]` **整段不出现**，这样旧调用方（不传息号）的输出
    //   与改前**逐字相同**（V6/B7 的回归底线就是靠这个性质成立，而不是靠碰巧）。
    const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
    const lines = [];

    // ★① [此刻]（乙-2 新增）：第 N/M 息 + 相位 + 走到几成 +（有则）全程长度
    //   为什么放**第一行**：它是"我现在在哪"的结构锚，比场景描写更该先入模；
    //   而且它与 user 段开头的「第 N/M 息（相位）」同源，模型不会读到两个互相矛盾的位置。
    if (on('CONTEXT_INCLUDE_MOMENT') && isNum(breathIndex) && isNum(totalBreaths)) {
      const p = progress || this.computeProgress({ breathIndex, totalBreaths });
      const bits = [`第 ${p.index}/${p.total} 息`];
      const phaseLabel = SEGMENT_PHASE_LABEL[phase];
      if (phaseLabel) bits.push(phaseLabel);
      bits.push(p.positionText);
      if (p.remaining > 0) bits.push(`尚余 ${p.remaining} 息`);
      if (p.totalTimeCost !== null && p.totalTimeCost > 0) bits.push(`全程约 ${p.totalTimeCost} 辰`);
      lines.push(`[此刻] ${bits.join(' · ')}`);
    }

    // ★★P2-C（QIXI-20261021 · 行8）· [出发]（出发锚）——condenseEx 链的来路段
    //   为什么在这里：导演链的出发锚渲染在 header；回落链没有 header ⇒ 必须在**唯一上下文钩子**
    //   补同形一段，否则两条链 prompt 漂移（判例⑯）。数据只来自 `sceneCtx.departureAnchor`
    //   （由路由单读口取一次后透传），本函数**不查库、不解读对话珠**（纯函数）。
    //   ★无锚 / 无展示名 ⇒ **整段不出现**（不写"未知"）；开关 `CONTEXT_INCLUDE_DEPARTURE` 可关。
    if (on('CONTEXT_INCLUDE_DEPARTURE') && sceneCtx && sceneCtx.departureAnchor) {
      const da = sceneCtx.departureAnchor;
      const fromName = String(da.fromSceneName || '').trim();
      if (fromName) {
        const bits = [`刚从「${fromName}」聊完动身`];
        const summary = String(da.lastDialogueSummary || '').replace(/\s*\n+\s*/g, ' ').trim();
        if (summary) bits.push(`上一场话头：${summary.slice(0, 120)}`);
        const names = (Array.isArray(da.participants) ? da.participants : [])
          .map(p => String((p && p.name) || '').trim())
          .filter(n => n && n !== '玩家');
        if (names.length) bits.push(`同行者：${[...new Set(names)].join('、')}`);
        lines.push(`[出发] ${bits.join(' · ')}`);
      }
    }

    // ② 场景：展示名 + 描写（★sceneId 永不进 prompt）
    if (on('CONTEXT_INCLUDE_SCENE_DESC') && sceneCtx) {
      if (sceneCtx.fromName && sceneCtx.fromDesc) lines.push(`[场景] ${sceneCtx.fromName}：${sceneCtx.fromDesc}`);
      if (sceneCtx.toName && sceneCtx.toDesc) lines.push(`[场景] ${sceneCtx.toName}：${sceneCtx.toDesc}`);
    }

    // ③ 天象：天气 + 天象层（两者都有才合并，只有一项也照出）
    if (on('CONTEXT_INCLUDE_WEATHER') && sceneCtx) {
      const bits = [sceneCtx.weather, sceneCtx.celestial].filter(Boolean);
      if (bits.length) lines.push(`[天象] ${bits.join(' · ')}`);
    }

    // ④ 同行/在场：姓名（sceneCtx 优先，entities 补位；去重）
    if (on('CONTEXT_INCLUDE_PARTICIPANTS')) {
      const names = [];
      if (sceneCtx && Array.isArray(sceneCtx.participants)) names.push(...sceneCtx.participants);
      for (const e of (Array.isArray(entities) ? entities : [])) {
        const n = (e && typeof e === 'object') ? e.name : null;
        if (n) names.push(String(n));
      }
      const uniq = [...new Set(names.map(s => String(s || '').trim()).filter(Boolean))];
      if (uniq.length) lines.push(`[同行] ${uniq.join('、')}`);
    }

    // ★⑤ [前文]（乙-2 新增）：前面各息正文 + 一句"勿复述"约束
    //   ★`HISTORY_MODE='narrative'` ⇒ 只喂偶数息（生成点）；默认 `all`（令 §17.5 的"各息"）。
    //   ★单行截断（`HISTORY_LINE_MAX_CHARS`）：一息正文上限 220 字，9 息全喂 ≈ 2000 字，
    //     已接近一次调用的 prompt 预算；截断只切"太长的往昔"，**不切最近的一息**
    //     （最近的一息就是"衔接"所指，最该完整）。被放弃的方案：整段不截断 ——
    //     成本随息数线性涨，而 §八-2 的成本口径要求"一次移动的调用可算账"。
    if (on('CONTEXT_INCLUDE_HISTORY') && Array.isArray(history) && history.length) {
      const mode = (aiCfg && aiCfg.HISTORY_MODE) ? String(aiCfg.HISTORY_MODE) : 'all';
      const rows = history.filter(h => h && isNum(h.breathIndex) && String(h.text || '').trim()
        && (mode !== 'narrative' || Number(h.breathIndex) % 2 === 0));
      if (rows.length) {
        const cap = Number((aiCfg && aiCfg.HISTORY_LINE_MAX_CHARS) || 0);
        const newest = rows[rows.length - 1] && rows[rows.length - 1].breathIndex;
        lines.push('[前文]');
        for (const h of rows) {
          const raw = String(h.text || '').trim();
          const text = (cap > 0 && Number(h.breathIndex) !== Number(newest) && raw.length > cap)
            ? raw.slice(0, cap)
            : raw;
          lines.push(`第${Number(h.breathIndex)}息：${text}`);
        }
        // ★这句是**本批新增**（对话链没有）：对话链每轮有新输入，不需要"勿复述"；
        //   移动珠"沉默=继续"时输入仍可能相同 ⇒ 必须显式约束，否则历史反而成了抄袭样本。
        const note = aiCfg && aiCfg.HISTORY_NOT_REPEAT_NOTE;
        if (note) lines.push(`[前文约束] ${note}`);
      }
    }

    // ⑥ 余气（★投影，不是原文）
    if (on('CONTEXT_INCLUDE_RESIDUAL_QI') && residualQi) {
      const bits = [];
      const tension = Number(residualQi.tension);
      if (Number.isFinite(tension)) bits.push(`张力 ${tension.toFixed(2)}`);
      const tone = String(residualQi.elementalTone || '').trim();
      if (tone) bits.push(tone);
      if (residualQi.mutationTriggered) bits.push('本辰已见爻变');
      if (bits.length) lines.push(`[余气] ${bits.join(' · ')}`);
    }

    // ★⑦ [玩家]（乙-3 新增）：玩家**本息**说了/做了什么；无则**整段不出现**。
    //
    // 做了什么：有非空 `playerInput` 时，在上下文**最后**压出一行 `[玩家] <原话>`；
    //   空字符串/纯空白/缺省 ⇒ **一行都不写**（这就是"沉默=继续"的实现）。
    //
    // 为什么放**最后一行**（在 `[前文]`/`[余气]` 之后）：对话珠把【用户输入】放在
    //   上下文末尾、输出要求之前（`dialoguePromptBuilder:702-705`）；模型对"最近一条
    //   指令"的服从度最高。其余段都是环境/历史，只有这一行是"玩家刚刚的动作"。
    // ★为什么**不**并进 `[前文]`：两者角色不同 —— `[前文]` 是"已经发生过的叙事"
    //   （只读、供衔接），`[玩家]` 是"这一息要回应的输入"（指令）。并进去会让同一句话
    //   在同一 prompt 里出现两次（前文一次、玩家一次），也会让"这句到底写进正文没有"
    //   变得不可判。⇒ **玩家输入永不写进 `history`**（history 只装 segments 的正文）；
    //   这条选择同时消灭了"两处重复"这个 bug 面，比事后去重更稳。
    //   ★被放弃的方案：把玩家输入也 push 进 `history` 当"前文"——省一段，但下一息会
    //   把玩家的话当"AI 写过的叙事"复述（正是本令 §十六 要治的重复）。
    //
    // ★为什么换行要压成空格：本 prompt 的每一段都是"一行一段"；自由输入里若带换行，
    //   轻则破坏版式，重则能伪造出一个 `[收束指令]` / `[玩家]` 行（提示词注入）。
    //   压行在**格式化这一处**做（所有调用方共享）；HTTP 侧的路由归一也压一次，
    //   两处是**同一条规则**的幂等，不是两种格式（P2 锚：纯空白 ⇒ 段不出现）。
    //
    // ★为什么这里还要按 `PLAYER_INPUT_MAX_CHARS` 截一刀：路由已经**拒绝**超长输入，
    //   但本函数是纯函数、会被测试/非 HTTP 调用；截断只防"有人绕过校验把整篇文章塞进
    //   prompt"，不改变 HTTP 语义（HTTP 侧永远到不了这一步）。上限与路由**同一个常量**。
    if (on('CONTEXT_INCLUDE_PLAYER_INPUT')) {
      const rawInput = playerInput == null
        ? ''
        : String(playerInput).replace(/\s*\n+\s*/g, ' ').trim();
      if (rawInput) {
        const cap = Number(aiCfg && aiCfg.PLAYER_INPUT_MAX_CHARS);
        const text = (Number.isFinite(cap) && cap > 0 && rawInput.length > cap)
          ? rawInput.slice(0, cap)
          : rawInput;
        lines.push(`[玩家] ${text}`);
      }
    }

    return lines.length ? '\n' + lines.join('\n') + '\n' : '';
  }

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2（乙-2）· **走到几成**（纯函数·单点算法）
   *
   * 做了什么：把「本息息号 / 本珠估算息数」折成
   *   `{index, total, remaining, ratio, decile, positionText, totalTimeCost}`，
   *   其中 `positionText` = 「已行六成」这样的**中文**位置短语（给 prompt 用）。
   *
   * 为什么用**息号比例**而不是用时程：施工令 §17.5 的原话是
   *   「按 `breathIndex/totalBreaths` 折算成"走到几成"」，而 `getPath().totalTimeCost`
   *   只给"整条路一共值多少辰"——**它没有"每一息对应多少辰"的切分**
   *   （`getPath` 返回 `{path:[sceneId…], totalTimeCost}`，节点上不带分量）。
   *   ⇒ 要按时间加权就得**新造**一份"逐息摊派"的假设（那不是现成数据，正是令里禁止的"新造"）。
   *   ★被放弃的方案：`decile = round(index/total * totalTimeCost)` 再除以总辰 ——
   *   数学上与 `index/total` 完全同值（成数一样），却让人误以为"按里程算了"，是假精确。
   *   ⇒ 本批：**成数按息号算**，`totalTimeCost` 只作为"全程约 N 辰"的**事实行**进 prompt，
   *   两者各自诚实。★若将来雷要"按里程算成数"，需要的是**每息里程**这一份新数据，
   *   届时改 `computeProgress` 一处即可（调用方零改动）。
   *
   * ★`index > total` 被**允许**（交互式推进可以推过估算息数，直到 9 息硬顶，见
   *   `playerMovementBeadService.ADVANCE_POLICY`）。★不抛错：那不是"错"，是"聊得比预估久"。
   *
   * ★★P2 补丁（真机问题#2：`6/5 7/5 8/5 9/5` 自相矛盾）—— 新增 `extendable` 一档：
   *
   *   设 `extendable=true`（**只有交互通道**，见 `playerMovementBeadService.advanceMovementBead`
   *   里的 `extendBeyondEstimate`）且 `index > total` 时：
   *   `total` 改报**本珠实际能到的上限**（`ceiling`，交互通道 = `MAX_BREATHS`=9），
   *   `remaining = ceiling - index`、`ratio/decile` 按同一分母算，
   *   `positionText = 已逾估算`，并多出两格读数 `plannedBreaths`（原预估）与 `beyondEstimate=true`。
   *   ⇒ 第 6/8 息显示 `6/9`、`8/9`（不再 `6/5`），且 `尚余 3/1 息` 是真话。
   *
   *   ★为什么不像第 5 息那样继续按"预估 5"算分母：`index > total` 时旧代码把 `ratio` 钳成 1、
   *     `remaining` 钳成 0 ⇒ 界面/prompt 会出现 `6/5` 且"已到尽头"（其实还有 3 息可走）。
   *   ★为什么 `positionText` 不写"已行七成"（虽然 6/9 就是七成）：第 5 息刚写过"已行十成"
   *     （估算意义），紧接着写"七成"会让模型/玩家以为**走回去了**。⇒ 越过预估后不再报成数，
   *     只报"已逾估算"+"尚余 N 息"（后者单调下降、且直接告诉 AI 还有几息可收束）。
   *   ★为什么分母必须是 `ceiling` 而不是 `index`：`index` 作分母时 `remaining` 恒 0 ⇒ 前端那行
   *     "已到尽头"会在**第 6 息**就出现（旧文案见 `public/js/main-window/movement-layer.js:192`），
   *     又是一句假读数。⇒ 分母跟硬顶，既满足施工令 §22.2-2"分母随实际上限（9）"，
   *     又让 `remaining` 有意义。
   *   ★`ceiling` 缺省（旧调用方/未接线）⇒ 退回 `total = index`（至少不出现 `6/5`），不抛错。
   *
   *   ★为什么默认 `false`（旧调用方零改动）：`computeProgress` 的旧形状被 B5b 逐字钉住
   *   （`{breathIndex:7,totalBreaths:5}` ⇒ `total:5`）；不能因为新形态改掉旧锚。
   *
   * @param {Object} params
   * @param {Number} params.breathIndex - 本息息号（1-based）
   * @param {Number} params.totalBreaths - 本珠估算总息数（`movementMeta.maxBreaths`）
   * @param {Number|null} [params.totalTimeCost] - `getPath().totalTimeCost`（可为 null）
   * @param {Boolean} [params.extendable] - 本珠是否允许推过估算息数（交互通道 true）
   * @param {Number|null} [params.ceiling] - 本珠硬顶（`MAX_BREATHS`）；缺省 ⇒ 越过预估时分母取实际息号
   * @returns {{index:number,total:number,remaining:number,ratio:number,decile:number,positionText:string,totalTimeCost:number|null,plannedBreaths?:number,beyondEstimate?:boolean}}
   */
  static computeProgress({ breathIndex = 1, totalBreaths = 1, totalTimeCost = null, extendable = false, ceiling = null } = {}) {
    const total = Math.max(1, Math.floor(Number(totalBreaths) || 1));
    const index = Math.max(1, Math.floor(Number(breathIndex) || 1));
    // ★必须先判"有没有给"再 `Number()`：`Number(null) === 0` 且 `Number.isFinite(0) === true`
    //   ⇒ 直接 `Number.isFinite(Number(x))` 会把**没给**当成"全程 0 辰"，
    //   于是 prompt 里会冒出「全程约 0 辰」这种假读数（本锚 B5b 就是抓这个的）。
    const hasCost = totalTimeCost !== null && totalTimeCost !== undefined && totalTimeCost !== ''
      && Number.isFinite(Number(totalTimeCost));
    const totalTimeCostOut = hasCost ? Number(totalTimeCost) : null;

    if (extendable && index > total) {
      // ★越过估算：分母跟硬顶（9），只剩"已逾估算"这一句，不再报成数（见上方注释）。
      const rawCeiling = Number(ceiling);
      const hardTotal = Number.isFinite(rawCeiling) ? Math.max(total, Math.floor(rawCeiling)) : index;
      const totalForBar = Math.max(hardTotal, index);
      const ratio = Math.min(1, index / totalForBar);
      const decile = Math.max(1, Math.min(10, Math.round(ratio * 10)));
      return {
        index,
        total: totalForBar,
        remaining: Math.max(0, totalForBar - index),
        ratio: Math.round(ratio * 1000) / 1000,
        decile,
        positionText: PROGRESS_BEYOND_ESTIMATE,
        totalTimeCost: totalTimeCostOut,
        plannedBreaths: total,
        beyondEstimate: true
      };
    }

    const ratio = Math.min(1, index / total);
    const decile = Math.max(1, Math.min(10, Math.round(ratio * 10)));
    return {
      index,
      total,
      remaining: Math.max(0, total - index),
      ratio: Math.round(ratio * 1000) / 1000,
      decile,
      positionText: `已行${PROGRESS_CN_NUM[decile]}成`,
      totalTimeCost: totalTimeCostOut
    };
  }

  /**
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 · **生成点**（偶数息）的 prompt 装配（system/user 分层）
   *
   * 做了什么：`{ system: 世界观+输出约束, user: 本息参数+上下文 }`。
   * 为什么单列一个函数：生产活路（`playerMovementBeadService._expandBreaths`）只调这一处，
   *   于是"分层"这件事**只有一个声明处**；`generateSegmentPrompt` 退化为它的 user 半段，
   *   供死路（`movementBeadEngine`）继续用旧形状。
   * ★被放弃的方案：让 `_expandBreaths` 自己拼 `{system, user}` —— 那"输出约束"会跑到
   *   业务服务里，将来改口吻要去息循环里找。
   *
   * @returns {{system:string, user:string}}
   */
  static buildSegmentMessages(params = {}) {
    return {
      system: this.buildSegmentSystemPrompt(),
      user: this.generateSegmentPrompt(params)
    };
  }

  /**
   * 判断当前息的相位（departure / journey / mutation / arrival）
   *
   * ★TD-20261019-MOVEFLOW-NARRATIVE P2 补丁（真机问题#3：`[5/arrival][6/arrival]…[9/arrival]`）
   *
   * ## 旧口径为什么错
   *   旧实现只有一行判据 `breathIndex >= totalBreaths ⇒ arrival`，而 `totalBreaths` 是
   *   `movementMeta.maxBreaths`（`calculateDynamicBreath` 的**预估**，本例 5）。交互通道允许
   *   玩家把珠推过预估直到 9 息硬顶（`ADVANCE_POLICY.EXTEND_BEYOND_MAX_BREATHS`）⇒
   *   第 6~9 息全部落进 `arrival`，AI 被要求"描写抵达"，于是"到了茶肆还在写抵达"。
   *
   * ## 新口径（第三参之后新增可选 `options.ceiling`）
   *   · `ceiling` = 本珠的**硬顶**（交互通道传 `MAX_BREATHS`；不传 ⇒ 默认 = `totalBreaths`）；
   *   · `index >= ceiling` ⇒ arrival（真·最后一息）；
   *   · `index > totalBreaths && index < ceiling` ⇒ **journey**（越过预估但还没到硬顶=仍在途中）；
   *   · `index === totalBreaths` ⇒ arrival（**预估末息**：它就是估算意义上的终点）。
   *
   *   ★为什么保留"预估末息 = arrival"、不干脆只在硬顶写 arrival：
   *     ① 旧锚 B1b（5 息珠的末息相位 = arrival）钉的就是这条语义，改掉它等于悄悄改判
   *        "5 息路线的抵达在哪一息"——那是**体验定音**，不是本补丁能顺手改的；
   *     ② 5 息珠若玩家在 5 息收束，`arrival` 正是应收的那一息（这时它确实是最后一息）。
   *     ⇒ 本补丁只修**"越过预估之后仍全写 arrival"**这一段；`预估末息` 的归属留给雷定音
   *       （见回执 §四 的登记：5/arrival 之后又 6/journey，是本次修法留下的语义接缝）。
   *
   *   ★旧调用方（不传 `options`）**逐字同旧**：`ceiling` 缺省 = `totalBreaths` ⇒
   *     `index >= ceiling` 等价于旧的 `index >= totalBreaths`，一行行为都不变。
   */
  static determinePhase(breathIndex, totalBreaths, hasYaoTrigger = false, options = {}) {
    const planned = Math.max(1, Number(totalBreaths) || 1);
    const index = Math.max(1, Number(breathIndex) || 1);
    const rawCeiling = options && options.ceiling;
    const ceiling = Number.isFinite(Number(rawCeiling))
      ? Math.max(planned, Number(rawCeiling))
      : planned;
    if (index === 1) return MOVEMENT_PHASE.DEPARTURE;
    // ① 真·最后一息（硬顶）—— 交互通道里 = 第 9 息
    if (index >= ceiling) return MOVEMENT_PHASE.ARRIVAL;
    // ② 越过预估、还没到硬顶 ⇒ 仍在途中（本补丁的正题：6~8 不再写 arrival）
    if (index > planned) return hasYaoTrigger ? MOVEMENT_PHASE.MUTATION : MOVEMENT_PHASE.JOURNEY;
    // ③ 预估末息 = 估算意义上的终点（旧口径，保留）
    if (index >= planned) return MOVEMENT_PHASE.ARRIVAL;
    if (hasYaoTrigger) return MOVEMENT_PHASE.MUTATION;
    return MOVEMENT_PHASE.JOURNEY;
  }
}

module.exports = BreathController;
