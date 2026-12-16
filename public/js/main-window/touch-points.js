/**
 * 假骨骼六点位（DESIGN-20260922-TOUCHMOOD §十三 · 批A）
 *
 * 雷定音原文：「给角色帮个假骨骼定六个点位，点击后会自动弹窗提示我们触碰了角色的哪个部位，
 *   然后做为文字输入填入输入框。**发送与否交给用户，避免误触**。」
 *
 * ★为什么不是像素：像素只能答「是不是她」，**答不了「是她哪个部位」**；
 *   而「避免误触」的真正防线是**「只填入、不发送」**这道用户确认门，不是命中精度
 *   ⇒ 轮廓/掩膜/像素/CORS 整条线退场（设计稿 §13.2）。
 *
 * ★六点位不用新造：`character.congenital.sixYao[].bodyCoordinate` 就是这根轴
 *   （真实数据恰 6 值·无手/臂/肩）；爻位→point→channel 有活实现 `hexagramDeriver.js:140-147`。
 *
 * ★坐标为**归一化**（0~1，相对立绘元素框）——照 `scene-editor/waypoint.js` 的 `toNormalized` 先例。
 * ★锚：backend/tests/mood-badge-gesture.test.js（G2 系列·先红后绿）
 */

// ==TOUCH_POINTS_PURE_BEGIN==
/**
 * 六点位 —— **自上而下**（上爻在最上、初爻在最下），与六爻身体轴的竖直序一致。
 * - `bodyCoordinate` / `channel`：取自既有爻位→point→channel 表
 * - `action`：甲案「**动作由部位反推**」的默认文案（`{n}` 为角色名占位符）
 * - `x` / `y`：归一化坐标；★统一比例起步（假设立绘为全身·脚底对齐），逐角色微调口留批B
 */
const TOUCH_POINTS = [
  { yao: '上', bodyCoordinate: '首/顶',   channel: '发丝', x: 0.50, y: 0.06, action: '伸手摸了摸{n}的头' },
  { yao: '五', bodyCoordinate: '面/口',   channel: '眼神', x: 0.50, y: 0.16, action: '轻轻碰了碰{n}的脸颊' },
  { yao: '四', bodyCoordinate: '胸/背',   channel: '呼吸', x: 0.50, y: 0.34, action: '拍了拍{n}的背' },
  { yao: '三', bodyCoordinate: '腰/股',   channel: '转身', x: 0.50, y: 0.52, action: '扶了扶{n}的腰' },
  { yao: '二', bodyCoordinate: '小腿/膝', channel: '腿部', x: 0.50, y: 0.70, action: '碰了碰{n}的膝' },
  { yao: '初', bodyCoordinate: '足/踵',   channel: '步态', x: 0.50, y: 0.90, action: '蹲下碰了碰{n}的足踵' }
];

/**
 * 六爻**横向分带**判定：给归一化 y，返回**最近**的一爻。
 *
 * ★判定几何（2026-09-22 Playwright 实测修正）：
 * - 判定**承载** = 居中的 `.character-bodyband`（CSS）⇒ **x 由几何保证**，此处只需按 `y` 归属；
 * - ★**全高无死区**：任一 y 必归到最近的一爻（「六条横向分带铺满全身」）。
 *   旧版为「六个小圆点 + 半径 0.07」⇒ 实测触达面只有正中 **±38px 窄柱**（点肩/手臂全无反应），
 *   且判定挂在 `.character-figure` 这个 **45vw 大矩形**上 ⇒ 邻居重叠 **61px** 会被「吞」（死区）。
 *
 * @param {number} ny 归一化 y（相对身体带/立绘框高度）
 * @returns {Object} 最近的一爻（**必不为 null**——区外由身体带几何排除）
 */
function hitTestTouchBand(ny) {
  let best = TOUCH_POINTS[0];
  let bestDist = Infinity;
  for (const p of TOUCH_POINTS) {
    const d = Math.abs(ny - p.y);
    if (d < bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

/**
 * 触碰文案（填入对话输入框用；★调用方**只填不发**）。
 *
 * ★★**必须带角色名**（雷 2026-09-22 追加）：这不只是文案好看——多人场景下「她」指代不明，
 *   而**把角色名写进文本，就由文本自己承载了"摸的是谁"**，不再依赖任何字段
 *   （这正是边界暗卫那条「对象丢失：场景模式刻意不发 characterId ⇒ 无字段表达摸谁」的正解）。
 *   ⇒ 这是**通用的前端交互功能**：任何角色（银蕊 / 轩辕霓裳 / …）都走同一条链。
 *
 * @param {Object} point 六点位之一
 * @param {string} [characterName] 角色名；缺失时退回「她」
 */
function buildTouchText(point, characterName) {
  const name = characterName || '她';
  return `（我${String(point.action).replace('{n}', name)}）`;
}

/** 六爻位序（初→上），用于「位键查不到时按数组序兜底」 */
const YAO_ORDER = ['初', '二', '三', '四', '五', '上'];

/**
 * 爻位名 → **位键**。
 * ★判例（**初/上 取首字，其余取末字**）：依据 `backend/services/hexagramDeriver.js:364-368`
 *   —— 那是 QMZ-20260920-001「六爻相核中间四爻全空」的修复：`position.charAt(0)` 对
 *   九二/六三… 会取到「九/六」（阴阳），与键表（初/二/三/四/五/上）全 miss。
 *   ⇒ 初九 → 初 ／ 九二 → 二 ／ 上六 → 上。
 *
 * ★登记（会典 85 §一①「同一语义多处实现」）：本规则现存在于**两处**
 *   （后端 `hexagramDeriver.js` + 本模块）。前后端不同运行时，暂不抽共享常量；
 *   ★**若日后调整爻位词表或提取规则，两处必须同改**（本条注释即为同改提醒）。
 */
function yaoKeyOfPosition(position) {
  const p = String(position || '').trim();
  if (!p) return '';
  if (p[0] === '初' || p[0] === '上') return p[0];   // 初九 → 初 ／ 上六 → 上
  return p[p.length - 1];                            // 九二 → 二 ／ 六三 → 三
}

/**
 * ★甲案（设计稿 §十六）：取「**该角色该爻的身体物证**」——不同位置读到的是**她自己的档案**。
 *
 * 数据源：`character.congenital.sixYao[].physicalDetail`
 *   （世界模板实测：4 角色 × 6 爻**全部有值**；但**允许为空** ⇒ 见下方降级。）
 *
 * ★**降级纪律：查不到就返回 `null`，绝不编造**（物证是她的身体史，编不出来）。
 *
 * @param {Array} sixYao 角色的 `congenital.sixYao`
 * @param {string} yaoChar 位键（初/二/三/四/五/上）
 * @returns {{position:string, bodyCoordinate:string, text:string}|null}
 */
function evidenceForYao(sixYao, yaoChar) {
  if (!Array.isArray(sixYao) || !sixYao.length) return null;

  let hit = sixYao.find(y => yaoKeyOfPosition(y && y.position) === yaoChar);
  if (!hit) {
    const i = YAO_ORDER.indexOf(yaoChar);
    if (i >= 0 && sixYao[i]) hit = sixYao[i];        // 兜底：按数组序（世界模板序即 初→上）
  }
  if (!hit) return null;

  const text = String(hit.physicalDetail || '').trim();
  if (!text) return null;                            // ★物证为空 ⇒ 降级（不编造）

  return {
    position: hit.position || '',
    bodyCoordinate: hit.bodyCoordinate || '',
    text
  };
}

/** 物证摘要（toast 用·截断）；★只截显示，不改数据 */
function summarizeEvidence(text, max = 28) {
  const t = String(text || '').trim();
  if (!t) return '';
  return t.length > max ? t.slice(0, max) + '…' : t;
}
// ==TOUCH_POINTS_PURE_END==

export {
  TOUCH_POINTS,
  hitTestTouchBand,
  buildTouchText,
  YAO_ORDER,
  yaoKeyOfPosition,
  evidenceForYao,
  summarizeEvidence
};
