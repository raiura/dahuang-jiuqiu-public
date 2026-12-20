/**
 * AIVOICE · voice-service.js
 * 前端配音播放器 + 本地缓存（单例）· 事件驱动解耦
 *
 * P2+ 接口位（雷定音 2026-09-09·后放·只留注释）：
 *   1. 输入通道抽象：播放器/缓存层不绑定「文本→声音」单向——预留玩家语音输入事件口
 *      （AudioWorklet/MediaRecorder → ASR），未来加 voice-input 通道。
 *   2. provider 层可扩端到端：voiceConfig.provider 已是抽象——未来加端到端语音
 *      （豆包/MiniMax Realtime）只增 provider 实现。
 *
 * 段加载顺序：speakerName→state.characters 匹配→visual.voice.voiceId → 无→后端 defaultVoice
 *   → 无/失败→原生 SpeechSynthesis → 静音（Y5 fallback 链）。
 */
import { state, setState } from './state.js?v=70';
import { voiceApi } from './api.js?v=70';

// 情绪 → 自然语言风格指令（AV-5·P0 兜底；参考用——**权威应用方为后端 voice.js**·voice-service 只透传原始 emotion）
// 注：曾误用 MiMo 中文行内标签 `(开心)`（设计文档未实证），MiMo 不认→当字面读出→"语音混乱"。
// 已改为"风格指令放 user 消息 + 干净文本放 assistant"（MiMo 官方实证 2026-09-09）。文档 §3.2 同步。
export const EMOTION_LABEL = {
  '平静': '平静地朗读', '开心': '以开心、轻快的语气朗读', '高兴': '以开心、轻快的语气朗读', '快乐': '以开心、轻快的语气朗读',
  '生气': '以愤怒、压抑的语气朗读', '愤怒': '以愤怒、压抑的语气朗读',
  '悲伤': '以悲伤、低落的语气朗读', '难过': '以悲伤、低落的语气朗读', '伤心': '以悲伤、低落的语气朗读',
  '惊讶': '以惊讶、意外的语气朗读', '惊奇': '以惊讶、意外的语气朗读',
  '受伤': '以委屈、带着哽咽的语气朗读', '痛苦': '以委屈、带着哽咽的语气朗读',
  '害羞': '以害羞、内敛、轻柔的语气朗读', '羞涩': '以害羞、内敛、轻柔的语气朗读',
  '严肃': '以严肃、沉稳、郑重的语气朗读', '凝重': '以严肃、沉稳、郑重的语气朗读', '认真': '以严肃、沉稳、郑重的语气朗读',
  // 8 键英文（VRC base_emotion 权威枚举兜底）
  'calm': '平静地朗读', 'happy': '以开心、轻快的语气朗读', 'angry': '以愤怒、压抑的语气朗读', 'sad': '以悲伤、低落的语气朗读',
  'surprise': '以惊讶、意外的语气朗读', 'hurt': '以委屈、带着哽咽的语气朗读', 'shy': '以害羞、内敛、轻柔的语气朗读', 'serious': '以严肃、沉稳、郑重的语气朗读',
  // 旁白/中性
  '叙述': '', '中性': '', 'neutral': ''
};

// ── 播放器单例 ──
let audioEl = null;
let voiceEnabled = true;    // 角色档（ui-settings Voice 开关）
let narratorEnabled = true; // 旁白档（独立开关·★C1.5 起真正生效：ui-settings 翻转会调 refreshSettings）
let lastPayload = null;     // 最近一次播放的段负载（GALGAME 式「🔊 重听」用）

/**
 * ★★TD-20261019-MOVE-QMZ C1.5：**播完回执**（不是队列）
 *
 * 【一句话】把"这一段结束了"如实说出去，带上调用方给的 `utteranceId`（认出"是哪一段"）。
 *
 * 【它当初为什么长出来】C1.5 的移动辰珠一息 N 段，N 个 `playSegment` 互相打断 ⇒ 只听得见最后一段；
 *   于是移动层在**派发方**排了一条"一段播完再下一段"的串行链，靠本回执推进。
 *
 * ★★【P5（2026-10-20 晚）之后：**本回执已无消费者**】
 *   雷实测「语音会自动往下播放，像是默认开启了 auto」⇒ 那条串行链**整条删除**
 *   （`movement-layer.js` 的 P5 墓碑段），唯一监听 `dialogue:voice-ended` 的地方随之消失。
 *   现在的配音节奏 = "显示一条派一次"（`displayDialogueItem`），不需要"等上一段播完"。
 *
 * ★【那为什么**不**把它一起删掉】（本批的判定，留档待裁）
 *   ① 它是**播放器"这一段落地了"的唯一出口**：删它要连带改 7 个终点分支 ＋ `waitPlaybackSettled`
 *      ＝ 一次"动共享层"的手术；而本批的任务边界是"删掉移动侧自己那条链"。
 *   ② 它没有代价：一个默认无人监听的事件，不发队列、不阻塞播放（`playSegment` 的事件口本来就不 await）。
 *   ③ 它的语义仍然正确且稀缺：将来要"播完驱动"（自动播放 / 重听闸 / 连播形态）只有这一个口。
 *   ⇒ ★**保留，但必须诚实**：本回执**当前不是**任何链路的承重件；谁要把它当承重件，先看这里。
 *   ⇒ ★登记为候裁：若长期无人消费，可整条撤（含 7 个 `emitVoiceEnded(...)` 与 `waitPlaybackSettled`）。
 *
 * 【什么时候发】所有**终点**都发：正常播完 / 抖动兜底（原生 TTS）/ 静音（档位关）/ 空文本 /
 *   无 key 静音 / 自动播放被拒 / 异常 —— 少发一条，"等回执"的那一方就会卡住。
 * @param {string} utteranceId 派发方给的段号（无人传 ⇒ ''）
 * @param {string} reason      'ended' | 'native' | 'muted' | 'empty' | 'silent' | 'blocked' | 'error' | 'stopped'
 */
function emitVoiceEnded(utteranceId, reason) {
  if (typeof document === 'undefined') return;
  document.dispatchEvent(new CustomEvent('dialogue:voice-ended', {
    detail: { utteranceId: utteranceId || '', reason: reason || 'ended' }
  }));
}

/**
 * 等当前音频**落地**（播完 / 出错 / 被打断都被视作"这一段结束了"）
 * 【为什么要收 'pause'/'emptied'】被下一段 `stopVoice()` 打断时不会触发 'ended'，
 *   只触发 'pause'（随后 'emptied'）。不收它们，被替换的那一段就永远不会"结束"。
 * 【为什么是 once + 手动移除】四个监听器里只会触发一个；不手动移除其余三个，
 *   反复播放会累积监听（内存与误触发都涨）。
 */
function waitPlaybackSettled(audio) {
  return new Promise((resolve) => {
    const settle = () => {
      audio.removeEventListener('ended', settle);
      audio.removeEventListener('error', settle);
      audio.removeEventListener('pause', settle);
      audio.removeEventListener('emptied', settle);
      resolve();
    };
    audio.addEventListener('ended', settle);
    audio.addEventListener('error', settle);
    audio.addEventListener('pause', settle);
    audio.addEventListener('emptied', settle);
  });
}


function ensureAudio() {
  if (!audioEl) {
    audioEl = new Audio();
    audioEl.preload = 'auto';
  }
  return audioEl;
}

// ── 本地缓存（IndexedDB 持久 + 内存热层·AV-7）──
// 200MB/档上限 + LRU 逐出普通对话；收藏/关键珠穿透位 cachePin（P1 UI 接入）。
// IndexedDB 不可用时降级纯内存（现有行为）。
const CACHE_LIMIT = 200 * 1024 * 1024;
// 缓存版本盐：TTS 管线变更（净化规则/情绪映射/音色）时 +1，作废旧音频，防命中旧"胡言乱语"产物
const VOICE_CACHE_VERSION = 5;
const memoryCache = new Map();   // key -> { url, size, t }  热层（会话内）
let memoryBytes = 0;
const pinned = new Set();        // 收藏/关键珠穿透位

// IndexedDB 持久层（key='dhjq_voice_cache'/'audio'·存 {key,url,size,t}）
let dbPromise = null;
function getDB() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open('dhjq_voice_cache', 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('audio')) db.createObjectStore('audio', { keyPath: 'key' });
        };
        req.onsuccess = (e) => resolve(e.target.result);
        req.onerror = () => { console.warn('[Voice] IndexedDB 打开失败:', req.error?.message); resolve(null); };
      } catch (err) { console.warn('[Voice] IndexedDB 异常:', err.message); resolve(null); }
    });
  }
  return dbPromise;
}
function idbOp(key, url, size, op) {
  return getDB().then(db => new Promise((resolve) => {
    if (!db) { resolve(op === 'get' ? null : false); return; }
    try {
      const mode = op === 'get' ? 'readonly' : 'readwrite';
      const tx = db.transaction('audio', mode);
      const store = tx.objectStore('audio');
      let req;
      if (op === 'get') req = store.get(key);
      else if (op === 'put') req = store.put({ key, url, size, t: Date.now() });
      else req = store.delete(key);
      req.onsuccess = () => resolve(op === 'get' ? (req.result || null) : true);
      req.onerror = () => resolve(op === 'get' ? null : false);
    } catch (e) { resolve(op === 'get' ? null : false); }
  }));
}
async function idbGetAll() {
  const db = await getDB();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('audio', 'readonly');
      const req = tx.objectStore('audio').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    } catch { resolve([]); }
  });
}

// 统一缓存键：voiceId 或 voiceDesign 或 speakerId（防两个 voicedesign 角色同文本撞键）
function cacheKey(speakerId, voiceDesign, voiceId, emotion, text) {
  const id = voiceId || voiceDesign || speakerId || 'anonymous';
  return `${VOICE_CACHE_VERSION}|${id}|${emotion || ''}|${text}`;
}

// 内存热层 → IndexedDB 持久层
async function cacheGet(key) {
  const mem = memoryCache.get(key);
  if (mem) { mem.t = Date.now(); return mem.url; }
  const rec = await idbOp(key, null, 0, 'get');
  if (rec) {
    memoryCache.set(key, rec);
    memoryBytes += (rec.size || 0);
    return rec.url;
  }
  return null;
}

// 写入：IndexedDB（持久）+ 内存热层 + 200MB LRU 逐出（非 pinned）
async function cacheSet(key, url, size) {
  await idbOp(key, url, size, 'put');
  memoryCache.set(key, { url, size, t: Date.now() });
  memoryBytes += size;
  await enforceLimit();
}

async function enforceLimit() {
  while (memoryBytes > CACHE_LIMIT) {
    let oldestKey = null, oldestT = Infinity;
    for (const [k, v] of memoryCache) {
      if (pinned.has(k)) continue;
      if (v.t < oldestT) { oldestT = v.t; oldestKey = k; }
    }
    if (!oldestKey) break; // 全部 pinned（极端）→ 不逐出
    const ev = memoryCache.get(oldestKey);
    memoryCache.delete(oldestKey);
    memoryBytes -= (ev.size || 0);
    await idbOp(oldestKey, null, 0, 'delete'); // 同步逐出 IDB
  }
}

function cacheHas(key) { return memoryCache.has(key); }
function cachePin(key) { pinned.add(key); }

// ── 原生 SpeechSynthesis 兜底 ──
// ★C1.5：加 `onDone` —— 原生兜底也要能报"念完了"（P5 之后无人等它，但"念完了"是播放器该说的话）。
function speechSynthesis(text, onDone) {
  try {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      if (typeof onDone === 'function') {
        u.onend = onDone;
        u.onerror = onDone;
      }
      window.speechSynthesis.speak(u);
      return true;
    }
  } catch (e) { /* 忽略 */ }
  return false;
}

// ── 请求后端 TTS 代理（key 服务端持有）──
async function requestTTS(text, provider, voiceId, voiceDesign, emotion) {
  if (typeof window === 'undefined') return null;
  try {
    const data = await voiceApi.tts({ text, provider, voiceId, voiceDesign, emotion });
    return data && data.data; // { data(base64), format, voice, fallback }
  } catch (e) {
    console.warn('[Voice] requestTTS 异常:', e.message);
    return null;
  }
}

function urlForAudio(base64, format) {
  if (!base64) return null;
  const mime = format === 'wav' ? 'audio/wav'
    : (format === 'pcm' || format === 'pcm16') ? 'audio/pcm'
    : 'audio/mpeg';
  return `data:${mime};base64,${base64}`;
}

function estimateBytes(base64) {
  return Math.floor((base64 || '').length * 3 / 4);
}

// ── 核心：播放一个段 ──
async function playSegment({ speakerId, speakerName, text, emotion = '', utteranceId = '' }) {
  if (typeof window === 'undefined') return;
  if (!text) { emitVoiceEnded(utteranceId, 'empty'); return; }

  const isNarration = !speakerId || speakerName === '旁白' || speakerName === '叙述';

  // 档位判定：旁白走 narratorEnabled；角色走 voiceEnabled
  // ★C1.5：被静音也要发回执（"没出声"也是一种落地；漏发它，等回执的那一方就永远等不到）
  if (isNarration) {
    if (!narratorEnabled) { emitVoiceEnded(utteranceId, 'muted'); return; }
  } else {
    if (!voiceEnabled) { emitVoiceEnded(utteranceId, 'muted'); return; }
  }

  // 记录最近段负载（GALGAME 式「🔊 重听」）
  lastPayload = { speakerId, speakerName, text, emotion };

  // 立即打断上一段（新段渲染即停旧声·防"语义没放完"叠播）——在网络请求前停
  stopVoice();

  // 角色专属音色（B 里程碑：visual.voice.voiceId/voiceDesign）；旁白/无专属 → 后端 defaultVoice
  let provider = 'mimo';
  let voiceId = null;
  let voiceDesign = null;
  if (!isNarration) {
    const list = state?.characters || [];
    const char = list.find(c =>
      (c.name === speakerName)
      || (((c._id || c.id || c.characterId) == null) ? false : (c._id || c.id || c.characterId) === speakerId)
    );
    // AIVOICE · 读 visual.voice（后经 normalizeCharacter 保留）或 voice 兜底
    const charVoice = char?.visual?.voice || char?.voice || null;
    voiceId = charVoice?.voiceId || null;
    voiceDesign = charVoice?.voiceDesign || null;
    provider = char?.visual?.voice?.provider || char?.voice?.provider || 'mimo';
  }

  const key = cacheKey(speakerId, voiceDesign, voiceId, emotion, text);
  let audioUrl = await cacheGet(key);

  try {
    if (!audioUrl) {
      const res = await requestTTS(text, provider, voiceId, voiceDesign, emotion);
      // 无 key / 合成失败 → 原生兜底（Y5）
      if (!res || res.fallback === 'native') {
        if (!speechSynthesis(text, () => emitVoiceEnded(utteranceId, 'native'))) {
          emitVoiceEnded(utteranceId, 'silent');   // 静音也是"这一段结束了"
        }
        return;
      }
      audioUrl = urlForAudio(res.data, res.format);
      if (!audioUrl) {
        if (!speechSynthesis(text, () => emitVoiceEnded(utteranceId, 'native'))) {
          emitVoiceEnded(utteranceId, 'silent');
        }
        return;
      }
      cacheSet(key, audioUrl, estimateBytes(res.data));
    }

    const audio = ensureAudio();
    audio.src = audioUrl;
    // ★C1.5：自动播放被拒也要发回执（旧实现 `.catch(()=>{})` 一吞了之 ⇒ 等回执的一方无从知道）
    const played = await audio.play().then(() => true).catch(() => false);
    if (!played) {
      emitVoiceEnded(utteranceId, 'blocked');
      return;
    }
    // AIVOICE 消费针：确认音频真正到达播放器（排查"语音混乱/无声"用）
    console.log('[AIVOICE-消费][tts-播放]', JSON.stringify({
      speaker: speakerName, text: String(text).slice(0, 60),
      voiceId: voiceId || (voiceDesign ? '（voicedesign 定制）' : '（后端默认音色）'),
      emotion: emotion || '中性', isNarration, cached: !!audioUrl && cacheHas(key)
    }));
    // ★C1.5：等这一段真的落地，再告诉派发方"可以发下一段了"
    await waitPlaybackSettled(audio);
    emitVoiceEnded(utteranceId, 'ended');
  } catch (e) {
    console.warn('[Voice] playSegment 异常:', e.message);
    if (!speechSynthesis(text, () => emitVoiceEnded(utteranceId, 'native'))) {
      emitVoiceEnded(utteranceId, 'error');
    }
  }
}

// GALGAME 式「🔊 重听」：重播最近一次播放的段
function replayLast() {
  if (!lastPayload) return;
  playSegment(lastPayload);
}

function stopVoice() {
  if (audioEl) {
    audioEl.pause();
    audioEl.removeAttribute('src');
    if (typeof audioEl.load === 'function') audioEl.load();
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    try { window.speechSynthesis.cancel(); } catch (e) { /* 忽略 */ }
  }
}

// ── 预取下一段音频（减少切换时的网络滞后·不播放·不打断）──
// 同口径：仅缓存，尊重档位开关；已缓存则跳过；失败/原生兜底则忽略。
async function prefetch({ speakerId, speakerName, text, emotion = '' }) {
  if (typeof window === 'undefined' || !text) return;
  const isNarration = !speakerId || speakerName === '旁白' || speakerName === '叙述';
  if (isNarration) { if (!narratorEnabled) return; }
  else { if (!voiceEnabled) return; }

  let provider = 'mimo';
  let voiceId = null;
  let voiceDesign = null;
  if (!isNarration) {
    const list = state?.characters || [];
    const char = list.find(c =>
      (c.name === speakerName)
      || (((c._id || c.id || c.characterId) == null) ? false : (c._id || c.id || c.characterId) === speakerId)
    );
    // AIVOICE · 读 visual.voice（后经 normalizeCharacter 保留）或 voice 兜底
    const charVoice = char?.visual?.voice || char?.voice || null;
    voiceId = charVoice?.voiceId || null;
    voiceDesign = charVoice?.voiceDesign || null;
    provider = char?.visual?.voice?.provider || char?.voice?.provider || 'mimo';
  }
  const key = cacheKey(speakerId, voiceDesign, voiceId, emotion, text);
  if (cacheHas(key)) return; // 已缓存
  try {
    const res = await requestTTS(text, provider, voiceId, voiceDesign, emotion);
    if (res && res.fallback !== 'native' && res.data) {
      cacheSet(key, urlForAudio(res.data, res.format), estimateBytes(res.data));
    }
  } catch (e) { /* 预取异常忽略·不影响播放 */ }
}

// ── 刷新档位（ui-settings 开关）──
function refreshSettings() {
  const s = state?.uiSettings || {};
  voiceEnabled = s.voiceEnabled !== false;
  narratorEnabled = s.voiceNarratorEnabled !== false;
}

// ── 初始化：读档位 + 监听解耦事件 ──
function init() {
  if (typeof document === 'undefined') return;
  refreshSettings();

  document.addEventListener('dialogue:voice', (e) => {
    // ★C1.5：playSegment 是"播完才 resolve"，但事件口**故意不 await** ——
    //   派发方若需要顺序，自己等 `dialogue:voice-ended`（★P5 之后**没有任何派发方**这么做：
    //   现在是"显示一条派一次"，顺序由翻页决定，不是由回执决定）。
    //   不 await 保证对话珠的既有行为（发完就返回）逐字不变。
    playSegment(e.detail || {});
  });

  document.addEventListener('dialogue:voice-stop', () => {
    stopVoice();
  });

  // 预取下段配音（dialogue-service 派发）
  document.addEventListener('dialogue:voice-prefetch', (e) => {
    prefetch(e.detail || {});
  });

  // GALGAME 式「🔊 重听」按钮（对话框 header）
  const replayBtn = document.getElementById('dialogue-voice-replay');
  if (replayBtn) {
    replayBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      replayLast();
    });
  }
}

export { init, playSegment, stopVoice, prefetch, replayLast, cacheHas, cachePin, memoryCache, refreshSettings };
