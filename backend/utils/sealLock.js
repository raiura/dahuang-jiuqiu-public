/**
 * sealLock — 封珠等待期「sealing 锁」的**唯一读写口**（TD-20261212-DIALOGSEAL-P2B · 令 §一-6）
 *
 * 【为什么要有这把锁】
 *   雷 2026-12-12 真机事故 + 定音（MASTER-20261212-DIALOGSEAL §七）：
 *   封珠链最坏 +8s（导演声明审计**不压缩**），期间玩家仍能「开新对话 / 再点封珠 / 移动场景」
 *   ⇒ 同一份存档被两条链并发写（系统熵增）。定音：**不压缩审计，改为限制用户操作**；
 *   且锁**必须放服务端**（前端 localStorage 只能做提示，F5 一刷新就逃逸）。
 *
 * 【落点 / 形状】
 *   `UserSave.data.worldState.sealing`（**dot-path，绝不整档写**；`data.worldState` 是 Mixed
 *   ⇒ dot-path 写不剥皮；`$unset` 删键即回，零数据迁移）：
 *     { beadEntryId: String|null, startedAt: Date, startedAtChen: Number|null, ttlSec: 60 }
 *
 * 【纪律】
 *   - 本模块是 `sealing` 的**唯一读写口**：置锁/清锁/读锁/检查闸都只在这里，别处不许直写该键；
 *   - 读口 **TTL 超时 ⇒ 视为无锁并顺手清理**（不死锁），探针 `超时清理=是 存续=<秒>`；
 *   - 探针族 `封珠-锁`：`置= 清= 挡= 超时清理= 档=<尾8> 珠=<尾6>`（失败静默·埋点不是业务）；
 *   - **本模块所有函数都不抛**：锁是体验闸，不是主链。读/写故障一律 fail-open（按"无锁"放行）
 *     —— 宁可不挡一次，也不因锁故障把玩家卡死；故障只留探针/日志痕迹。
 *
 * 【三检查点（同调 assertNoSeal）】
 *   ① `POST /api/dialogue`（开新对话/续珠·仅 dialogue 型）
 *   ② `POST /api/dialogue/close`（再封珠）
 *   ③ `POST /api/user/saves/:id/move`（移动场景入口；复用已读档快照，不二次查库）
 *   不挡：GET 类 / 传音 / 观测台 / 催凝练（本模块无这些调用点）。
 *
 * 【回滚】
 *   删本文件 + 撤三处检查 + 撤封珠链 beginSeal/endSeal 两处接线（详见回执）。
 *
 * @author 小地道（P2B 后端手）
 * @since 2026-12-12
 */

const FIELD = 'data.worldState.sealing';
const TTL_SEC = 60;

/** 档尾/珠尾（探针用；只取末尾，避免把整档/整珠 id 写进日志） */
function _tail(value, n) {
  const s = value == null ? '' : String(value);
  if (!s) return '-';
  return s.length <= n ? s : s.slice(-n);
}

/** 探针（`封珠-锁` 族；失败静默——埋点永远不许影响主链） */
function _probe(message) {
  try {
    require('./probeLogger').probe('封珠-锁', message);
  } catch (_) { /* 埋点静默 */ }
}

/** 拒绝计数（进程级；探针 `挡=<n>` 判读用，不参与业务判定） */
let _blockedCount = 0;

/**
 * 探针行构造（六字段常量序，超时清理在尾部追加 `存续=<秒>`）
 * @param {{set?:boolean, clear?:boolean, timeout?:boolean, saveId?:string|null,
 *   beadEntryId?:string|null, ageSec?:number|null}} p
 */
function _family({ set = false, clear = false, timeout = false, saveId = null, beadEntryId = null, ageSec = null } = {}) {
  const parts = [
    `置=${set ? '是' : '否'}`,
    `清=${clear ? '是' : '否'}`,
    `挡=${_blockedCount}`,
    `超时清理=${timeout ? '是' : '否'}`,
    `档=${_tail(saveId, 8)}`,
    `珠=${_tail(beadEntryId, 6)}`
  ];
  if (timeout) parts.push(`存续=${ageSec == null ? '-' : Math.round(ageSec)}`);
  return parts.join(' ');
}

/** 安全取 UserSave（惰性 require：避免与本模块加载顺序/循环依赖纠缠） */
function _userSaveModel() {
  try {
    const models = require('../models');
    return (models && models.UserSave) || null;
  } catch (_) {
    return null;
  }
}

/** Date | ISO 串 | 时间戳 ⇒ Date；不可解析 ⇒ null（不猜） */
function _asDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** 存储形状归一（存储可能是 Date / ISO 串 / 旧形态；读口只认本模块声明的四格） */
function _normalizeSeal(raw, ttlFallback = TTL_SEC) {
  if (!raw || typeof raw !== 'object') return null;
  const chen = (raw.startedAtChen === null || raw.startedAtChen === undefined) ? null : Number(raw.startedAtChen);
  const ttl = Number(raw.ttlSec);
  return {
    beadEntryId: raw.beadEntryId ? String(raw.beadEntryId) : null,
    startedAt: _asDate(raw.startedAt),
    startedAtChen: Number.isFinite(chen) ? chen : null,
    ttlSec: Number.isFinite(ttl) && ttl > 0 ? ttl : ttlFallback
  };
}

/**
 * 读档里的 sealing 原值。
 * 优先用调用方已读到的档快照（`saveDoc`＝lean 文档，/move 复用 `moveWriteGuard`，零二次查库）；
 * 否则按 `saveId` 单读该 dot-path。
 * @returns {Promise<Object|null>}
 */
async function _readRaw({ saveId = null, saveDoc = null } = {}) {
  try {
    if (saveDoc && typeof saveDoc === 'object') {
      return saveDoc?.data?.worldState?.sealing || null;
    }
    if (!saveId) return null;
    const UserSave = _userSaveModel();
    if (!UserSave || typeof UserSave.findById !== 'function') return null;
    // 兼容真 Query（findById ⇒ .select ⇒ .lean）与测试桩（直接返回文档/Promise）；
    // 不依赖链式形状，避免各测试的 UserSave 桩形状差异把只读口打挂。
    let q = UserSave.findById(saveId);
    if (q && typeof q.select === 'function') q = q.select(FIELD);
    if (q && typeof q.lean === 'function') q = q.lean();
    const doc = await q;
    return doc?.data?.worldState?.sealing || null;
  } catch (_) {
    return null;   // 读失败 ⇒ fail-open（视为无锁）
  }
}

/**
 * 写口唯一实现：置锁 dot-path。
 * @param {{saveId:String, beadEntryId?:String|null, startedAtChen?:Number|null, ttlSec?:Number, now?:Date}} p
 * @returns {Promise<boolean>} 是否写入成功（失败静默返回 false，不抛）
 */
async function beginSeal({ saveId, beadEntryId = null, startedAtChen = null, ttlSec = TTL_SEC, now = null } = {}) {
  if (!saveId) return false;
  const chen = (startedAtChen === null || startedAtChen === undefined) ? null : Number(startedAtChen);
  const seal = {
    beadEntryId: beadEntryId ? String(beadEntryId) : null,
    startedAt: _asDate(now) || new Date(),
    startedAtChen: Number.isFinite(chen) ? chen : null,
    ttlSec: Number.isFinite(Number(ttlSec)) && Number(ttlSec) > 0 ? Number(ttlSec) : TTL_SEC
  };
  let ok = false;
  try {
    const UserSave = _userSaveModel();
    if (UserSave && typeof UserSave.updateOne === 'function') {
      const res = await UserSave.updateOne({ _id: saveId }, { $set: { [FIELD]: seal } });
      ok = !(res && res.matchedCount === 0);
    }
  } catch (_) {
    ok = false;
  }
  _probe(_family({ set: ok, saveId, beadEntryId: seal.beadEntryId }));
  return ok;
}

/**
 * 清锁唯一实现（`$unset` dot-path；删除即"键缺失"，不是写 null）。
 * @param {{saveId:String, beadEntryId?:String|null, timeout?:boolean, ageSec?:number|null}} p
 * @returns {Promise<boolean>} 是否清理成功（失败静默返回 false，不抛）
 */
async function _clearSeal({ saveId, beadEntryId = null, timeout = false, ageSec = null } = {}) {
  if (!saveId) return false;
  let ok = false;
  try {
    const UserSave = _userSaveModel();
    if (UserSave && typeof UserSave.updateOne === 'function') {
      const res = await UserSave.updateOne({ _id: saveId }, { $unset: { [FIELD]: 1 } });
      ok = !(res && res.matchedCount === 0);
    }
  } catch (_) {
    ok = false;
  }
  _probe(_family({ clear: ok, timeout, saveId, beadEntryId, ageSec }));
  return ok;
}

/**
 * 封珠链结束清锁（`finally` 必须调用；异常路径也要清）。
 * @param {{saveId:String}} p
 * @returns {Promise<boolean>}
 */
async function endSeal({ saveId } = {}) {
  return _clearSeal({ saveId });
}

/**
 * 读锁（**唯一读口**）：未超时 ⇒ 返回归一形状；TTL 超时 ⇒ 顺手清理并返回 null。
 * @param {{saveId?:String|null, saveDoc?:Object|null}} p
 * @returns {Promise<{beadEntryId:String|null, startedAt:Date|null, startedAtChen:Number|null, ttlSec:Number}|null>}
 */
async function readSeal({ saveId = null, saveDoc = null } = {}) {
  const raw = await _readRaw({ saveId, saveDoc });
  const seal = _normalizeSeal(raw);
  if (!seal) return null;
  const ageSec = seal.startedAt ? (Date.now() - seal.startedAt.getTime()) / 1000 : null;
  // 起时不可判（键在但 startedAt 坏）⇒ 按超时清理：一把"判不了 TTL"的锁就是死锁风险。
  const expired = ageSec == null ? true : ageSec >= seal.ttlSec;
  if (!expired) return seal;
  const clearSaveId = saveId || saveDoc?._id || null;
  if (clearSaveId) {
    await _clearSeal({ saveId: clearSaveId, beadEntryId: seal.beadEntryId, timeout: true, ageSec });
  } else {
    _probe(_family({ timeout: true, beadEntryId: seal.beadEntryId, ageSec }));
  }
  return null;
}

/**
 * 三检查点同调的闸：无锁 ⇒ `{ok:true}`；有锁 ⇒ `{ok:false, code:'seal_pending', sealing:{startedAt, beadEntryId}}`。
 * 回包由各入口按自己的既有错误结构装配（`/api/dialogue`·`/close` 顶层 code；
 * `/move` 按 `ResponseUtil.error.errors` 既有结构——令 §二-②「同 code」）。
 *
 * @param {{saveId?:String|null, saveDoc?:Object|null}} p
 * @returns {Promise<{ok:boolean, code?:String, message?:String,
 *   sealing?:{startedAt:String|null, beadEntryId:String|null}}>}
 */
async function assertNoSeal({ saveId = null, saveDoc = null } = {}) {
  if (!saveId && !saveDoc) return { ok: true };
  const sealing = await readSeal({ saveId: saveId || saveDoc?._id || null, saveDoc });
  if (!sealing) return { ok: true };
  _blockedCount += 1;
  _probe(_family({ saveId: saveId || saveDoc?._id || null, beadEntryId: sealing.beadEntryId }));
  return {
    ok: false,
    code: 'seal_pending',
    message: '封珠中，请稍候…',
    sealing: {
      startedAt: sealing.startedAt ? sealing.startedAt.toISOString() : null,
      beadEntryId: sealing.beadEntryId
    }
  };
}

/** 当前进程累计挡次数（仅判读/测试用；不参与业务） */
function blockedCount() {
  return _blockedCount;
}

/** 清计数（仅测试用，避免用例间互相污染） */
function _resetBlockedCount() {
  _blockedCount = 0;
}

module.exports = {
  FIELD,
  TTL_SEC,
  beginSeal,
  endSeal,
  readSeal,
  assertNoSeal,
  blockedCount,
  _resetBlockedCount
};
