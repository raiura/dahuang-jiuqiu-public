/**
 * directorClaimGate —— F-42 批7 · **导演自由文本事实声明（C-lite 甲案）** 声明契约 / 回映 / 高风险审计。
 *
 * ── 令源 ──────────────────────────────────────────────────────────────────────
 *   `docs/运志/TD-20261127-DIRECTOR-CLAIMS_导演自由文本事实声明_C-lite_施工令.md` §八（雷定：先 observe 后 enforce）
 *   `docs/运志/DESIGN-20261126-OUTPUTPROVENANCE_...md` §七 C-lite / §八 OP-7
 *
 * ── 做什么（其余一律不做）────────────────────────────────────────────────────
 *   ① `extract(rawText)`：剥离导演正文后的机器块 `[[CLAIMS_BEGIN]]…[[CLAIMS_END]]`，
 *      返回**干净正文** + 块状态（parsed|missing|bad|stripped）+ 原始声明数组。块**绝不**留在正文里。
 *   ② `evaluate({rawText, sourceText, parsedSegments, parseFn})`：
 *      - 用**剥离后正文**交给既有 `ResponseParser.parse`（或调用方注入 parsedSegments/parseFn）；
 *      - 段声明必须覆盖每一段（index 0..N-1 唯一、无越界/重号）、kind 封闭、as 封闭；
 *      - `fact` 必填 `evidence`，且必须是 `sourceText`（导演**实收 prompt**）的**逐字子串**；
 *      - 复用 `unsourcedDetailDetector.auditHighRiskThought` 做高风险审计：
 *        任何 `supported===false` 的 actor/event/quantity/firstPerson finding 都是缺口
 *        （fact/nonFact 都不许洗白；合法修辞按 detector 既有口径 = 不产 finding ⇒ 可过）。
 *   ③ `decide({rawText, sourceText, mode, parseFn})`：把「观察/强制」两态收在一处（dialogueService 只调它），
 *      便于单测直接验「observe 不拒 / enforce 拒且不吐正文」。
 *
 * ── 天花板（必须与文档同口径，不许含糊）────────────────────────────────────────
 *   ★本件是 **C-lite 最小域**：`evidence` 回指**导演实收输入**（不是本档 sourceIds/源牌），
 *     所以它 **强于无声明、弱于真正的 source 蕴含**——只证明「这段文字能在输入里逐字找到」，
 *     **不冒充全语义裁判**，也不证明段内每个词都有源（段内偷带仍是文档已列盲区）。
 *   ★**绝不新造 sourceIds/源牌**：本版不写 `provenance.refs`，不把 evidence 映射成任何假 id。
 *   ★只判契约，不生成/不落库：本文件零 IO、零日志、零 AI、零 DB（探针由调用方打）。
 *
 * ── 开关（三态，单源在此）──────────────────────────────────────────────────────
 *   `DIRECTOR_CLAIMS=off|observe|enforce`（显式值优先）；
 *   缺省：一律 **off**（2026-12-25 雷定 L-06-A；此前非 test 缺省 observe，但 11-27 实测产块 0/6、令文 §九原定 off 回滚，
 *   长挂 observe 只产生误导契约与 token 开销）。显式设 `off|observe|enforce` 仍逐值生效（代码与测试保留）。
 *   `off` ⇒ Prompt 契约零增量、Gate 不运行（旧自由文本行为逐字保留）。
 *
 * @module services/directorClaimGate
 */

'use strict';

const ResponseParser = require('./responseParser');
const { auditHighRiskThought } = require('./unsourcedDetailDetector');

const BLOCK_BEGIN = '[[CLAIMS_BEGIN]]';
const BLOCK_END = '[[CLAIMS_END]]';

/** 声明种类（封闭）；高风险事实不得标 nonFact。 */
const CLAIM_KINDS = ['fact', 'nonFact'];
/** 声明模态（封闭）；`as` 可缺省，但给了就必须合法（fact 建议给「亲历」，本版不强制）。 */
const CLAIM_MODES = ['亲历', '听说', '推断', '想象', '修辞'];

/** 开关值（封闭）。 */
const CLAIM_GATE_MODES = ['off', 'observe', 'enforce'];

const MODE_OFF = 'off';
const MODE_OBSERVE = 'observe';
const MODE_ENFORCE = 'enforce';

/** 拒收错误码（dialogueService 在 VRC/save/展示/封珠前抛它）。 */
const REJECT_CODE = 'DIRECTOR_CLAIMS_REJECTED';

/**
 * 读开关（唯一来源；ScriptwriterAgent 的 Prompt 契约与 dialogueService 的 Gate 共用）。
 * 非法显式值 ⇒ 回落缺省（不在纯函数里打日志，避免单测噪音）。
 * @returns {'off'|'observe'|'enforce'}
 */
function resolveMode() {
  const explicit = String(process.env.DIRECTOR_CLAIMS || '').trim().toLowerCase();
  if (CLAIM_GATE_MODES.includes(explicit)) return explicit;
  // 2026-12-25 雷定 L-06-A：缺省一律 off（test 与非 test 一致）；显式 observe/enforce 仍可开
  return MODE_OFF;
}

/** 是否无块（两种标记都没出现）。 */
function hasAnyMarker(raw) {
  return raw.includes(BLOCK_BEGIN) || raw.includes(BLOCK_END);
}

/**
 * 审计素材清洗（B3·P3 返工）：导演 prompt 里的**玩家输入 = 不是叙事事实源**。
 * 玩家问「茶肆火熄了吗？」不得让导演答「火熄了。」被判有源；输出格式契约/示例里的词同理。
 * 故在构造审计素材时剔除：
 *   · `【玩家输入】…` 整行（playerMessage）；
 *   · `【输出格式契约】`（含其后的示例）及其之后全部内容——声明契约 `[[CLAIMS_BEGIN]]…` 也在其后；
 *   · 任何残留 CLAIMS 机器块/标记（防自产自收）。
 * 其余段（场景/天象/感知/记忆/世界层等）保留 = 导演真实收到的世界素材。
 * ★诚实边界：这是**文本剔除**，不是"理解语义"——被剔除区之外仍可能夹带与本轮无关的旧素材（源本身的质量问题）。
 * @param {String} sourceText
 * @returns {String}
 */
function sanitizeSourceText(sourceText) {
  let text = String(sourceText == null ? '' : sourceText).replace(/\r\n?/g, '\n');
  // ① 玩家输入整行（消息可能多行：截到下一个段落标题或文末）
  text = text.replace(/【玩家输入】[\s\S]*?(?=\n【|$)/g, '');
  // ② 输出格式契约及其之后（示例 + 声明契约都在其后）——从契约标题起整段丢弃
  const contractAt = text.indexOf('【输出格式契约】');
  if (contractAt >= 0) text = text.slice(0, contractAt);
  // ③ 任何 CLAIMS 机器块/标记（防御性；正常已被 ② 覆盖）
  text = text.replace(/\[\[CLAIMS_BEGIN\]\][\s\S]*?\[\[CLAIMS_END\]\]/g, '');
  text = text.split(BLOCK_BEGIN).join('').split(BLOCK_END).join('');
  return text.trim();
}

/**
 * 剥离块接缝两侧的空白：块通常独占一块「行」，删掉后上下各留一个换行。
 * 只收拾接缝/首尾，不折叠正文内部空行（不改变 ResponseParser 的分段语义）。
 */
function stripSeam(text) {
  let out = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  out = out.replace(/^[ \t]*\n/, '');   // 块在开头 ⇒ 去掉留下的首行空行
  out = out.replace(/\n[ \t]*$/, '');   // 块在末尾 ⇒ 去掉留下的尾行空行
  out = out.replace(/\n{3,}/g, '\n\n'); // 接缝双倍空行收敛为段落分隔（仍 ≥2 ⇒ 解析段界不变）
  return out.trim();
}

/**
 * 剥离声明块。
 * @param {String} rawText - AI 原始返回
 * @returns {{cleanText:String, blockStatus:'parsed'|'missing'|'bad'|'stripped', declarations:Array, rawBody:String}}
 *   · parsed   = 成对标记 + JSON 合法 + `segments` 是数组
 *   · missing  = 两种标记都没有（cleanText 原样返回）
 *   · bad      = 成对标记但 JSON 坏/形状坏（块仍从正文剥离，防机器块漏给玩家）
 *   · stripped = 只有半个标记（成对失败；标记从正文剥离，按坏块处理）
 */
function extract(rawText) {
  const raw = String(rawText == null ? '' : rawText);
  if (!hasAnyMarker(raw)) {
    return { cleanText: raw, blockStatus: 'missing', declarations: [], rawBody: '' };
  }

  const beginAt = raw.indexOf(BLOCK_BEGIN);
  const endAt = beginAt >= 0 ? raw.indexOf(BLOCK_END, beginAt + BLOCK_BEGIN.length) : -1;

  // 只有半个标记 ⇒ 剥掉可确定的标记/残块，标记为 stripped（缺成对标记 ⇒ 不可用，按坏块 fail-closed）。
  //   · 只有 BEGIN（典型：生成被截断）⇒ BEGIN 之后全是残块，整段丢弃，正文取 BEGIN 之前；
  //   · 只有 END（BEGIN 丢失）⇒ 无法确定块起于何处，只剥 END 标记本身，留待 evaluate 判 bad_block。
  if (beginAt >= 0 && endAt < 0) {
    return { cleanText: stripSeam(raw.slice(0, beginAt)), blockStatus: 'stripped', declarations: [], rawBody: '' };
  }
  if (beginAt < 0) {
    // 只有 END（BEGIN 丢失）：无法确定残块起于何处 ⇒ fail-closed 到**空正文**
    //   （B4：宁可 observe 也不把机器块/坏 JSON 漏进展示/珠；enforce 另按 bad_block 拒）。
    return { cleanText: '', blockStatus: 'stripped', declarations: [], rawBody: '' };
  }

  // 成对块：先把**所有**成对块从正文剥掉（多块/重复块也不许留进正文），再按第一块判 JSON。
  //   多块 = 契约违规（同一轮不得出两份声明）⇒ 判 bad（fail-closed；声明该信哪份不可猜）。
  const pairRe = /\[\[CLAIMS_BEGIN\]\]([\s\S]*?)\[\[CLAIMS_END\]\]/g;
  const pairs = [...raw.matchAll(pairRe)];
  const rawBody = String((pairs[0] && pairs[0][1]) || '').trim();
  // ★B7 粘连处理：块与正文同行（如 `正文甲[[CLAIMS_BEGIN]]…[[CLAIMS_END]]正文乙`）时，
  //   直接删块会把「甲」「乙」粘成一个词 ⇒ 两侧都是非空白字符时补段落分隔。
  let strippedBody = raw.replace(pairRe, (match, _body, offset, whole) => {
    const before = String(whole || '').slice(offset - 1, offset);
    const after = String(whole || '').slice(offset + match.length, offset + match.length + 1);
    const glued = before && after && !/\s/.test(before) && !/\s/.test(after);
    return glued ? '\n\n' : '';
  });
  // 成对剥离后若还剩孤立标记（如 END 先于 BEGIN 出现等畸形）一并剥掉，确保机器块零残留。
  strippedBody = strippedBody.split(BLOCK_BEGIN).join('').split(BLOCK_END).join('');
  const cleanText = stripSeam(strippedBody);

  if (pairs.length > 1) {
    return { cleanText, blockStatus: 'bad', declarations: [], rawBody };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(rawBody);
  } catch (_) {
    return { cleanText, blockStatus: 'bad', declarations: [], rawBody };
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.segments)) {
    return { cleanText, blockStatus: 'bad', declarations: [], rawBody };
  }
  return { cleanText, blockStatus: 'parsed', declarations: parsed.segments, rawBody };
}

/** 统计辅助：把查找结果压成唯一诊断码（探针/错误里只带码，不带正文）。 */
function uniqueCodes(gaps) {
  const out = [];
  for (const g of gaps) if (g && g.code && !out.includes(g.code)) out.push(g.code);
  return out;
}

/**
 * 判一段声明是否要求「事实」。
 * `fact` 必须 evidence；`nonFact` 可无 evidence。别的 kind 直接 invalid_kind。
 */
function checkDeclarationShape(decl, segCount, seen) {
  const gaps = [];
  if (!decl || typeof decl !== 'object' || Array.isArray(decl)) {
    return { gaps: [{ code: 'invalid_kind', segmentIndex: null, detail: 'declaration_not_object' }], index: null };
  }
  const rawIndex = decl.index;
  const indexValid = Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < segCount;
  if (!indexValid) {
    gaps.push({ code: 'out_of_range', segmentIndex: Number.isInteger(rawIndex) ? rawIndex : null });
  } else if (seen.has(rawIndex)) {
    gaps.push({ code: 'duplicate_index', segmentIndex: rawIndex });
  } else {
    seen.add(rawIndex);
  }
  const kind = decl.kind;
  if (!CLAIM_KINDS.includes(kind)) gaps.push({ code: 'invalid_kind', segmentIndex: indexValid ? rawIndex : null });
  // as 可缺省；给了就必须在封闭集内（fact 建议给，本版不因为缺 as 直接判缺口）。
  if (decl.as !== undefined && decl.as !== null && decl.as !== '' && !CLAIM_MODES.includes(decl.as)) {
    gaps.push({ code: 'invalid_as', segmentIndex: indexValid ? rawIndex : null });
  }
  return { gaps, index: indexValid ? rawIndex : null, kind };
}

/**
 * 评估一次导演返回的声明块（纯函数；不抛、不改外部状态）。
 *
 * @param {Object} p
 * @param {String} p.rawText - AI 原始返回（含机器块）
 * @param {String} p.sourceText - **导演实收 prompt**（evidence 逐字回指的素材/输入；评估前经 sanitizeSourceText 剔除玩家输入/格式契约区）
 * @param {Array} [p.parsedSegments] - 已解析展示段（`[{type,content}]`）；缺省用 parseFn(cleanText)
 * @param {Function} [p.parseFn] - 注入解析口（单测可桩）；缺省 ResponseParser.parse(cleanText)
 * @returns {{ok:Boolean, cleanText:String, parsedSegments:Array, declarations:Array, gaps:Array, stats:Object}}
 */
function evaluate({ rawText, sourceText = '', parsedSegments = null, parseFn = null } = {}) {
  const meta = extract(rawText);
  // ★B3（P3 返工）：审计素材先剔除玩家输入/输出格式契约/示例/CLAIMS 块——玩家问句不得当事实源。
  const source = sanitizeSourceText(sourceText);

  // 只消费既有解析口：不改 ResponseParser 本身（判例「不新造第二套解析」）。
  let segments;
  try {
    if (Array.isArray(parsedSegments)) {
      segments = parsedSegments;
    } else {
      const parse = typeof parseFn === 'function' ? parseFn : (txt) => ResponseParser.parse(txt);
      segments = parse(meta.cleanText) || [];
    }
  } catch (_) {
    segments = [];
  }
  if (!Array.isArray(segments)) segments = [];

  const gaps = [];
  const declarations = Array.isArray(meta.declarations) ? meta.declarations : [];

  const stats = {
    blockStatus: meta.blockStatus,
    segmentCount: segments.length,
    declarationCount: declarations.length,
    declaredSegments: 0,
    undeclaredSegments: 0,
    factCount: 0,
    nonFactCount: 0,
    highRiskFindings: 0,
    highRiskUnsupported: 0,
    sourceChars: source.length,
    firstPersonAllowed: 0
  };

  // ① 块级闸：缺块/坏块/半块 ⇒ 一次缺口（与 §4「非 JSON/截断 ⇒ fail-closed」同口径）。
  if (meta.blockStatus === 'missing') {
    gaps.push({ code: 'missing_block' });
  } else if (meta.blockStatus === 'bad' || meta.blockStatus === 'stripped') {
    gaps.push({ code: 'bad_block' });
  }

  // ② 段回映：只有 parsed 块才做逐段声明校验（坏块已在 ① 记缺口，逐段全报只会淹掉真因）。
  //   B2（P3 返工）：记录「fact + 逐字 evidence + as=亲历」的段 —— 仅这类段的第一人称 finding 可豁免。
  const verifiedExperience = new Set();
  const asByIndex = new Map();
  if (meta.blockStatus === 'parsed') {
    const seen = new Set();
    for (const decl of declarations) {
      const shape = checkDeclarationShape(decl, segments.length, seen);
      gaps.push(...shape.gaps);
      if (shape.index == null) continue;
      asByIndex.set(shape.index, decl.as);

      if (decl.kind === 'fact') {
        stats.factCount += 1;
        // ★B7：fact 的 as 必须可消费——fact 不得用「想象/修辞」自贴标签（否则等于用 nonFact 洗白却拿 fact 待遇）。
        if (decl.as === '想象' || decl.as === '修辞') {
          gaps.push({ code: 'fact_as_conflict', segmentIndex: shape.index, detail: `fact_as:${decl.as}` });
        }
        const evidence = typeof decl.evidence === 'string' ? decl.evidence : '';
        if (!evidence.trim()) {
          gaps.push({ code: 'fact_without_evidence', segmentIndex: shape.index });
        } else if (source.indexOf(evidence) < 0) {
          // 逐字子串（令 §8.2）：evidence 必须能在**清洗后**导演实收输入里原样找到（B3：玩家输入/契约区不算源）。
          gaps.push({ code: 'evidence_not_verbatim', segmentIndex: shape.index });
        } else if (decl.as === '亲历') {
          verifiedExperience.add(shape.index);
        }
      } else if (decl.kind === 'nonFact') {
        stats.nonFactCount += 1;
      }
    }

    for (let i = 0; i < segments.length; i += 1) {
      if (seen.has(i)) stats.declaredSegments += 1;
      else {
        stats.undeclaredSegments += 1;
        gaps.push({ code: 'missing_declaration', segmentIndex: i });
      }
    }
  } else {
    stats.undeclaredSegments = segments.length;
  }

  // ③ 高风险审计（每段都过，不因 nonFact/缺声明而跳过）：detector 说 supported===false ⇒ 缺口。
  //    ★复用既有 detector（令 §8.2），本件不另写一套识别规则；合法修辞若 detector 不产 finding 即可过。
  //    ★B2（P3 返工）：firstPerson 是 detector 的**恒 unsupported**项——合法亲历（**角色**：我看见你来了）
  //      由声明 `as:'亲历'` + 逐字 evidence 承担（与 unsourcedDetailDetector 注释同口径）；
  //      仅 firstPerson 豁免，event/actor/quantity 仍必须 detector 判有源（或不在素材里就红）。
  for (let i = 0; i < segments.length; i += 1) {
    const content = segments[i] && typeof segments[i].content === 'string' ? segments[i].content : '';
    if (!content.trim()) continue;
    const findings = auditHighRiskThought({ text: content, materialText: source });
    for (const f of findings) {
      stats.highRiskFindings += 1;
      if (f.supported === false) {
        const firstPersonCovered = f.kind === 'firstPerson'
          && asByIndex.get(i) === '亲历'
          && verifiedExperience.has(i);
        if (firstPersonCovered) {
          stats.firstPersonAllowed += 1;
          continue;
        }
        stats.highRiskUnsupported += 1;
        gaps.push({ code: 'high_risk_uncovered', segmentIndex: i, detail: `${f.kind}:${f.text}` });
      }
    }
  }

  return {
    ok: gaps.length === 0,
    cleanText: meta.cleanText,
    parsedSegments: segments,
    declarations,
    gaps,
    codes: uniqueCodes(gaps),
    stats
  };
}

/**
 * 把「判 + 用哪种正文」收成一处，供 dialogueService 直接消费（也便于单测）。
 *
 * @param {Object} p - 透传 evaluate（rawText/sourceText/parsedSegments/parseFn）+ `mode` 缺省读 resolveMode()
 * @returns {{mode:String, result:Object|null, textToParse:String|null, reject:Object|null}}
 *   · off     ⇒ 不判，原样交回 rawText（旧行为）
 *   · observe ⇒ 不拒；缺块用 rawText，**块存在（含坏块/半块）一律只用剥离后正文**（B4：机器块不许漏进展示/珠）
 *   · enforce ⇒ !ok 时 reject（码 + **不带原正文**的消息），textToParse=null（调用方在 VRC/save/展示前抛）
 */
function decide({ rawText, sourceText = '', parsedSegments = null, parseFn = null, mode = null } = {}) {
  const claimMode = CLAIM_GATE_MODES.includes(mode) ? mode : resolveMode();
  const raw = String(rawText == null ? '' : rawText);
  if (claimMode === MODE_OFF) {
    return { mode: claimMode, result: null, textToParse: raw, reject: null };
  }
  const result = evaluate({ rawText: raw, sourceText, parsedSegments, parseFn });
  if (claimMode === MODE_ENFORCE && !result.ok) {
    const err = new Error('导演事实声明校验未通过，本轮已拒收');
    err.code = REJECT_CODE;
    err.directorClaimCodes = result.codes;   // 只带码，不带正文/声明原文
    return { mode: claimMode, result, textToParse: null, reject: err };
  }
  // ★B4（P3 返工）：observe 也必须剥块——缺块才用 raw；块存在但坏/半块也只用**不含机器块的正文**，
  //   绝不把 `[[CLAIMS_BEGIN]]`/坏 JSON 漏进展示/珠（无法可靠剥离时 extract 已 fail-closed 到空正文）。
  const textToParse = result.stats.blockStatus === 'missing' ? raw : result.cleanText;
  return { mode: claimMode, result, textToParse, reject: null };
}

/**
 * 接线级入口（B1·P3 返工）：把「判 + 风险处置」收在一处，**enforce 下含 Gate 自身异常一律 fail-closed**。
 * dialogueService 只调本函数；本函数保证：
 *   · off     ⇒ 原样回 raw（旧行为）；
 *   · observe ⇒ 闸自身异常只返回 `observeError`（调用方 warn 后继续旧行为），声明块仍按 decide 剥离；
 *   · enforce ⇒ 任一缺口/Gate 自身异常都抛 `DIRECTOR_CLAIMS_REJECTED`（消息/codes 不带原正文）。
 * @returns {{mode:String, result:Object|null, textToParse:String|null, observeError:Error|null}}
 * @throws {Error} code=DIRECTOR_CLAIMS_REJECTED（仅 enforce）
 */
function applyGate({ rawText, sourceText = '', parsedSegments = null, parseFn = null, mode = null } = {}) {
  const claimMode = CLAIM_GATE_MODES.includes(mode) ? mode : resolveMode();
  const makeFailClosed = () => {
    const fail = new Error('导演事实声明校验异常，本轮已拒收');
    fail.code = REJECT_CODE;
    fail.directorClaimCodes = ['gate_error'];
    return fail;
  };
  let raw;
  try {
    raw = String(rawText == null ? '' : rawText);
  } catch (e) {
    if (claimMode === MODE_ENFORCE) throw makeFailClosed();
    return { mode: claimMode, result: null, textToParse: '', observeError: e };
  }
  if (claimMode === MODE_OFF) {
    return { mode: claimMode, result: null, textToParse: raw, observeError: null };
  }
  try {
    const d = decide({ rawText: raw, sourceText, parsedSegments, parseFn, mode: claimMode });
    if (d.reject) throw d.reject;   // ★enforce 缺口必须真的抛（不许只记数后继续）
    return { mode: claimMode, result: d.result, textToParse: d.textToParse, observeError: null };
  } catch (err) {
    if (err && err.code === REJECT_CODE) throw err;
    if (claimMode === MODE_ENFORCE) throw makeFailClosed();
    return { mode: claimMode, result: null, textToParse: raw, observeError: err || new Error('gate_error') };
  }
}

/** Prompt 契约文本（单源：ScriptwriterAgent 只调它追加，禁止在 Agent 里手抄第二份）。 */
function buildPromptContract() {
  return [
    '',
    '【事实声明契约】（本轮输出必须遵守；不遵守将被系统判为不合格）',
    `在叙事正文全部写完之后，另起一行写 ${BLOCK_BEGIN}，下一行写一行合法 JSON，再另起一行写 ${BLOCK_END}。`,
    'JSON 形状：{"segments":[{"index":0,"kind":"fact|nonFact","as":"亲历|听说|推断|想象|修辞","evidence":"该段在输入原文中可逐字找到的片段"}]}',
    '规则：',
    '1. index 指解析后的展示段序（按空行分段；旁白、动作、环境描写也算段），从 0 开始，必须覆盖每一段、不得重号、不得越界；',
    '2. kind 只能取 fact 或 nonFact。fact = 本轮叙事新增的**事实**（在场者说过/发生过的具体事、人物、数字、动作）；nonFact = 情绪、寒暄、氛围、合法修辞（比喻/拟人等）；',
    '3. kind=fact 时 evidence 必填，且必须是**你在输入原文中逐字复制的一段文字**（原样照抄，不得改写/概括/翻译）；kind=nonFact 可不填 evidence；',
    '4. 高风险事实（新出现的人物/事件/数量、第一人称亲历）不得标 nonFact 洗白——没有输入依据就不要写；',
    `5. ${BLOCK_BEGIN}…${BLOCK_END} 是机器块，不属于叙事正文：不得把机器块或其内容写进正文，不得用它替代/续写剧情，正文必须能独立成篇；`,
    '6. **硬性**：不输出机器块、块不可解析、段未覆盖，本轮整轮不合格，会被系统拒收（不是只扣分）。',
    '示例（只示意格式，不要照抄内容）：',
    BLOCK_BEGIN,
    '{"segments":[{"index":0,"kind":"nonFact","as":"修辞","evidence":""},{"index":1,"kind":"fact","as":"亲历","evidence":"输入原文逐字片段"}]}',
    BLOCK_END
  ].join('\n');
}

module.exports = {
  BLOCK_BEGIN,
  BLOCK_END,
  CLAIM_KINDS,
  CLAIM_MODES,
  CLAIM_GATE_MODES,
  REJECT_CODE,
  resolveMode,
  extract,
  sanitizeSourceText,
  evaluate,
  decide,
  applyGate,
  buildPromptContract
};
