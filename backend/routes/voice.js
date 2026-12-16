const express = require('express');
const router = express.Router();
const ResponseUtil = require('../utils/response');
const Logger = require('../utils/logger');
const AIConfigResolver = require('../utils/aiConfigResolver');

// AIVOICE · TTS 代理（AV-3 key 服务端持有）
// 转发 MiMo（OpenAI 兼容 chat.completions）——文本放 assistant.content，音频在 choices[0].message.audio.data。
// 【MiMo 官方实证 2026-09-09】风格控制：自然语言指令放 role:user（不出声）· tag 放 role:assistant（英文）。
// 先前按设计文档把中文 `(开心)` 标签直接拼进 assistant 文本——MiMo 不认中文 tag → 当字面读出（"语音混乱"根因）。
// 正确做法：情绪→自然语言风格指令放 user 消息，assistant 只放要朗读的干净文本。文档 §3.2 同步。

// 情绪 → 自然语言风格指令（AV-5·P0 兜底；放 user 消息·MiMo 读指令不读出声）
// P0 实际流入的 emotion 是 displayDialogueItem:411 的中文显示串（'平静'/'开心'…）；同时兜底 8 键英文。
const EMOTION_TO_STYLE = {
  // 中文显示串
  '平静': '平静地朗读', '开心': '以开心、轻快的语气朗读，语速略快', '高兴': '以开心、轻快的语气朗读，语速略快', '快乐': '以开心、轻快的语气朗读，语速略快',
  '生气': '以愤怒、压抑的语气朗读', '愤怒': '以愤怒、压抑的语气朗读',
  '悲伤': '以悲伤、低落的语气朗读', '难过': '以悲伤、低落的语气朗读', '伤心': '以悲伤、低落的语气朗读',
  '惊讶': '以惊讶、意外的语气朗读', '惊奇': '以惊讶、意外的语气朗读',
  '受伤': '以委屈、带着哽咽的语气朗读', '痛苦': '以委屈、带着哽咽的语气朗读',
  '害羞': '以害羞、内敛、轻柔的语气朗读', '羞涩': '以害羞、内敛、轻柔的语气朗读',
  '严肃': '以严肃、沉稳、郑重的语气朗读', '凝重': '以严肃、沉稳、郑重的语气朗读', '认真': '以严肃、沉稳、郑重的语气朗读',
  // 8 键英文（VRC base_emotion 权威枚举兜底）
  'calm': '平静地朗读', 'happy': '以开心、轻快的语气朗读，语速略快', 'angry': '以愤怒、压抑的语气朗读', 'sad': '以悲伤、低落的语气朗读',
  'surprise': '以惊讶、意外的语气朗读', 'hurt': '以委屈、带着哽咽的语气朗读', 'shy': '以害羞、内敛、轻柔的语气朗读', 'serious': '以严肃、沉稳、郑重的语气朗读',
  // 旁白/中性/无情绪：不加风格指令
  '叙述': '', '中性': '', 'neutral': '', '': ''
};

// TTS 文本净化器（VN 语义：`（）`/`()` = 舞台动作注记·不该出声·剥掉；`**` = 标注·清除）
// 2026-09-09 实测两连：
//   (1) 整段被括号包住的舞台动作描述原样喂 MiMo → 当字面读出（"胡言乱语"）→ 剥括号即可。
//   (2) 过度取引号：`嘴上说着“永不”的人` 中引号是句中强调词，若把整句缩成引号内 → 只剩"永不"。
//       故**不做引号抽取**——引号内既可能是整段台词、也可能是句中强调词；只剥括号/markdown 保留整句。
function sanitizeForTTS(text) {
  let t = String(text || '').trim();
  t = t.replace(/[()（）]/g, '');      // 剥舞台动作注记的括号
  t = t.replace(/\*{1,3}/g, '');      // 清 markdown（** 加粗 / *斜体*）
  t = t.replace(/\s+/g, ' ').trim();  // 归一化空白/换行
  return t;
}

/**
 * @POST /api/voice/tts
 * 语音合成代理：转发 MiMo（OpenAI 兼容 chat.completions）。
 * body: { text, provider?, voiceId?, emotion?, format? }
 * 返回: { data(base64), format, voice, fallback }
 * 降级链: voiceId 无效/失败 → defaultVoice → 原生兜底标记(format='native')
 */
router.post('/tts', async (req, res) => {
  try {
    const userId = req.userId;
    const { text, provider = 'mimo', voiceId, voiceDesign, emotion, format = 'mp3' } = req.body || {};

    if (!text || !String(text).trim()) {
      return ResponseUtil.error(res, '缺少合成文本', 400);
    }

    const voice = await AIConfigResolver.getVoiceConfig(userId);
    if (!voice || !voice.apiKey) {
      // 无 TTS key → 原生兜底标记（前端降级 SpeechSynthesis）
      return ResponseUtil.success(
        res,
        { data: null, format: 'native', fallback: 'native', reason: 'no_voice_config' },
        '未配置语音·原生兜底'
      );
    }

    const axios = require('axios');
    const baseUrl = (voice.apiUrl || 'https://api.xiaomimimo.com/v1').replace(/\/$/, '');
    const apiUrl = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
    const selectedVoice = voiceId || voice.defaultVoice || 'mimo_default';
    const cleanText = sanitizeForTTS(text);
    if (!cleanText) {
      return ResponseUtil.success(
        res,
        { data: null, format: 'native', fallback: 'native', reason: 'empty_after_sanitize' },
        '文本净化后为空·原生兜底'
      );
    }
    const model = voiceDesign ? 'mimo-v2.5-tts-voicedesign' : (voice.model || 'mimo-v2.5-tts');

    // voicedesign 分支：user=音色设计描述（不出声），assistant=朗读文本，audio.formate（无 voice 字段）
    // 否则走预设 voiceId/defaultVoice + 自然语言风格指令
    const messages = [];
    const audioParam = voiceDesign ? { format } : { format, voice: selectedVoice };
    if (voiceDesign) {
      messages.push({ role: 'user', content: voiceDesign });
      messages.push({ role: 'assistant', content: cleanText });
    } else {
      const stylePrompt = EMOTION_TO_STYLE[emotion] || '';
      if (stylePrompt) messages.push({ role: 'user', content: stylePrompt });
      messages.push({ role: 'assistant', content: cleanText });
    }

    // AIVOICE 生产针：记录发往 MiMo 的完整输入（**净化后**文本/情绪/音色/风格指令/音色描述）· 排查"语音混乱"用
    Logger.info('[AIVOICE-生产][tts-输入]', JSON.stringify({
      rawText: String(text).slice(0, 160), cleanText: cleanText.slice(0, 160),
      emotion: emotion || '中性', voice: voiceDesign ? '（voicedesign·无预设）' : selectedVoice,
      model, stylePrompt: voiceDesign ? '（voicedesign 音色描述）' : (EMOTION_TO_STYLE[emotion] || '（无风格指令）'),
      voiceIdRaw: voiceId || null, voiceDesign: voiceDesign ? String(voiceDesign).slice(0, 80) : null,
      styleCount: messages.filter(m => m.role === 'user').length
    }));

    try {
      const response = await axios.post(
        apiUrl,
        { model, messages, audio: audioParam },
        {
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${voice.apiKey}` },
          timeout: voiceDesign ? 45000 : 30000,
          validateStatus: () => true,
          responseType: 'json'
        }
      );

      const audioData = response.data?.choices?.[0]?.message?.audio?.data;
      if (response.status >= 200 && response.status < 300 && audioData) {
        return ResponseUtil.success(res, {
          data: audioData, format, voice: voiceDesign ? 'voicedesign' : selectedVoice, fallback: false
        });
      }

      // 失败降级：非 voicedesign 且本次用 voiceId ≠ defaultVoice → 用 defaultVoice 重试
      if (!voiceDesign && selectedVoice !== (voice.defaultVoice || 'mimo_default')) {
        try {
          const retry = await axios.post(apiUrl, {
            model,
            messages,
            audio: { format, voice: voice.defaultVoice || 'mimo_default' }
          }, {
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${voice.apiKey}` },
            timeout: 30000, validateStatus: () => true, responseType: 'json'
          });
          const retryAudio = retry.data?.choices?.[0]?.message?.audio?.data;
          if (retry.status >= 200 && retry.status < 300 && retryAudio) {
            return ResponseUtil.success(res, {
              data: retryAudio, format,
              voice: voice.defaultVoice || 'mimo_default',
              fallback: true
            });
          }
        } catch (e) { /* 忽略二级降级异常 */ }
      }

      Logger.warn('[Voice] TTS 失败:',
        response.status,
        response.data?.error?.message || response.data?.message);
      return ResponseUtil.success(
        res,
        { data: null, format: 'native', fallback: 'native', reason: 'tts_failed' },
        '语音合成失败·原生兜底'
      );
    } catch (error) {
      Logger.error('[Voice] TTS 请求异常:', error.message);
      return ResponseUtil.success(
        res,
        { data: null, format: 'native', fallback: 'native', reason: 'tts_exception' },
        '语音合成异常·原生兜底'
      );
    }
  } catch (error) {
    Logger.error('[Voice] 语音合成失败:', error);
    ResponseUtil.error(res, '语音合成失败', 500);
  }
});

module.exports = router;
