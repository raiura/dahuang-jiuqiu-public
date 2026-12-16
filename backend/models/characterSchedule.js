const mongoose = require('mongoose');

/**
 * ★★T1 变卦层（`TD-20260924-T1` · 乙案 · 雷 2026-09-24「可以按乙方案执行」）
 *
 * 本体论（`元册33 §三`）：`元册33` 把覆写分两类 ——
 *   · **之卦**（临时覆写）：低势爻变替换日程条目，**基态不动**，事件了结/时限一至**自动回归**；
 *   · **变卦**（根本覆写）：高势爻变（**或低势爻变积累过阈值**）⇒ **之卦转正，成为新的本卦**。
 *
 * 工程落点（本批 = 乙案）：**不改 `baseSchedule` 本体**（它永远是"模板初值"·`scheduleTemplateService` 唯一写者），
 *   而是**在底稿之上多一层"当前本卦"**，读侧求值 = `底稿 + 当前本卦`（层的增删即"转正/回归"）。
 *
 * ── 为什么是**独立字段**而不是复用 `specialSchedules` 的 `scope='permanent'` 档 ──────────────
 *   ① ★**实测（2026-09-24·临时探针·test 库）**：`permanent` 档**根本不是"长期"** ——
 *      读侧 `findSpecialSchedule` 的爻变条件要求 `cond.beadId === 本次传入的 yaoChange.beadId`，
 *      而调用方传的是 `DecisionTrace.lastYaoChange`（**末条**变）⇒ **下一次爻变一来它就失效**
 *      （记录：`{末条变=beadA ⇒ 闭门抚琴；末条变=beadB ⇒ 回落看人斗酒}`）。
 *      拿它当"迁"的载体 ⇒ 施工完屏幕上仍是底稿（= 雷截图那个症状原样保留）。
 *   ② ★**模板重套会整块抹掉**：`scheduleTemplateService:232` 在 `preserveSpecialSchedules=false` 时
 *      **整块替换 `specialSchedules`** ⇒ 她的"变卦"会被一次模板套用抹掉（违红线 2：模板初值 ≠ 她的规律）。
 *   ③ ★**单例性由结构保证**：本卦**唯一**（一个角色在一个存档里只有一卦）⇒ 单档字段天然独占；
 *      若塞进数组，就得靠"至多一条"的人肉不变量 + 写口 supersede 去守（多一条即多一处可失守）。
 *   ★代价（已同批处理·`会典85 形态①`）：`scheduleService._loadMergedSchedule:316-321` 是**白名单合并**
 *     （两档并存时只返回 4 个键）⇒ 新字段**必须同批加进那份白名单**，否则"全局档+存档档"并存时被静默丢弃。
 *     ⇒ 该处已加，并立锚 `T1-g`（两档并存 ⇒ 当前本卦不被丢）。
 */
const currentHexagramSchema = new mongoose.Schema({
  // 幂等键：`hex_<依据珠 id>`（一次转正 = 一条；同珠重放 ⇒ supersede 而非新增）
  scheduleId: { type: String, default: '' },
  name: { type: String, default: '' },
  // ★转正时刻（现实时间·留痕）与**游戏内日序号**（与 `driftHistory[].atDay` 同轴·雷 2026-09-17 定音的轴）
  since: { type: Date, default: null },
  sinceDay: { type: Number, default: undefined },
  // 当辰覆写表（形状与 `specialSchedules[].override` **逐字同形**·含"空 location = 不改位置"语义）
  override: {
    type: Map,
    of: new mongoose.Schema({
      location: String,
      activity: String,
      interactable: mongoose.Schema.Types.Mixed,
      dialogueContext: String
    }, { _id: false })
  },
  // ★★转正来路（与 `specialSchedules[].originYaoChange` 同形 = **一处概念一个名**）：
  //   `forceStrength` 此处记的是**转正势**（**趋势势**·详见 `houtianStateEngine.transformForce`），
  //   ★仍是**留痕·不是权威**（红线 4：势一律现算）；`reopenLevel` = 卦级"何种级别方可再动她"
  //   （`元册33 §四-③`；★本批只**写键**、卦级闸属 `件③`·挂账）。
  originYaoChange: {
    beadId: { type: String, default: '' },
    triggerBeadId: { type: String, default: '' },   // ⚠️旧名·兼容读取用（勿新写）
    changedYao: [{ type: Number }],
    at: { type: Date, default: null },
    chenKey: { type: String, default: '' },
    scope: { type: String, default: 'permanent' },
    forceStrength: { type: Number, default: undefined },
    reopenLevel: { type: String, default: undefined }
  },
  // ★★回归记法（`元册33 §四-③`「回归有衰减计时」·红线 5「必须给回归留记法」）
  //   ★只声明**本批读侧真会兑现**的两个条件（不为未实现的键占位 —— 会典 ⑤-17"工具指错目标"）：
  //     · `maxGameDay`   = 到达该游戏日序号 ⇒ 不再生效（时限一至）
  //     · `untilChenKey` = **不早于**该辰键（`年-月-日-辰`）⇒ 不再生效（★**含该辰**·闭区间；
  //       与"行"的 `scope='chen'` **不是同一口径**：那条是 `chenKey` **不等即失效** ⇒ 也就含该辰）
  //   ★读侧**只做防御性过滤（不生效 + 探针）**，**不懒写**（`scheduleService` 是纯读口）；
  //     真正的"撤层"由写口 `decisionScheduleWriter.regressCurrentHexagram` 执行并**归档留账**。
  regression: {
    type: new mongoose.Schema({
      maxGameDay: { type: Number, default: undefined },
      untilChenKey: { type: String, default: '' }
    }, { _id: false }),
    default: undefined
  },
  // ── 以下三键**只在归档档（`hexagramHistory`）**上有意义：本卦被"再动/撤销"时留下的回归账 ──
  regressedAt: { type: Date, default: null },
  regressedAtDay: { type: Number, default: undefined },
  regressReason: { type: String, default: '' }
}, { _id: false });

/**
 * 角色日程模型
 * 存储角色的基础日程、特殊日程、创作者锁定、关系动态覆盖
 */
const characterScheduleSchema = new mongoose.Schema({
  _id: { type: String },
  
  // 关联游戏
  gameId: {
    type: String,
    ref: 'Game',
    required: true
  },
  
  // 关联角色
  characterId: {
    type: String,
    ref: 'Character',
    required: true
  },

  // 关联存档（P2-4：可选，按存档隔离自发涌现日程；为空表示全局日程）
  saveId: {
    type: String,
    default: null,
    index: true
  },
  
  characterName: {
    type: String,
    trim: true
  },
  
  // 基础日程：每个时辰索引 (0-11) 对应一条记录
  baseSchedule: {
    type: Map,
    of: new mongoose.Schema({
      location: String,
      activity: String,
      interactable: {
        type: mongoose.Schema.Types.Mixed,
        default: true
      },
      dialogueContext: String
    }, { _id: false })
  },
  
  // 特殊日程（事件覆盖）
  specialSchedules: [{
    scheduleId: String,
    name: String,
    condition: {
      mainEventId: String,
      phase: String,
      // ★★MASTER-20260920-DECISION P1（2026-09-20）：**爻变条件**（第二组守恒律的读侧入口）
      //   ★必须显式声明：`condition` 是 nested 子文档 ⇒ **未声明子键会被 mongoose 静默剥掉**
      //   （★本批 V9 锚就是这么抓到"写进去读不到"的；③-strict 剥皮家族第二次实例）
      yaoChange: {
        // ★★来路锚字段名以**真库口径**为准（2026-09-20 实测前勘察改正）：生产 `yaoHistory[]` 的键是 `beadId`
        //   （逐字实证 存档 3516：`{…,beadId:"chnv2_1789401193410_8098",…}`）；`triggerBeadId` 仅旧名兼容。
        beadId: { type: String, default: '' },          // 精确到珠（来路锚·正名）
        triggerBeadId: { type: String, default: '' },   // ⚠️旧名·兼容读取用（勿新写）
        // ★单位声明（②-3「同名异单位」防护）：**0-based 爻位索引**（0=初爻 … 5=上爻），
        //   与 `yaoHistory[].changedYao` / `yaoAnchor.position` **同单位**；
        //   ★**不是**爻名（"九二/六三"）—— 两者混用曾致生产事故（另一线 SURGE-A1：`charAt(0)` 取键
        //   对"九二/六三/九四/六五"全 miss ⇒ 玩家六爻中段空）。凡写此字段**必须给索引**。
        changedYao: [{ type: Number }],                  // 爻位交集（可选）
        any: { type: Boolean, default: false }           // 任意变即触发（粗条件·慎用）
      }
    },
    override: {
      type: Map,
      of: new mongoose.Schema({
        location: String,
        activity: String,
        interactable: mongoose.Schema.Types.Mixed,
        dialogueContext: String
      }, { _id: false })
    },
    priority: { type: Number, default: 80 },

    // ★★决断线（MASTER-20260920-DECISION · 雷 2026-09-20 定音「先做，才能知道能走到哪一步」）：
    //   **行侧回指** —— 这条日程是"因哪一次变"而立的。它是「行 → 变 → 珠/经历」追溯链的第一问
    //   （追溯四问见 `元册 30-决断篇` §10.0 / 总纲 §3.2）。
    //   ★P0 只声明形状（零行为变更·不写任何数据）；写入点在 P2（`变 → 行` 接线）。
    //   ★必须显式声明：`specialSchedules` 是 strict 子文档 —— 未声明字段会被 mongoose **静默剥掉**
    //     （本项目 ③-strict 剥皮家族；P0 的锚 V5 就是钉这一条）。
    originYaoChange: {
      beadId: { type: String, default: '' },          // 造成这次变的珠子（= 来路锚·★正名·与 yaoHistory 同键名）
      triggerBeadId: { type: String, default: '' },   // ⚠️旧名·兼容读取用（勿新写）
      changedYao: [{ type: Number }],                  // 动了哪几爻（★0-based 索引）
      at: { type: Date, default: null },               // 变落账时刻（现实时间·仅留痕）
      // ★★决策时的**游戏时辰键** `年-月-日-辰`（2026-09-21 补）：`scope='chen'` 的**唯一判据**。
      //   ★为什么必须记它：`yaoHistory[].timestamp` 是**现实时间**，推不出"变发生在哪一辰" ⇒
      //     没有它，`scope='chen'` 只能"永久生效"（★违"不许永久的临时"·元册 30 §六-③）。
      chenKey: { type: String, default: '' },
      scope: { type: String, default: '' },            // 决断范围（chen|event|permanent）
      // ★★MAINLINE-A 第1步（T9 契约先行 · P1 锁位 §C）：归因链补两件（元册33 §六「覆写即留因」）
      //   · `forceStrength` = 决断时刻该爻**累积净势快照**（含符号·可负）——
      //     ★**留痕·不是权威**（红线 4）：势一律由 `houtianStateEngine._accumulatedForce` 从
      //     `driftHistory` **现算**，本字段只作"当时看到的是多少"的可回溯副本，**不许**被读作权威。
      //   · `reopenLevel` = 「何种级别之爻变方可再动它」（元册33 §四-③ 根本覆写须明载）。
      //     ★**复用既有 level 词表** `chen|day|month|unknown`（同 `yaoHistory[].level`），**不新造**；
      //     ★写侧闸（比较新变 level 与既有 reopenLevel）在施工顺序第6步，本批只声明形状。
      //   ★★**故意不给 default**（锁位 F7 旧账缺格）：两键缺省 = 旧档"未记"，读侧须按"无此格"处置，
      //     **不许**造 `0`/`''` 冒充"当时势为零/级别为空"。
      //   ★`originYaoChange` 是 strict 子文档 ⇒ 不在此声明会被 mongoose **静默剥掉**
      //     （本项目 ③-strict 剥皮家族；锚 V5 钉的就是这一条）。
      forceStrength: { type: Number, default: undefined },   // 可负（真悖离抵消后可为 0）
      reopenLevel: { type: String, default: undefined },     // chen|day|month|unknown（不新造词表）
      // ★P1-3 修（2026-09-23 · P3 反核 P2-②；★同日 P3 **复核**再更正注释事实）：
      //   ★Mongoose 8 对 **POJO 嵌套**里的 `_id:false` **直接无视**（`lib/schema.js:755-758` 命中即 `continue`）
      //     ⇒ 本行是**惰性的声明一致性**，**不是**"与 `chronicle-v2` 同形状"——
      //     后者是 `new Schema` 单嵌套子档，**在那里** `_id:false` 才有语义。
      //   ★本行**零副作用**（不建路径、不造字段、不改文档形状）。
      _id: false
    },

    // ★★S7B R1（`TD-20261124-NPCTRAVEL-S7B`）：**覆写的失效标记**（撤回同批只打该条）
    //   · 病：撤回只改写位移容器，这条覆写仍把位置钉在原目标 ⇒ 位移解除后读侧弹回（9856 实测）。
    //   · 语义：`revokedAtChen` 非空 ⇒ 该条覆写**不再生效**（读侧 `scheduleService.findSpecialSchedule` 跳过）；
    //     条目**不删**（删了会破坏 `decisionAutoWire` 的"同珠已落档 ⇒ 跳过"幂等判据）。
    //   · ★**必须在此声明**：`specialSchedules` 是 strict 子档 —— 未声明字段会被 mongoose **静默剥掉**
    //     （本项目 ③-strict 剥皮家族；写侧 `scheduleWritebackService.revokeDecisionOverride` 依赖它）。
    revokedAtChen: { type: Number, default: undefined },      // 撤回发生的辰（与 characterStates[].effectiveChen 同轴）
    revokedByBeadId: { type: String, default: undefined }     // 让她改主意的那颗珠（留痕·非权威）
  }],
  
  // ══════════════════════════════════════════════════════════════════════════
  // ★★T1 变卦层（乙案·见文件头注）：**当前本卦**（单档）＋ **变卦史**（归档·回归留账）
  //
  //   读侧层序（`scheduleService.querySchedule`）：
  //     `creatorLocks`（作者锁·最高） > `specialSchedules`（之卦·chen/event） >
  //     ★`currentHexagram`（**当前本卦**·变卦转正） > `relationshipModifiers` > `baseSchedule`（模板初值）
  //   ★「用压体」＝之卦（短期的用）压本卦（当下的体）；而本卦压关系动态与底稿。
  //   ★两档字段都**必须在此显式声明**：本文件是 strict 子档家族出身 ——
  //     未声明的键会被 mongoose **静默剥掉**（同 `:57-59`/`:88-89`/`:109-110` 三次前科）。
  //     且**不要靠 POJO 里的 `_id:false` 控形**（`:113-117` 已实测：Mongoose 8 对 POJO 嵌套直接无视）
  //     ⇒ 故上面用的是**真子档** `new mongoose.Schema(..., {_id:false})`（照 `models/userSave.js` 的
  //       `directionDeviation` 先例），在那里 `_id:false` 才有语义。
  // ══════════════════════════════════════════════════════════════════════════
  currentHexagram: { type: currentHexagramSchema, default: undefined },
  hexagramHistory: { type: [currentHexagramSchema], default: [] },

  // 创作者锁定
  creatorLocks: [{
    date: String,
    hours: [Number],
    reason: String
  }],
  
  // 关系动态覆盖
  relationshipModifiers: {
    type: Map,
    of: new mongoose.Schema({
      threshold: Number,
      modifier: {
        type: Map,
        of: new mongoose.Schema({
          location: String,
          activity: String,
          interactable: mongoose.Schema.Types.Mixed,
          dialogueContext: String
        }, { _id: false })
      }
    }, { _id: false })
  }
}, {
  timestamps: true
});

// 索引
characterScheduleSchema.index({ gameId: 1 });
characterScheduleSchema.index({ characterId: 1 });
characterScheduleSchema.index({ gameId: 1, characterId: 1 });
characterScheduleSchema.index({ gameId: 1, characterId: 1, saveId: 1 });

// 生成ID
characterScheduleSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'sch_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
});

module.exports = mongoose.model('CharacterSchedule', characterScheduleSchema);
