/**
 * 传音·时间洞呈现（纯函数区 · `TD-20261008-VOICE-BEAD` B7）
 *
 * ── 为什么需要（本模块存在的理由·`会典 89 §四-3`「世界不撒谎」）──────────────────
 *   传音的**全部意义**在于「她不必追上他，她只需让话追上他」（`会典 89 §〇`）。
 *   ⇒ 玩家读到的每一句话都**天然带着一个时间差**：那是她**说**的时候，不是玩家**看**的时候。
 *   ★而首版气泡显示的是**原始到达辰数字**（`辰 5486395784`）—— 玩家既读不懂，
 *     更糟的是它让"辰"看起来像"现在" ⇒ **世界在撒谎**（她明明是一辰前说的）。
 *
 * ── 本文件只做三件事（★零后端 · 零判定 · 纯呈现）────────────────────────────────
 *   ① 把 (发出辰/到达辰, 当前辰) 折算成**人话**（"刚刚" / "一辰前" / "三日前"）
 *   ② 把 `kind` 折成**中文标签**（她捎来一件物 / 她邀你同往 / 回执 / 语音）
 *   ③ 把 `payload` 折成**一行摘要**（物名 / 邀约去处 / …）★**不解析未知键**（宁缺勿造）
 *
 * ★纪律（判例 ④ 不顺手改既有语义）：
 *   · 本模块**不**改 `channel`/`read`/`content` 的任何语义，只**新增**呈现。
 *   · `kind` 缺省（旧珠 / 未接线）⇒ 走 `'text'` **不显示标签**（保持首版观感）。
 *   · `payload` 缺省 ⇒ 摘要是空串（**不显示空行**）。
 *   · ★当前辰由**后端唯一出处**给（收件箱回包 `nowChen`）—— 本模块**不折算历法**
 *     （`toTotalYears × 4320` 的权威在 `config/time-hierarchy` 一处·判例：权威表不复制）。
 *
 * ★锚约定（照 `emotion-source.js` 先例·`mood-badge-same-source.test.js:24-42`）：
 *   本文件中部以一对「PURE 区标记注释」包住**全部纯函数**，`export` 统一放文件末尾；
 *   ★PURE 区标记之间**不得出现 `export`**，否则切片锚会显式抛错而非静默假绿。
 *   ★★本头注**故意不写出标记原文**：首版头注把标记原文引了一遍 ⇒ 锚的 `indexOf` 命中了
 *      **头注里的那一份**（在真标记之前）⇒ 切片退化成几十字符的空壳 ⇒ 纯函数全部 `not defined`。
 *      （2026-10-08 当场抓获·★属"锚自身写法错"非被测对象错——本仓"留痕把工具弄瞎"同族）
 */

// ==MESSAGE_PRESENT_PURE_BEGIN==

/** 一辰 = 一时（本模块只按"辰"计数，**不碰历法常量**） */
const CHEN_PER_DAY = 12;

/** ★`kind` → 中文标签（★缺省 `'text'` 无标签；未知 kind **原样回退**，不冒充） */
const KIND_LABEL = {
    text: '',
    item: '捎来一件物',
    invite: '邀你同往',
    receipt: '回执',
    voice: '语音'
};

/** 中文小数字（只到十；超过则用阿拉伯数字——★不硬造"廿/卅"） */
const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
function cnNum(n) {
    const v = Math.max(0, Math.floor(Number(n) || 0));
    return v <= 10 ? CN_NUM[v] : String(v);
}

/**
 * ★「多久以前」——传音的时间洞（纯函数·可单测）
 * @param {Number|null} fromChen 事件辰（**优先 `sentAtChen`**：她**说**话的时刻）
 * @param {Number|null} nowChen  当前辰（后端回包 `nowChen`）
 * @returns {String} '' | '刚刚' | '一辰前' | '半日前' | '三日前' | '很久以前'
 *   ★取不到任一侧 ⇒ **空串**（宁可不说，不许瞎说 —— `元册 30`）
 */
function formatTimeGap(fromChen, nowChen) {
    if (fromChen == null || nowChen == null) return '';
    const a = Number(fromChen);
    const b = Number(nowChen);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return '';
    const gap = b - a;
    if (gap <= 0) return '刚刚';                      // 同辰 / "未来"的信（留痕可能如此）⇒ 不说"以前"
    if (gap === 1) return '一辰前';
    if (gap < CHEN_PER_DAY) return cnNum(gap) + '辰前';
    const days = Math.floor(gap / CHEN_PER_DAY);
    if (days === 1) return '半日前';                   // 一辰=一时 ⇒ 12 辰 = 半日
    if (days < 30) return cnNum(days) + '日前';
    if (days < 360) return '月余前';
    return '很久以前';
}

/** ★`kind` 标签（未知 kind ⇒ **原样回退**，不冒充成"文字"） */
function kindLabel(kind) {
    const k = String(kind == null ? 'text' : kind);
    if (Object.prototype.hasOwnProperty.call(KIND_LABEL, k)) return KIND_LABEL[k];
    return k ? '〔' + k + '〕' : '';
}

/**
 * ★`payload` → **一行摘要**（★只认已知键；未知键一律**不解析**，宁缺勿造）
 * @returns {String} 无可用信息 ⇒ 空串
 */
function payloadSummary(kind, payload) {
    if (!payload || typeof payload !== 'object') return '';
    const pick = (v) => (v == null ? '' : String(v).trim());
    switch (String(kind == null ? '' : kind)) {
        case 'item': {
            const name = pick(payload.itemName || payload.name);
            const n = Number(payload.count);
            return name ? '（' + name + (Number.isFinite(n) && n > 1 ? ' ×' + n : '') + '）' : '';
        }
        case 'invite': {
            const where = pick(payload.sceneName || payload.sceneId);
            return where ? '（往 ' + where + '）' : '';
        }
        case 'receipt':
            return pick(payload.about) ? '（关于「' + pick(payload.about) + '」）' : '';
        case 'voice':
            return pick(payload.durationSec) ? '（' + pick(payload.durationSec) + ' 秒）' : '';
        default:
            return '';
    }
}

/**
 * ★组装一个气泡的**呈现模型**（纯函数·DOM 无关 ⇒ 可单测）
 * @param {Object} m 后端 `listInbox` 的一条（含 kind/payload/sentAtChen/arriveAtChen/channel/read…）
 * @param {Number|null} nowChen 当前辰
 * @returns {{label:String, summary:String, when:String, metaText:String, body:String}}
 */
function buildBubbleModel(m, nowChen) {
    const mm = m || {};
    const body = String(mm.content == null ? '' : mm.content);
    const label = kindLabel(mm.kind);
    const summary = payloadSummary(mm.kind, mm.payload);
    // ★"多久以前"优先看**发出辰**（她说话的时刻）；缺则退到达辰（旧珠没有 sentAtChen）
    const when = formatTimeGap(mm.sentAtChen != null ? mm.sentAtChen : mm.arriveAtChen, nowChen);
    // ★元信息行：信道 + 时间洞 + 来路。★不再显示裸辰数字（那正是首版的病）
    const parts = [];
    if (mm.channel) parts.push(String(mm.channel));
    if (when) parts.push(when);
    if (mm.originYaoChange && mm.originYaoChange.beadId) parts.push('来路:' + String(mm.originYaoChange.beadId));
    return { label: label, summary: summary, when: when, metaText: parts.join(' · '), body: body };
}

/**
 * ★★双向会话合并（2026-11-05 · 雷实机反馈「发出的字没被显示」）——
 *   `listInbox`（她的话）∪ `listSent`（我说的话）⇒ **一条按发出辰交织的会话线**。
 *   ★为什么放在本 PURE 区：`message-window.js` 活代码**禁止**触碰 `sentAtChen`/`arriveAtChen`
 *     （P8a 锚：时间字段的唯一合法出口是 `buildBubbleModel`/本模块）⇒ 排序只能在这里做。
 *
 * ★★TD-20261107-VOICE-B3FIX（雷 2026-11-07 14:56「对话的顺序混在一起了」·缺陷
 *   `BUG-20261107-VOICE-THREAD-ORDER`）：**同辰内按时刻交错**。
 *   ── 病（旧实现）：主键只有**辰序** ⇒ 同辰内全部相等；而初始数组是
 *     **inbox（她）全在前 + sent（你）全在后** ⇒ 稳定排序把"她的回信"永远排在你的话之前
 *     （真机：out 14:36 / out 14:48:35 / in 14:48:51 全同辰 ⇒ 显示成 in,out,out）。
 *   ── 修（三级键·方向不参与）：
 *     ① **辰序**（`sentAtChen` 优先，缺则 `arriveAtChen`·旧珠兼容·**不同辰语义不变**）
 *     ② **`createdAt` 毫秒**（同辰内按真实时刻交错）
 *     ③ **`entryId` 字符串**（稳定兜底·同输入同输出）
 *   ── ★缺 `createdAt` 时用 `entryId` 内嵌时间戳兜底（`entryId` 形如 `msg_<cid>_<chen>_<ms>`），
 *     **仍以 `createdAt` 为主**（有则不许被 entryId 覆盖）。
 * @param {Array} inbox `listInbox` 的行（她的话）
 * @param {Array} sent  `listSent` 的行（`direction:'out'` · 我发出的）
 * @returns {Array} 每行带 `direction`（`in`/`out`）的会话线（升序）
 */
function mergeThread(inbox, sent) {
    const side = (arr, dir) => (arr || []).map(m => ({ ...m, direction: dir }));
    const rows = [...side(inbox, 'in'), ...side(sent, 'out')];
    const t = (m) => Number(m.sentAtChen != null ? m.sentAtChen : (m.arriveAtChen != null ? m.arriveAtChen : 0));
    // ★② `createdAt` 毫秒（Date / 数值 / ISO 串都认；缺失 ⇒ NaN 交下一级）
    const createdMs = (m) => {
        const raw = m.createdAt;
        if (raw == null) return NaN;
        if (raw instanceof Date) return raw.getTime();
        if (typeof raw === 'number') return raw;
        const parsed = Date.parse(String(raw));
        return Number.isFinite(parsed) ? parsed : NaN;
    };
    // ★★缺 `createdAt` ⇒ 从 `entryId` 尾部内嵌时间戳兜底（`msg_<cid>_<chen>_<ms>`）
    const entryMs = (m) => {
        const id = String(m.entryId || '');
        const hit = id.match(/_(\d{10,})$/) || id.match(/(\d{13})/);
        return hit ? Number(hit[1]) : NaN;
    };
    const msOf = (m) => {
        const c = createdMs(m);
        if (Number.isFinite(c)) return c;
        const e = entryMs(m);
        return Number.isFinite(e) ? e : 0;
    };
    return rows.sort((a, b) => {
        const dChen = t(a) - t(b);
        if (dChen) return dChen;                       // ① 辰序（不同辰语义不变）
        const dMs = msOf(a) - msOf(b);
        if (dMs) return dMs;                           // ② 同辰按 createdAt 毫秒交错
        const ea = String(a.entryId || '');
        const eb = String(b.entryId || '');
        return ea < eb ? -1 : (ea > eb ? 1 : 0);       // ③ entryId 稳定兜底（方向不参与）
    });
}

/**
 * ★批2（TD-20261224-FRONTEND-SB2）：会话层「最近活动序值」——给名录容器组内排序用的纯排序键。
 *   ★只读既有 sentAtChen/arriveAtChen/createdAt（缺 createdAt 时退 entryId 内嵌毫秒作同辰次序），
 *     零 DOM / 零网络 / 零历法换算 / 不改入参；返回可比较数值（越大 = 越近）；空或全无辰序 ⇒ 0。
 * @param {Array} inbox 该会话她的话
 * @param {Array} sent  该会话我发出的
 * @returns {Number}
 */
function threadActivityKey(inbox, sent) {
    const rows = [...(Array.isArray(inbox) ? inbox : []), ...(Array.isArray(sent) ? sent : [])];
    const chenOf = (m) => {
        if (!m) return null;
        const raw = m.sentAtChen != null ? m.sentAtChen : m.arriveAtChen;
        if (raw == null) return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
    };
    const msOf = (m) => {
        if (!m) return 0;
        const raw = m.createdAt;
        if (raw instanceof Date) {
            const t = raw.getTime();
            return Number.isFinite(t) ? t : 0;
        }
        if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
        if (raw != null) {
            const parsed = Date.parse(String(raw));
            if (Number.isFinite(parsed)) return parsed;
        }
        const id = String(m.entryId || '');
        const hit = id.match(/_(\d{10,})$/) || id.match(/(\d{13})/);
        return hit ? Number(hit[1]) : 0;
    };
    let bestChen = null;
    let bestMs = 0;
    for (const row of rows) {
        const chen = chenOf(row);
        if (chen == null) continue;
        const ms = msOf(row);
        if (bestChen == null || chen > bestChen || (chen === bestChen && ms > bestMs)) {
            bestChen = chen;
            bestMs = ms;
        }
    }
    if (bestChen == null) return 0;
    const within = bestMs > 0 ? (bestMs % 3600000) / 3600000 : 0;
    return bestChen + within;
}

// ==MESSAGE_PRESENT_PURE_END==

export { CHEN_PER_DAY, KIND_LABEL, formatTimeGap, kindLabel, payloadSummary, buildBubbleModel, mergeThread, threadActivityKey };
