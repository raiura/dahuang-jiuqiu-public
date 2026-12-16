/**
 * Visual Render Command Layer (VRC层)
 * 
 * 职责：将后端象数运算结果翻译成前端旧系统能无感消费的内容标签
 * 位置：嵌入 dialogueService.generateResponse 返回前阶段
 * 原则：前端永远只演，不算，不译
 */

const Logger = require('../utils/logger');

// P1-F05：未知发言者（无法映射到已知角色）的统一兜底标签
const UNKNOWN_SPEAKER_FALLBACK = '旁人';

class VRCLayer {
    /**
     * 主入口：生成 VRC JSON
     * 
     * @param {Object} params - 输入参数
     * @param {Object} params.celestial - 天象对象
     * @param {Object} params.momentHexagram - 刻象重卦
     * @param {Object} params.observationField - 观法场域
     * @param {Object} params.sceneYaoProfile - 场景卦象
     * @param {Object} params.npcYaoProfile - NPC爻象
     * @param {Object} params.worldContext - 世界视角上下文
     * @param {Object} params.sceneContext - 场景视角上下文
     * @param {Object} params.parsedResponse - 解析后的对话数据
     * @param {Object} params.aggregatedCommands - 聚合控制命令
     * @param {String} params.aiRawText - AI原始响应文本
     * @param {String} params.userMessage - 用户输入消息（P1-F06 情绪推导辅助）
     * @param {Object} params.character - 当前角色对象
     * @param {Array} params.allCharacters - 所有在场角色
     * @param {Array} params.speakers - 本轮实际发言角色列表（P1 群像锚定）
     * @param {Object} params.currentScene - 当前场景对象
     * @param {String} params.locationName - 场景名称
     * @param {String} params.atmosphere - 场景氛围
     * @returns {Object} VRC JSON
     */
    static generate(params) {
        try {
            const {
                celestial, momentHexagram, observationField,
                sceneYaoProfile, npcYaoProfile,
                worldContext, sceneContext,
                parsedResponse, aggregatedCommands,
                aiRawText, userMessage, character, allCharacters, speakers,
                currentScene, locationName, atmosphere
            } = params;

            const timestamp = new Date().toISOString();

            // === 场景推导 ===
            const scene = this._deriveScene({
                celestial, momentHexagram, sceneYaoProfile,
                currentScene, locationName, atmosphere
            });

            // === 角色推导 ===
            const characters = this._deriveCharacters({
                parsedResponse, aggregatedCommands,
                aiRawText, userMessage, character, allCharacters, speakers,
                worldContext, sceneContext
            });

            // === 对话元数据 ===
            const dialogueMeta = this._deriveDialogueMeta({
                parsedResponse, aggregatedCommands, speakers
            });

            // === Fallback 标签 ===
            const fallbackTags = this._deriveFallbackTags(aiRawText);

            return {
                vrc_version: '1.0',
                timestamp,
                scene,
                characters,
                event_cg: { id: null, duration: 5, dismiss_on_click: true },
                dialogue_meta: dialogueMeta,
                fallback_tags: fallbackTags
            };

        } catch (error) {
            const errorDetail = error?.stack || error?.message || JSON.stringify(error) || '未知错误';
            Logger.error(`[VRC] 生成失败: ${errorDetail}`);
            // VRC 故障不阻塞主流程，返回最小有效对象
            return this._getMinimalVRC();
        }
    }

    // === 场景推导子方法 ===
    static _deriveScene({ celestial, momentHexagram, sceneYaoProfile, currentScene }) {
        return {
            backdrop_cg: this._deriveBackdropCG(sceneYaoProfile, celestial, currentScene),
            atmosphere: {
                tint: this._deriveTint(celestial),
                particle: this._deriveParticle(celestial),
                lighting: this._deriveLighting(celestial)
            },
            celestial_hint: this._deriveCelestialHint(celestial, momentHexagram)
        };
    }

    static _deriveBackdropCG(sceneYaoProfile, celestial, currentScene) {
        // 优先级1：场景配置的特定背景CG
        if (currentScene?.backgroundCG) {
            return currentScene.backgroundCG;
        }
        
        // 优先级2：场景卦象匹配
        const sceneHex = sceneYaoProfile?.hexagram;
        if (sceneHex) {
            const matched = this._findSceneCGByHexagram(sceneHex);
            if (matched) return matched;
        }
        
        // 优先级3：天象主卦匹配
        const celestialHex = celestial?.composite?.hexagram;
        if (celestialHex) {
            const matched = this._findSceneCGByHexagram(celestialHex);
            if (matched) return matched;
        }
        
        // 优先级4：天气码匹配
        const weatherCode = celestial?.layers?.day?.weatherCode;
        if (weatherCode) {
            const matched = this._findSceneCGByWeather(weatherCode);
            if (matched) return matched;
        }
        
        return null;
    }

    static _findSceneCGByHexagram(hexagramName) {
        // 卦象→场景CG映射表（硬编码初始版本，未来可配置化）
        const HEX_CG_MAP = {
            '乾为天': 'scene_mountain_peak',
            '坤为地': 'scene_valley_mist',
            '坎为水': 'scene_lake_moonlight',
            '离为火': 'scene_bonfire_night',
            '震为雷': 'scene_storm_cliff',
            '巽为风': 'scene_bamboo_grove',
            '艮为山': 'scene_stone_temple',
            '兑为泽': 'scene_lotus_pond'
        };
        return HEX_CG_MAP[hexagramName] || null;
    }

    static _findSceneCGByWeather(weatherCode) {
        const WEATHER_CG_MAP = {
            'RAIN': 'scene_rain_pavilion',
            'HEAVY_RAIN': 'scene_rain_pavilion',
            'SNOW': 'scene_snow_garden',
            'HEAVY_SNOW': 'scene_snow_garden',
            'FOG': 'scene_mist_forest',
            'STORM': 'scene_storm_cliff'
        };
        return WEATHER_CG_MAP[weatherCode] || null;
    }

    static _deriveTint(celestial) {
        const mainElement = celestial?.composite?.element;
        const hourElement = celestial?.layers?.hour?.element;
        
        const ELEMENT_HSL = {
            '金': { hue: 45, sat: 20, light: 0 },
            '木': { hue: 120, sat: 30, light: -5 },
            '水': { hue: 210, sat: 25, light: -10 },
            '火': { hue: 15, sat: 40, light: 5 },
            '土': { hue: 35, sat: 15, light: -5 }
        };
        
        const main = ELEMENT_HSL[mainElement] || { hue: 0, sat: 0, light: 0 };
        
        if (hourElement && hourElement !== mainElement) {
            const hour = ELEMENT_HSL[hourElement];
            if (hour) {
                return {
                    hue: Math.round(main.hue * 0.7 + hour.hue * 0.3),
                    sat: Math.round(main.sat * 0.7 + hour.sat * 0.3),
                    light: Math.round(main.light * 0.7 + hour.light * 0.3)
                };
            }
        }
        
        return main;
    }

    static _deriveParticle(celestial) {
        const weatherCode = celestial?.layers?.day?.weatherCode;
        // 输出前端 particle-background.js 可直接消费的粒子类型码
        const WEATHER_PARTICLE = {
            'CLEAR': null,
            'CLOUDY': null,
            'OVERCAST': null,
            'RAIN': 'rain',
            'HEAVY_RAIN': 'storm',
            'SNOW': 'snow',
            'HEAVY_SNOW': 'snow',
            'FOG': 'fog',
            'STORM': 'storm',
            'WIND': 'wind'
        };
        return WEATHER_PARTICLE[weatherCode] || null;
    }

    static _deriveLighting(celestial) {
        const hour = celestial?.layers?.hour?.branch;
        const light = celestial?.composite?.qiField?.light;
        
        const HOUR_LIGHTING = {
            '子': 'cold_moonlight',
            '丑': 'dim_candle',
            '寅': 'dusk_glow',
            '卯': 'warm_sunlight',
            '辰': 'warm_sunlight',
            '巳': 'harsh_noon',
            '午': 'harsh_noon',
            '未': 'warm_sunlight',
            '申': 'warm_sunlight',
            '酉': 'dusk_glow',
            '戌': 'dim_candle',
            '亥': 'cold_moonlight'
        };
        
        let result = HOUR_LIGHTING[hour] || 'normal';
        
        if (light === '暗' && result === 'warm_sunlight') result = 'dim_candle';
        if (light === '幽' && result === 'harsh_noon') result = 'ethereal_glow';
        if (light === '明' && (result === 'cold_moonlight' || result === 'dim_candle')) result = 'ethereal_glow';
        
        return result;
    }

    static _deriveCelestialHint(celestial, momentHexagram) {
        const parts = [];
        const branch = celestial?.layers?.hour?.branch;
        const element = celestial?.layers?.hour?.element;
        
        if (branch && element) {
            parts.push(`${branch}时·${element}旺`);
        }
        
        const description = celestial?.composite?.description;
        if (description) {
            parts.push(description);
        }
        
        if (momentHexagram?.alias) {
            parts.push(`此刻·${momentHexagram.alias}`);
        }
        
        return parts.join('·') || null;
    }

    // === 角色推导子方法 ===
    static _deriveCharacters({ parsedResponse, aggregatedCommands, aiRawText, userMessage, character, allCharacters, speakers, worldContext }) {
        const characters = [];

        // P1 群像锚定：所有实际发言者都是对话焦点
        const focusIds = new Set();
        if (character) {
            focusIds.add(character._id?.toString?.() || character.id);
        }
        (speakers || []).forEach(s => {
            if (s.characterId) focusIds.add(s.characterId);
        });

        const primaryId = character?._id?.toString?.() || character?.id;
        const all = [character, ...(allCharacters || []).filter(c => {
            const cid = c._id?.toString?.() || c.id;
            return cid && cid !== primaryId;
        })].filter(Boolean);

        all.forEach((c, index) => {
            const cid = c._id?.toString?.() || c.id;
            characters.push(this._deriveSingleCharacter({
                characterId: cid,
                characterName: c.name,
                parsedResponse, aggregatedCommands,
                aiRawText, userMessage,
                isFocus: focusIds.has(cid),
                worldContext,
                slotIndex: index
            }));
        });

        return characters;
    }

    static _deriveSingleCharacter({ characterId, characterName, parsedResponse, aggregatedCommands, aiRawText, userMessage, isFocus, worldContext, slotIndex = 0 }) {
        // 情绪推导
        const emotionResult = this._deriveBaseEmotion(aiRawText, aggregatedCommands, worldContext, userMessage);
        
        // 站位推导
        const slot = isFocus ? 'center' : (slotIndex === 0 ? 'left' : 'right');
        
        // 情绪强度
        const moodIntensity = this._deriveMoodIntensity(emotionResult, worldContext);
        
        return {
            id: characterId || 'unknown',
            characterId: characterId || 'unknown',
            name: characterName || 'unknown',
            slot,
            base_emotion: emotionResult.emotion,
            expression: emotionResult.emotion,
            cg_override: null, // Phase 1 保留为 null
            mood_intensity: moodIntensity,
            visibility: true,
            dialogue_focus: isFocus
        };
    }

    static _deriveBaseEmotion(aiRawText, commands, worldContext, userMessage = null) {
        // 源1：AI直接输出的 mood 指令（最高优先级）
        if (commands?.newMood) {
            const mapped = this._mapMoodToEmotion(commands.newMood);
            if (mapped) return { emotion: mapped, source: 'command', confidence: 1.0 };
        }
        
        // 源2：台词内容情感分析
        const textEmotion = this._analyzeTextEmotion(aiRawText);
        
        // 源2.5：用户输入情绪提示（P1-F06）
        // 当玩家明确指令情绪（如"表现愤怒"）而台词分析置信度不高时，参考用户意图
        const userEmotion = userMessage ? this._analyzeTextEmotion(userMessage) : null;
        
        // 源3：凝练书叙事状态
        const narrativeEmotion = this._analyzeNarrativeEmotion(worldContext?.recentDays);
        
        // 如果台词情感明确，直接采用
        if (textEmotion.confidence >= 0.7) {
            return textEmotion;
        }
        
        // 台词情感不明确时，若用户输入有明确情绪意图，采用用户意图
        if (userEmotion && userEmotion.confidence >= 0.7) {
            return { ...userEmotion, source: 'user_hint' };
        }
        
        // 否则加权融合（台词权重最高）
        if (textEmotion.emotion) {
            return textEmotion;
        }
        
        if (narrativeEmotion.emotion) {
            return narrativeEmotion;
        }
        
        return { emotion: 'calm', source: 'default', confidence: 0.3 };
    }

    static _mapMoodToEmotion(mood) {
        const MOOD_MAP = {
            '平静': 'calm', '冷静': 'calm', 'normal': 'calm',
            '开心': 'happy', '高兴': 'happy', '快乐': 'happy', '愉悦': 'happy',
            '生气': 'angry', '愤怒': 'angry', '恼火': 'angry',
            '悲伤': 'sad', '难过': 'sad', '伤心': 'sad', '低落': 'sad',
            '惊讶': 'surprise', '惊奇': 'surprise', '震惊': 'surprise',
            '受伤': 'hurt', '痛苦': 'hurt', '心疼': 'hurt',
            '害羞': 'shy', '羞': 'shy', '腼腆': 'shy',
            '严肃': 'serious', '认真': 'serious', '凝重': 'serious',
            // 未匹配 mood 的归一化
            '焦虑': 'serious', '紧张': 'serious',
            '期待': 'happy', '兴奋': 'happy',
            '失望': 'sad', '沮丧': 'sad',
            '恐惧': 'surprise', '害怕': 'surprise'
        };
        return MOOD_MAP[mood] || null;
    }

    static _analyzeTextEmotion(text) {
        // 情绪关键词表：带权重，权重越高表示该词情绪指向越明确
        const EMOTION_KEYWORDS = {
            happy: [
                { word: '笑', weight: 2 }, { word: '开心', weight: 3 }, { word: '高兴', weight: 3 },
                { word: '快乐', weight: 3 }, { word: '愉悦', weight: 3 }, { word: '哈哈', weight: 2 },
                { word: '嘻嘻', weight: 2 }, { word: '太好了', weight: 2 }, { word: '好极了', weight: 2 },
                { word: '喜欢', weight: 2 },
                { word: 'happy', weight: 3 }, { word: 'smile', weight: 3 }, { word: 'joy', weight: 3 }
            ],
            angry: [
                { word: '怒', weight: 2 }, { word: '生气', weight: 3 }, { word: '愤怒', weight: 3 },
                { word: '恼火', weight: 3 }, { word: '怒极', weight: 2 }, { word: '震怒', weight: 3 },
                { word: '拍桌', weight: 2 }, { word: '呵斥', weight: 2 }, { word: '质问', weight: 2 },
                { word: '无礼', weight: 2 }, { word: '滚', weight: 2 }, { word: '恨', weight: 2 },
                { word: '可恶', weight: 2 }, { word: '够了', weight: 2 }, { word: '闭嘴', weight: 2 },
                { word: '烦', weight: 2 }, { word: 'angry', weight: 3 }, { word: 'furious', weight: 3 },
                { word: 'rage', weight: 3 }
            ],
            sad: [
                { word: '哭', weight: 2 }, { word: '泪', weight: 2 }, { word: '伤心', weight: 3 },
                { word: '难过', weight: 3 }, { word: '痛', weight: 2 }, { word: '失去', weight: 2 },
                { word: '再见', weight: 2 }, { word: '永别', weight: 2 }, { word: '遗憾', weight: 2 },
                { word: '可惜', weight: 2 }, { word: '不开心', weight: 3 }, { word: '不好', weight: 2 },
                { word: 'sad', weight: 3 }, { word: 'cry', weight: 3 }, { word: 'tear', weight: 3 }
            ],
            surprise: [
                { word: '啊', weight: 1 }, { word: '咦', weight: 1 }, { word: '什么', weight: 2 },
                { word: '竟然', weight: 2 }, { word: '没想到', weight: 2 }, { word: '怎么会', weight: 2 },
                { word: '真的吗', weight: 2 }, { word: '惊讶', weight: 3 }, { word: '惊奇', weight: 3 },
                { word: '震惊', weight: 3 }, { word: 'surprise', weight: 3 },
                { word: 'shocked', weight: 3 }, { word: 'amazed', weight: 3 }
            ],
            hurt: [
                { word: '疼', weight: 2 }, { word: '伤', weight: 2 }, { word: '血', weight: 2 },
                { word: '不要', weight: 2 }, { word: '救', weight: 2 }, { word: '救命', weight: 2 },
                { word: '好痛', weight: 3 }, { word: '撑不住', weight: 2 }, { word: 'hurt', weight: 3 },
                { word: 'pain', weight: 3 }, { word: 'wounded', weight: 3 }
            ],
            shy: [
                { word: '羞', weight: 2 }, { word: '脸红', weight: 3 }, { word: '不好意思', weight: 3 },
                { word: '腼腆', weight: 3 }, { word: '羞涩', weight: 3 }, { word: '那个', weight: 1 },
                { word: '嗯...', weight: 1 }, { word: '别看我', weight: 2 }, { word: '讨厌啦', weight: 2 },
                { word: 'shy', weight: 3 }, { word: 'blush', weight: 3 }, { word: 'bashful', weight: 3 }
            ],
            serious: [
                { word: '严肃', weight: 3 }, { word: '认真', weight: 2 }, { word: '凝重', weight: 3 },
                { word: '必须', weight: 2 }, { word: '一定', weight: 1 }, { word: '决定', weight: 2 },
                { word: '责任', weight: 2 }, { word: '使命', weight: 2 }, { word: '不能', weight: 1 },
                { word: 'serious', weight: 3 }, { word: 'solemn', weight: 3 }
            ],
            calm: [
                { word: '嗯', weight: 1 }, { word: '好', weight: 1 }, { word: '知道了', weight: 2 },
                { word: '明白', weight: 2 }, { word: '就这样', weight: 2 }, { word: '平静', weight: 3 },
                { word: '安静', weight: 2 }, { word: 'calm', weight: 3 }, { word: 'peaceful', weight: 3 }
            ]
        };

        // 否定词：出现在情绪词前短距离内时，抵消该情绪词权重
        const NEGATION_WORDS = ['不', '没', '别', '莫', '勿', '无', '未'];
        const NEGATION_WINDOW = 4; // 情绪词前 4 个字符内出现否定词即生效

        const scores = {};
        for (const [emotion, keywords] of Object.entries(EMOTION_KEYWORDS)) {
            let score = 0;
            for (const { word, weight } of keywords) {
                let idx = text?.indexOf(word) ?? -1;
                while (idx !== -1) {
                    const prefix = text.slice(Math.max(0, idx - NEGATION_WINDOW), idx);
                    const isNegated = NEGATION_WORDS.some(nw => prefix.includes(nw));
                    score += isNegated ? -weight : weight;
                    idx = text.indexOf(word, idx + 1);
                }
            }
            scores[emotion] = Math.max(0, score); // 负分归零，避免某一情绪被扣成负值后影响其他情绪
        }

        const entries = Object.entries(scores).sort((a, b) => b[1] - a[1]);
        const totalScore = Object.values(scores).reduce((a, b) => a + b, 0);
        const topScore = entries[0][1];

        if (totalScore === 0 || topScore === 0) {
            return { emotion: 'calm', confidence: 0.3, source: 'default' };
        }

        // confidence 上限 0.95，避免单关键词时过分自信
        const confidence = Math.min(0.95, topScore / totalScore);
        return { emotion: entries[0][0], confidence, source: 'text' };
    }

    /**
     * 从凝练书近日摘要中推导叙事情绪。
     *
     * @param {Array<Object>} recentDays - 最近日级摘要数组（已由 DialogueContextBuilder 解包）
     * @returns {{emotion: string|null, confidence: number}}
     */
    static _analyzeNarrativeEmotion(recentDays) {
        // recentDays 已在 dialogueContextBuilder 层统一解包为数组
        const days = recentDays || [];
        if (!days || days.length === 0) {
            return { emotion: null, confidence: 0 };
        }
        const recent = days.slice(0, 3).map(d => d.summary).join(' ');
        return this._analyzeTextEmotion(recent);
    }

    /**
     * 根据 worldContext 中的高冲击经历调整情绪强度。
     *
     * @param {{confidence: number}} emotionResult - 基础情绪结果
     * @param {{experiences?: Array<Object>}} worldContext - 世界视角上下文，
     *   其中 experiences 已由 DialogueContextBuilder 解包为数组
     * @returns {number} 0.0 ~ 1.0 的强度值
     */
    static _deriveMoodIntensity(emotionResult, worldContext) {
        let intensity = emotionResult.confidence || 0.5;

        // 高情感冲击经历提升强度
        // worldContext.experiences 已在 dialogueContextBuilder 层统一解包为数组
        const experiencesData = worldContext?.experiences || [];
        const topImpact = experiencesData.length > 0 
            ? Math.max(...experiencesData.map(e => e.experienceMeta?.impactScore || 0))
            : 0;
        
        if (topImpact >= 0.8) {
            intensity = Math.min(1.0, intensity + 0.3);
        }
        
        return Math.min(1.0, Math.max(0.0, intensity));
    }

    // === 对话元数据推导 ===
    static _deriveDialogueMeta({ parsedResponse, aggregatedCommands, speakers }) {
        const speakerMap = new Map((speakers || []).map(s => [s.name, s.characterId]));

        // P1 群像锚定：保留每段发言者映射，供前端/追溯使用
        // P1-F05：无法识别的非旁白发言人统一 fallback 到“旁人”，避免错误归属到主角或当前角色
        const segments = parsedResponse.map(p => {
            const rawName = p.type || '旁白';
            if (rawName === '旁白') {
                return { speakerId: null, speakerName: '旁白', text: p.content || '' };
            }
            if (speakerMap.has(rawName)) {
                return { speakerId: speakerMap.get(rawName), speakerName: rawName, text: p.content || '' };
            }
            Logger.warn(`[VRC] 未知发言者 "${rawName}"，fallback 到 "${UNKNOWN_SPEAKER_FALLBACK}"`);
            return { speakerId: null, speakerName: UNKNOWN_SPEAKER_FALLBACK, text: p.content || '' };
        });

        const firstCharacterSegment = segments.find(s => s.speakerName !== '旁白' && s.speakerName !== UNKNOWN_SPEAKER_FALLBACK);
        const speaker = firstCharacterSegment?.speakerName || '旁白';

        const text = segments
            .filter(s => s.speakerName !== '旁白')
            .map(s => s.text)
            .join('\n');

        return {
            speaker,
            text: text || parsedResponse.map(p => p.content).join('\n'),
            text_style: 'normal',
            segments,
            commands: {
                favorDelta: aggregatedCommands.favorDelta || 0,
                trustDelta: aggregatedCommands.trustDelta || 0,
                newMood: aggregatedCommands.newMood || null
            }
        };
    }

    // === Fallback 标签推导 ===
    static _deriveFallbackTags(aiRawText) {
        const emotionMatch = aiRawText?.match(/\[emotion:(\w+)\]/);
        const cgMatch = aiRawText?.match(/\[cg_trigger:(\w+)\]/);
        
        return {
            emotion_detected: emotionMatch ? emotionMatch[1] : null,
            cg_trigger_detected: cgMatch ? cgMatch[1] : null
        };
    }

    // === 故障降级 ===
    static _getMinimalVRC() {
        return {
            vrc_version: '1.0',
            timestamp: new Date().toISOString(),
            scene: {
                backdrop_cg: null,
                atmosphere: { tint: { hue: 0, sat: 0, light: 0 }, particle: null, lighting: null },
                celestial_hint: null
            },
            characters: [],
            event_cg: { id: null, duration: 5, dismiss_on_click: true },
            dialogue_meta: {
                speaker: '旁白',
                text: '',
                text_style: 'normal',
                segments: [],
                commands: { favorDelta: 0, trustDelta: 0, newMood: null }
            },
            fallback_tags: { emotion_detected: null, cg_trigger_detected: null }
        };
    }
}

module.exports = VRCLayer;
