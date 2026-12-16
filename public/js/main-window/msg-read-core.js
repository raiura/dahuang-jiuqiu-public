/**
 * ★P-8 · 传音「已读」语义修正（A 案·快照法）—— 纯函数核心
 *
 * 病：`renderConversation` 末尾把**当前屏上所有未读**都标已读（`message-window.js:631-640`）
 *   ⇒ 会话期间新到的信也会被"你在场"吃掉；真机 0.39s 自动已读，F-33 判据（存在未读信）被系统清零。
 * 药（雷定音：A 案 + 测试钩子）：**进会话时记一份"进入前就未读"的快照**，只标这一批；
 *   会话期间新到的信**不标**（它们不在快照里）。
 *
 * 本文件是纯函数（无 DOM/无请求），同时支持：
 *   · 浏览器：classic script ⇒ `window.MsgReadCore`
 *   · 测试：CommonJS `require()` ⇒ 直接单测（不打桩 DOM）
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MsgReadCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  /**
   * 只保留与某人会话的消息（cid 为空 ⇒ 全部）。
   * ★2026-12-12 真机（刷新后仍未读）：`listInbox` 的投影字段是 **`fromCharacterId`**
   *   （`messageBeadService.js:684` 区间），不是 `characterId` ⇒ 旧实现按 `characterId` 过滤会**全部滤空**
   *   ⇒ 快照恒空 ⇒ 永不标已读。这里按"后端实际投影"读，并兼容三种历史写法。
   */
  function cidOf(m) {
    if (!m) return '';
    return String(m.fromCharacterId || m.characterId || m.ownerId || '');
  }

  function msgsOf(messages, cid) {
    const list = Array.isArray(messages) ? messages : [];
    if (!cid) return list;
    return list.filter((m) => cidOf(m) === String(cid));
  }

  /**
   * 进会话那一刻的未读快照。
   * @returns {Set<string>} entryId 集合（**只有进入前就未读的**）
   */
  function makeSnapshot({ messages, cid } = {}) {
    const set = new Set();
    for (const m of msgsOf(messages, cid)) {
      if (m && m.read === false && m.entryId) set.add(String(m.entryId));
    }
    return set;
  }

  /**
   * 本次渲染**允许**标已读的 entryId 列表。
   * @param {Object} p
   * @param {Array} p.messages 当前消息（后端为准）
   * @param {Set<string>} p.snapshot 进入会话时的未读快照
   * @param {boolean} [p.enabled=true] 测试钩子：false ⇒ 一律不标（构造"未读"样本用）
   * @returns {string[]}
   */
  function pickUnreadToMark({ messages, snapshot, enabled = true } = {}) {
    if (!enabled) return [];
    if (!snapshot || typeof snapshot.has !== 'function') return [];
    const out = [];
    for (const m of Array.isArray(messages) ? messages : []) {
      if (!m || !m.entryId) continue;
      if (m.read !== false) continue;
      if (!snapshot.has(String(m.entryId))) continue;   // ★会话期间新到的信 ⇒ 不标
      out.push(String(m.entryId));
    }
    return out;
  }

  return { makeSnapshot, pickUnreadToMark };
});
