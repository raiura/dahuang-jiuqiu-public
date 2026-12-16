/**
 * saveWriteGuard —— 「**存档写面**」的**唯一**守卫（2026-09-24 · `会典86 §十二-⑮` 治本 · `P2-20260924-T1f/T1h`）
 *
 * ── 为什么要有这个共享件（`会典85 形态①`）────────────────────────────────────
 *   本仓有一批路由挂在 `authMiddleware.optionalAuth` 下（`server.js` 的"混合路由"段），
 *   历史上**写端点无 owner 校验** ⇒ ★**未鉴权即可改写任意存档里的东西**：
 *     · `routes/characterSchedules.js`：可直写 `currentHexagram`/`hexagramHistory`（绕过 T1 三闸）、
 *       可摘 `dec_<本卦之珠>` **破"体/用成对"**（**已治本**）
 *     · `routes/messages.js`：可给**别人的档**发/读传音（**本批治本**）
 *     · `routes/scheduleTemplates.js` `POST /apply`：可把模板**批量套进别人的档**
 *       （★模板套用会**整块覆盖 `specialSchedules`** ⇒ 同族风险）（**本批治本**）
 *   ⇒ 守卫**只许有一份**：三处各写一遍 = 又一处"同一语义多处实现"（正是本档要治的病）。
 *
 * ── 口径（三条 · 取舍逐条写清）──────────────────────────────────────────────
 *   ① ★**硬门：写端点必须有登录用户** —— 这一条关掉的就是"未鉴权可写"。
 *      ★注意取法：`authMiddleware.optionalAuth` 设的是 **`req.userId`**（**没有 `req.user`**）！
 *        （初版曾写成 `req.user` ⇒ **连合法作者也被 401**；★单测还全绿，因为夹具照假设造……
 *         见 `P2-20260924-T1f §四`。故此处**以 `req.userId` 为准**，并兼容 `req.user.id/_id`。）
 *   ② 给了 `saveId` **且该档存在** ⇒ 必须属于此用户（`UserSave.userId`）⇒ 治"改别人的档"。
 *   ③ `saveId` 为空（全局/作者面）**或档不存在/不可解析** ⇒ **放行 + 留痕（warn）**。
 *      ── 为什么是"放行"而不是"拒"：①硬门已过；②不存在的档**没有可被污染的数据**；
 *        ③仓内 **fixtures / Playwright** 用 `fixture_save_*`、`save_b_<ts>` 这类**非 ObjectId / 未建**的
 *          档名测"saveId 隔离" ⇒ 硬拒会把那族既有测试打红，而那不在本批要治的病里（判例 ④：别顺手改语义）。
 *
 * ── 用法 ─────────────────────────────────────────────────────────────────────
 *   const { guardSaveWrite } = require('../middleware/saveWriteGuard');
 *   router.post('/x', async (req, res) => {
 *     if (!(await guardSaveWrite(req, res, { saveId: req.query.saveId }))) return;   // ★立即 return
 *     ...
 *   });
 *
 * ★**不改 `authMiddleware`**：那会一刀切掉**读端点**（观外面本就该免登录看）⇒ 超范围。
 *
 * @returns {Promise<Boolean>} `false` = 已发回 401/403（调用方**直接 return**）
 */

'use strict';

const Logger = require('../utils/logger');
const ResponseUtil = require('../utils/response');

async function guardSaveWrite(req, res, { saveId } = {}) {
  const userId = req.userId || (req.user && (req.user.id || req.user._id)) || null;
  if (!userId) {
    Logger.warn('[saveWriteGuard] 拒绝未登录的存档写请求');
    ResponseUtil.error(res, '需要登录', 401);
    return false;
  }
  if (saveId) {
    try {
      const { UserSave } = require('../models');
      const sv = await UserSave.findById(saveId).select('userId').lean();
      if (sv && String(sv.userId || '') !== String(userId)) {
        Logger.warn(`[saveWriteGuard] 拒绝跨用户写档（user=${userId} 档主=${sv.userId}）`);
        ResponseUtil.error(res, '无权改写该存档', 403);
        return false;
      }
      if (!sv) Logger.warn(`[saveWriteGuard] 写向不存在的档（放行+留痕）：saveId=${saveId} user=${userId}`);
    } catch (e) {
      Logger.warn(`[saveWriteGuard] saveId 不可解析（放行+留痕）：saveId=${saveId} user=${userId} 因=${e.message}`);
    }
  }
  return true;
}

module.exports = { guardSaveWrite };
