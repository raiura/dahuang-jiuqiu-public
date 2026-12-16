const EmbeddingUtil = require('../utils/embedding');
const chronicleService = require('./chronicleService');
const modelProvider = require('./modelProvider');
const { Character } = require('../models');
const Logger = require('../utils/logger');
const nayiaEngine = require('./nayiaEngine');
const { getEffectiveHexagram } = require('./dialoguePromptBuilder');
const {
  deriveCurrentCelestial,
  calculateStarResonance,
  checkStarYaoTrigger,
  buildStarResonanceBead
} = require('./celestialEngine');

/**
 * YaoExperienceService 变爻经历统一写入入口
 * 
 * 职责：
 * - 将变爻经历统一写入 ChronicleV2 升维珠子
 * - 调用 AI 凝练爻变文本
 * - 生成 Embedding 向量
 * - 所有变爻数据走此入口，不再分散到 triggerEngine / ExperienceService
 * 
 * 【Phase 3 新增】
 * 与旧路径共存期：新入口上线后，旧 emit('memory:flag') 仍保留一个 Phase
 */
class YaoExperienceService {

    /**
     * TD-YAOCHAIN-P0：解析 toHexagram——AI 自由文本卦名 → nayiaEngine 合法性校验 → 非法回退先天名
     * @param {Object} condensed AI 凝练结果（局部变量，非 params.condensed——旧坑实锤恒 undefined）
     * @param {Object} congenital 角色先天卦
     * @returns {String} 合法卦名或先天卦名
     */
    static _resolveToHexagram(condensed, congenital) {
        const fallback = congenital?.hexagram?.name || '';
        const raw = condensed?.postManifest ? condensed.postManifest.split('→').pop()?.trim() : '';
        if (!raw || raw === fallback) return fallback;
        try {
            const nayiaEngine = require('./nayiaEngine');
            // ★TD-20260928-HEXFIX · W-4（雷 2026-09-28 裁定：「加白名单后再放」）★
            // 这一处是**判据放宽点**：入口归一（64 短名 → canonical 全名）落地后，AI 自由文本里的短名
            // （如 '姤'）不再走"回退先天名"，而是**被直接采信并落珠**（W-4 的"放宽"就是这个）。
            // ★怎么挡（白名单 = 引擎本身）：**只有 `nayiaEngine.deriveHexagram(raw)` 解析成功才采信**；
            //   解析失败（例：非卦名的二字词 '江湖'）⇒ **保持原路**：warn + 回退先天全名（`fallback`）。
            // ★为什么不再造一份名单：解析成功**就是**合法——引擎的别名/全名映射表是**唯一权威**；
            //   另立第二份卦名清单或正则 = **两处独立生成同一个值**，必漂移（会典 ⑥-8 同型病，本仓有前例）。
            // ★为什么"精确查表"就够挡：`deriveHexagram` 对入参只做**整串精确命中**（别名表 → 64 全名表），
            //   无子串/模糊匹配 ⇒ AI 长句里夹带的短名不会误命中，只有整串恰为某个卦名才放行。
            // ★落珠值仍是 `raw`（**不回写/不升格为全名**）：本批**不产生任何写形状变更**。
            //   ★**不得声称"全仓一致"**——`profile.hexagram` 当前**两种形状并存**（会典 ⑥-8「一个字段两种形状」正型）：
            //     · 写**全名**：`yaoProfileBuilder.js:96`（`nameFromLines`/`options.hexName`/`acquiredHexagram`/
            //       `getEffectiveHexagram` 四支）· `:194`（`scene.hexagram.name`）· `:249` · `:340`；
            //     · 写**短名**：`yaoProfileBuilder.js:96`（`:94` 的 `'坎'` 兜底）· `:296`（`fromWorld`·raw）·
            //       `:584`+`:593`（`fromBeads`·众数）。
            //   ⇒ `xiangResonance.js:136` 的 L1 同符号匹配用 **`!==` 严格相等** ⇒ **跨形状的珠子恒不匹配**
            //     ——这是**既存缺陷**（非本批引入），**已登记候令**；本批不修，也不为它背书。
            const derived = nayiaEngine.deriveHexagram(raw);
            if (derived && derived.lines) return raw;
            Logger.warn(`[YaoExperience] AI 卦名「${raw}」非法（非 64 卦），回退先天名`);
            return fallback;
        } catch (e) {
            Logger.warn('[YaoExperience] 卦名校验失败（回退先天名）:', e.message);
            return fallback;
        }
    }

    /**
     * 记录一次变爻经历
     * 内部调用 chronicleService.record()，写入 ChronicleV2 升维珠子
     * 
     * @param {Object} params
     * @param {String} params.gameId - 游戏 ID
     * @param {String} params.saveId - 存档 ID
     * @param {String} params.characterId - 角色 ID
     * @param {String} params.userId - 用户 ID（可选）
     * @param {Object} params.worldState - 世界状态（含 year/month/day/hour/hourName）
     * @param {String} params.dialogueContext - 对话上下文文本
     * @param {Object} params.encounter - 缘相遇信息（observerType/observerId/observerName...）
     * @param {Number} params.yaoPosition - 爻位编号 (0~5)，如未提供由 AI 判定
     * @param {Object} params.aiSettings - AI 配置（可选）
     * @returns {Object} 创建的 ChronicleV2 珠子
     */
    static async recordYaoExperience(params) {
        try {
            // 1. 加载角色卦象数据
            const character = await Character.findById(params.characterId);
            const congenital = character?.congenital;
            if (!congenital?.hexagram?.name) {
                Logger.warn('[YaoExperience] 角色无卦象数据，跳过经历创建:', params.characterId);
                return null;
            }

            // 2. 提取时空坐标（复用 ChronicleV2 的 spacetime 结构）
            const spacetime = this._extractSpacetime(params.worldState, params.gameId);

            // 3. AI 凝练爻变文本
            let condensed = null;
            try {
                condensed = await this._condenseYaoChange({
                    character,
                    congenital,
                    yaoPosition: params.yaoPosition,
                    dialogueContext: params.dialogueContext,
                    encounter: params.encounter,
                    aiSettings: params.aiSettings
                });
            } catch (condenseErr) {
                Logger.warn('[YaoExperience] AI 凝练失败，使用降级数据:', condenseErr.message);
                condensed = this._fallbackCondense(params, congenital);
            }

            // ═══════════════════════════════════════════
            // 4. 【Agent-G 新增】命星共振计算与变爻触发检查
            // ═══════════════════════════════════════════
            let currentCelestial = null;
            let starResonance = null;
            let starTrigger = null;
            let modifiedEncounter = { ...(params.encounter || {}) };

            // 只有当角色有命星时才计算共振
            const hasCelestial = character?.congenital?.objectAnchors?.celestial?.star?.name != null;

            if (hasCelestial) {
                // 4a. 获取当前天象
                try {
                    const gameTime = {
                        month: spacetime.month || 1,
                        lunarDay: spacetime.day || 1,
                        hourIndex: this._branchToHourIndex(spacetime.hourName) || 0,
                        day: spacetime.day || 1,
                        season: this._monthToSeason(spacetime.month) || '春',
                        currentWeather: spacetime.weather || spacetime.currentWeather || 'CLEAR'
                    };
                    const regionPath = params.encounter?.locationPath || ['九州'];
                    currentCelestial = deriveCurrentCelestial(gameTime, regionPath, []);
                } catch (celestialErr) {
                    Logger.warn('[Agent-G] 获取天象失败，跳过共振计算:', celestialErr.message);
                }

                // 4b. 计算共振并检查变爻触发
                if (currentCelestial) {
                    try {
                        starResonance = calculateStarResonance(character, currentCelestial);
                        Logger.info(
                            `[Agent-G] 角色 ${character.name}(${params.characterId}) 共振计算: ` +
                            `score=${starResonance.score.toFixed(2)}, level=${starResonance.level}`
                        );

                        starTrigger = checkStarYaoTrigger(character, starResonance, modifiedEncounter, currentCelestial);

                        if (starTrigger.trigger) {
                            Logger.info(
                                `[Agent-G] ★ 命星变爻触发! type=${starTrigger.type}, ` +
                                `impactScore ${modifiedEncounter.impactScore || 0} → ${starTrigger.effect.impactScoreTarget || modifiedEncounter.impactScore || 0}`
                            );

                            // 合并到 encounter
                            if (starTrigger.effect.impactScoreTarget != null) {
                                modifiedEncounter.impactScore = starTrigger.effect.impactScoreTarget;
                            }
                            if (starTrigger.effect.isCoreMoment) {
                                modifiedEncounter.isCoreMoment = true;
                            }
                            if (starTrigger.effect.specialEffect) {
                                modifiedEncounter.specialEffects = modifiedEncounter.specialEffects || [];
                                modifiedEncounter.specialEffects.push({
                                    type: starTrigger.effect.specialEffect,
                                    duration: starTrigger.effect.specialEffectDuration,
                                    source: starTrigger.type,
                                    description: starTrigger.description
                                });
                            }

                            // 将命星共振描述合并到 AI 凝练结果中
                            if (starTrigger.description) {
                                const prefix = starTrigger.type === 'star_resonance' ? '【命星共鸣】' : '【命星示警】';
                                condensed.condensedText = `${prefix}${starTrigger.description}\n\n${condensed.condensedText || ''}`;
                            }
                            if (starTrigger.affectedYao) {
                                condensed.affectedYao = starTrigger.affectedYao;
                            }
                        } else {
                            Logger.info(`[Agent-G] 未触发命星变爻: ${starTrigger.description || '条件不满足'}`);
                        }
                    } catch (resonanceErr) {
                        Logger.warn('[Agent-G] 共振计算失败:', resonanceErr.message);
                    }
                }
            }

            // 5. 生成 Embedding 向量（失败不阻塞）
            let vector = null;
            try {
                if (condensed?.condensedText) {
                    vector = await EmbeddingUtil.getEmbedding(condensed.condensedText, null, params.userId);
                }
            } catch (e) {
                Logger.warn('[YaoExperience] Embedding 失败:', e.message);
            }

            // 6. 确定爻位（如果 AI 凝练返回了 position 就用它，否则默认 0）
            const yaoPosition = condensed?.yaoPosition ?? params.yaoPosition ?? 0;
            const sixYao = congenital.sixYao || [];
            const currentYao = sixYao[yaoPosition] || {};

            // 计算 impactScore：优先使用命星触发提升后的值，其次用 AI 凝练的 fieldStrength，最后默认 0.5
            const finalImpactScore = modifiedEncounter.impactScore
                ?? condensed?.resonanceField?.fieldStrength
                ?? 0.5;
            const finalIsCoreMoment = modifiedEncounter.isCoreMoment || false;

            // ═══════════════════════════════════════════════════════════
            // 6.5 【TD-YAOCHAIN-P1】同辰同角色同爻位 → versionHistory 追加合并（孤珠成链）
            // 同一场对话（同辰）内连续多轮触发同一爻位，不再各产一颗语义孤珠，而是追加到
            // 既有经历珠的 versionHistory（append-only，永不改写历史版本）。实现于 yao 链自身，
            // 不调 dialogueBeadService。不同爻位/跨辰仍各产新珠。旧孤珠存量不合并（圈外）。
            // ═══════════════════════════════════════════════════════════
            const ChronicleV2 = require('../models/chronicle-v2');
            const sameCellBead = await ChronicleV2.findOne({
                saveId: params.saveId,
                ownerType: 'character',
                ownerId: params.characterId,
                eventType: 'experience',
                'spacetime.year': spacetime.year,
                'spacetime.month': spacetime.month,
                'spacetime.day': spacetime.day,
                'spacetime.hour': spacetime.hour,
                'yaoAnchor.position': yaoPosition
            }).sort({ createdAt: -1 });

            let bead;
            if (sameCellBead) {
                // —— 合并路径：versionHistory append-only + impactScore 取 max ——
                const vh = sameCellBead.versionHistory || { updateCount: 0, updates: [], currentVersion: '', condensedSummary: '' };
                vh.updates = Array.isArray(vh.updates) ? vh.updates : [];
                vh.updates.push({
                    timestamp: new Date(),
                    previousVersion: vh.currentVersion || sameCellBead.yaoChange?.postManifest || '',
                    currentVersion: condensed?.postManifest || '',
                    triggerEncounter: params.encounter?.observerName || '玩家',
                    shiftDirection: condensed?.shiftDirection || '趋于完整',
                    condensedSummary: condensed?.condensedText || '',
                    impactScore: finalImpactScore
                });
                vh.updateCount = (vh.updateCount || 0) + 1;
                vh.currentVersion = condensed?.postManifest || '';
                vh.condensedSummary = condensed?.condensedText || '';
                sameCellBead.versionHistory = vh;
                sameCellBead.markModified('versionHistory');
                // 合并不碰 yaoChange（首版爻位数据保留初凝语义）；impactScore 取 max、isCoreMoment 取或
                if (sameCellBead.experienceMeta) {
                    sameCellBead.experienceMeta.impactScore = Math.max(
                        sameCellBead.experienceMeta.impactScore || 0,
                        finalImpactScore
                    );
                    sameCellBead.experienceMeta.isCoreMoment =
                        sameCellBead.experienceMeta.isCoreMoment || finalIsCoreMoment;
                    sameCellBead.markModified('experienceMeta');
                }
                await sameCellBead.save();   // timestamps:true 自动刷新 updatedAt
                bead = sameCellBead;

                Logger.info(`[YaoExperience] 变爻经历珠合并: ${bead.entryId} 第${vh.updateCount}版 (${character.name} · ${currentYao.position || '初爻'})`);
                try {
                    const { probe } = require('../utils/probeLogger');
                    probe('爻变-珠合并', `角色=${character.name}(${params.characterId}) 珠=${bead.entryId} 第${vh.updateCount}版 爻位=${yaoPosition}`);
                } catch (_) { /* 埋点静默 */ }
            } else {
            // 7. 通过 chronicleService.record() 写入 ChronicleV2（升维珠子）
            bead = await chronicleService.record({
                gameId: params.gameId,
                saveId: params.saveId,
                userId: params.userId || null,
                layer: 1,
                layerType: 'hour',
                spacetime,
                ownerType: 'character',
                ownerId: params.characterId,
                eventType: 'experience',
                summary: condensed?.condensedText || '',
                narrativeDensity: 'flesh',
                source: 'ai',
                schemaVersion: 2,
                characterAnchor: {
                    characterId: params.characterId,
                    characterName: character.name || '',
                    hexagram: congenital.hexagram.upperTrigram || '',
                    hexagramName: congenital.hexagram.name || '',
                    hexagramSymbol: congenital.hexagram.symbol || ''
                },
                yaoAnchor: {
                    position: yaoPosition,
                    name: currentYao.position || '初爻·足',
                    bodyCoordinate: condensed?.affectedYao?.bodyCoordinate || currentYao.bodyCoordinate || '足/踵',
                    congenitalPhrase: currentYao.physicalDetail || ''
                },
                encounter: params.encounter || {
                    observerType: 'player',
                    observerId: params.userId || '',
                    observerName: '玩家',
                    observerHexagram: '',
                    congenitalRelation: '',
                    interactionSummary: params.dialogueContext?.substring(0, 100) || ''
                },
                yaoChange: {
                    preManifest: condensed?.preManifest || '',
                    postManifest: condensed?.postManifest || '',
                    shiftDirection: condensed?.shiftDirection || '趋于完整',
                    condensedText: condensed?.condensedText || ''
                },
                versionHistory: {
                    updateCount: 1,
                    updates: [{
                        timestamp: new Date(),
                        previousVersion: condensed?.preManifest || '',
                        currentVersion: condensed?.postManifest || '',
                        triggerEncounter: params.encounter?.observerName || '玩家',
                        shiftDirection: condensed?.shiftDirection || '趋于完整',
                        condensedSummary: condensed?.condensedText || ''
                    }],
                    currentVersion: condensed?.postManifest || '',
                    condensedSummary: condensed?.condensedText || ''
                },
                auraField: vector ? {
                    embedding: {
                        vector,
                        model: 'BAAI/bge-large-zh-v1.5',
                        generatedAt: new Date()
                    },
                    auraSignature: condensed?.auraSignature || {},
                    resonanceField: condensed?.resonanceField || {
                        resonanceNodes: [yaoPosition],
                        interferencePattern: '',
                        fieldStrength: 0.5
                    }
                } : undefined,
                experienceMeta: {
                    impactScore: finalImpactScore,
                    isCoreMoment: finalIsCoreMoment,
                    isManual: false
                }
            });

                Logger.info(`[YaoExperience] 变爻经历已记录: ${bead?.entryId} (${character.name} · ${currentYao.position || '初爻'})`);
                // TD-YAOTEST-20260819 YT-1 生产针：变爻经历珠落库（爻变主链实测锚）
                try {
                    const { probe } = require('../utils/probeLogger');
                    probe('爻变-经历珠', `角色=${character.name}(${params.characterId}) 爻位=${currentYao.position || '初爻'}(${yaoPosition}) hexagram=${congenital.hexagram?.name || '-'} impact=${finalImpactScore} coreMoment=${finalIsCoreMoment} entryId=${bead?.entryId || '-'}`);
                } catch (_) { /* 埋点静默 */ }
            }   // ← 关闭 else（TD-YAOCHAIN-P1 合并/新建分支）

            // QMZ-20260908-RELATIONLABEL（TD·dingyined）：关系标签 AI 凝练——独立异步侧链·fire-and-forget·用名非ID·失败降级·不阻塞主链三态齐落
            if (bead && bead.entryId) {
                try {
                    // ★爻变链必须写库，勿改（M15：显式 dryRun:false，不走缺省）
                    require('./relationLabelService').condenseRelationLabel({ gameId, saveId, bead, userId, dryRun: false }).catch(() => {});
                } catch (_) { /* 侧链失败静默·不阻塞主链 */ }
            }

            // ═══════════════════════════════════════════
            // 【存档隔离】写入存档级变爻状态
            // ═══════════════════════════════════════════
            if (params.saveId && congenital?.hexagram?.name) {
                try {
                    const SaveStateService = require('./saveStateService');
                    // TD-YAOCHAIN-P0（2026-08-20 雷定音）：toHexagram 实值化——
                    // 旧坑：读 params.condensed（从未挂参，恒 undefined）→ toHexagram 恒=先天名（no-op）。
                    // 改用局部 condensed；AI 自由文本卦名须过 nayiaEngine 合法性校验（DEBT-22 前科：Prompt↔解析隐式契约），
                    // 非法→回退先天名+warn 针，防污染 getEffectiveHexagram 下游。
                    const toHexagram = this._resolveToHexagram(condensed, congenital);

                    // TD-YAOCHAIN-P2（2026-08-20 雷定音）：形相层漂移接线——
                    // 产珠后施加一次 houtian 漂移（本路径**不传 direction** ⇒ 由引擎按**当前基线**爻性兜底定向；
                    // ★2026-09-22 D 闸改形：旧口径"方向由 nayiaEngine **先天**爻位推导"已废——见 `会典 28` 补·六爻流转链路。
                    // Δ 取引擎默认 0.1——AI 裁定 driftAmount 属 YAOENGINE-E2 批次）。
                    // ★7 闸延续：全程不动 acquiredHexagram。
                    // ★MAINLINE-A 第5步：补 `atDay`/`nowDay`（游戏内日序号·来源 `gameTime`）——
                    //   本路径 `gameTime` 是入参（:552 解构）⇒ 有则入日轴；★取不到 ⇒ null ⇒ 引擎不写 atDay。
                    // ★★2026-09-23（`TD-20260923-MAINLINE-A` 第3步·①三写者收口·P0 裁定取 (i)）：
                    //   **删掉旧 :354 那条「无条件 `recordYaoChange`」**，改为**先做 drift、捕获结果**，
                    //   仅当 `drift.applied && drift.crossed` 才写 `yaoHistory`；且与
                    //   `dialogueBeadService._applyYaoVerdictDrift` **抽同一 helper**
                    //   （`services/crossedYaoHistoryRecorder`）⇒ 否则"同一语义"从两处变**三处**（`会典 85` 形态①）。
                    //   ★旧病三条（锁位表 §四-3）：①**顺序**（先 yaoHistory 后 drift ⇒ `saturated` 时
                    //     `yaoHistory` 已留一条基线未动的伪记录）②**不写 `driftAmount`** ⇒ ★8 重放对账在该路恒偏
                    //     ③与 `_applyYaoVerdictDrift` 的门槛/顺序/方向三处不一致。
                    //   ★顺序重排会改并发窗口（本文件两处都是"读-改-写整档"）⇒ 现只剩**一轮**读改写
                    //     （旧状是两轮）⇒ **窗口变窄**；★`setCharacterState` 的 VersionError 重试机制**不动**。
                    //   ★红线 2 不破：**低势仍入 `driftHistory`**（漂移内含入账），只是**不进 `yaoHistory`**；
                    //     ★自陈"houtian/yaoHistory 由 `_applyYaoVerdictDrift` 独占"**已过期**（见 :573 更正）
                    //     ⇒ 现行口径 = **由 `crossedYaoHistoryRecorder` 统一**（本路径与辰级路同一出口）。
                    // ★★**就地修（2026-09-23 · P3 反核 P1-3 顺带）**：原引用 `gameTime` —— 它在**本函数里
                    //   **未定义**（`const gameTime = ` 只存在于 `show` 分支内）⇒ 运行时恒抛
                    //   `ReferenceError: gameTime is not defined`，被 `catch (driftErr)` 吞成一行 warn
                    //   ⇒ ★**漂移恒失败**。旧状被"无条件 `recordYaoChange`"掩盖（账照写）；收口后该路径
                    //   **一条 `yaoHistory` 都不会写**。★修法 = 取**入参**里的游戏时辰（本函数收
                    //   `params.worldState`·与 `_extractSpacetime` 同源）⇒ **不新增读档**。
                    //   ★机械钉：`tests/yao-writer-single-authority.test.js` (f)/(g)（(g) 改为钉"已修"）。
                    try {
                        const HoutianStateEngine = require('./houtianStateEngine');
                        const _gt = params.worldState?.gameTime || null;
                        const _atDay = _gt ? HoutianStateEngine.gameDayOf(_gt) : null;
                        const driftResult = await SaveStateService.recordHoutianDrift(params.saveId, params.characterId, {
                            yao: yaoPosition,
                            beadId: bead?.entryId || '',
                            rationale: 'recordYaoExperience 接线（P2 默认强度）',
                            atDay: _atDay,
                            nowDay: _atDay
                        }, congenital.hexagram.name);
                        if (driftResult.applied && driftResult.crossed) {
                            await require('./crossedYaoHistoryRecorder').recordCrossedYaoHistory({
                                saveId: params.saveId,
                                characterId: params.characterId,
                                congenitalName: congenital.hexagram.name,
                                drift: driftResult,                 // ★捕获结果（含 prev/new lines 与 forceStrength）
                                changedYao: yaoPosition,
                                trigger: params.type || 'dialogue',
                                beadId: bead?.entryId || '',
                                level: 'chen'                       // E3-PROMPT Step3：第三调用方级别标注（辰级即时事件）
                                // ★本路径不传 direction / driftAmount（与旧行为一致：引擎按当前基线兜底定向、Δ=默认）
                            });
                        } else {
                            // ★诚实留痕：本路径**漂移了但未覆盖** ⇒ **不进历史链**（仍已入 driftHistory·红线 2）
                            try {
                                const { probe } = require('../utils/probeLogger');
                                probe('爻变-历史链', `角色=${character.name}(${params.characterId}) 爻位=${yaoPosition} 未跨临界 ⇒ 只入 driftHistory（门槛=${HoutianStateEngine.THETA_COVER} 势=${typeof driftResult.forceStrength === 'number' ? driftResult.forceStrength.toFixed(3) : '-'}）`);
                            } catch (_) { /* 埋点静默 */ }
                        }
                    } catch (driftErr) {
                        Logger.warn('[Houtian] 形相漂移记录失败（非阻塞）:', driftErr.message);
                    }
                    Logger.info(`[Archive] 存档级变爻已记录: saveId=${params.saveId}, cid=${params.characterId}`);
                    // TD-YAOCHAIN-P0 生产针：存档级变爻实值落库可见化
                    try {
                        const { probe } = require('../utils/probeLogger');
                        probe('爻变-存档级', `角色=${character.name}(${params.characterId}) ${congenital.hexagram.name}→${toHexagram} changedYao=[${yaoPosition}] bead=${bead?.entryId || '-'}`);
                    } catch (_) { /* 埋点静默 */ }
                } catch (archiveErr) {
                    Logger.warn('[Archive] 存档级变爻记录失败（非阻塞）:', archiveErr.message);
                }
            }

            // ═══════════════════════════════════════════
            // 【Agent-O3 新增】应物交互检测与双向链接
            // ═══════════════════════════════════════════
            let reflectionBead = null;
            const objectAnchor = await this._detectObjectInteraction(params);

            // TODO-OBJ-01-INTANGIBLE-TRIGGER:
            //   无形之物的映照触发条件当前为简化版。
            //   后续需由 AI 层在对话中主动识别功法施展、称号提及、传承领悟等意象，
            //   系统层仅负责记录，不强制解析自然语言。
            //   有形之物：物理交互（拿起、使用、触碰）触发
            //   无形之物：提及、施展、传授、领悟才触发
            //   依赖：对话系统的意图识别模块升级
            //   当前处理：有形/无形共用同一触发路径，待对话系统扩展后接入
            if (objectAnchor) {
                try {
                    let perceivedImagery = this._extractPerceivedImagery(
                        params.dialogueContext, params.encounter, objectAnchor, character
                    );

                    // Task-OBJ-03: 归属变更分支，差异化感知意象
                    if (objectAnchor.ownershipChange) {
                        const { newOwnerType, newOwnerId, reason } = objectAnchor.ownershipChange;
                        perceivedImagery = this._buildOwnershipImagery(
                            objectAnchor.objectName, newOwnerType, newOwnerId, reason
                        );
                    }

                    const isWorldObservation = params.encounter?.interactionType === 'scene_enter'
                        && !params.objectId && !params.encounter?.objectAnchor;

                    reflectionBead = await chronicleService.recordReflection({
                        objectAnchor: {
                            objectId: objectAnchor.objectId,
                            objectName: objectAnchor.objectName,
                            hexagram: objectAnchor.hexagram || '',
                            element: objectAnchor.element || ''
                        },
                        reflection: {
                            observerType: isWorldObservation ? 'world' : 'character',
                            observerId: isWorldObservation ? 'world' : params.characterId,
                            observerHexagram: isWorldObservation ? '' : this._getObserverHexagramSymbol(character),
                            observerMood: params.encounter?.observerMood || '',
                            sceneId: spacetime.sceneId || '',
                            celestialTrigram: params.encounter?.celestialTrigram || '',
                            perceivedImagery: perceivedImagery,
                            stateTransition: null
                        },
                        linkedExperienceId: bead?.entryId || null,
                        spacetime,
                        gameId: params.gameId,
                        saveId: params.saveId,
                        userId: params.userId || null,
                        source: 'ai'
                    });

                    if (reflectionBead && reflectionBead.entryId) {
                        Logger.info(`[YaoExperience] 应物映照已记录: ${reflectionBead.entryId} (应物=${objectAnchor.objectId})`);
                    }

                    // Task-OBJ-03: 归属变更后更新存档级归属
                    if (objectAnchor.ownershipChange && reflectionBead && params.saveId) {
                        const { newOwnerType, newOwnerId, reason } = objectAnchor.ownershipChange;
                        try {
                            const SaveStateService = require('./saveStateService');
                            await SaveStateService.transferOwnership(
                                params.saveId,
                                params.gameId || '',
                                objectAnchor.objectId,
                                { ownerType: newOwnerType, ownerId: newOwnerId },
                                reason,
                                reflectionBead.entryId || ''
                            );
                            Logger.info(`[YaoExperience] 归属变更已记录: ${objectAnchor.objectId} -> ${newOwnerType}:${newOwnerId} (${reason})`);
                        } catch (ownershipErr) {
                            Logger.warn('[YaoExperience] 归属变更存档记录失败（非阻塞）:', ownershipErr.message);
                        }
                    }

                    // 双向填充 linkedId：更新 experience 珠子的 linkedReflectionId
                    if (bead && reflectionBead) {
                        try {
                            await chronicleService.update(bead.entryId, {
                                linkedReflectionId: reflectionBead.entryId
                            });
                            Logger.debug(`[YaoExperience] 双向链接已建立: experience=${bead.entryId} <-> reflection=${reflectionBead.entryId}`);
                        } catch (linkErr) {
                            Logger.warn('[YaoExperience] 双向链接更新失败（非阻塞）:', linkErr.message);
                        }
                    }
                } catch (reflectionErr) {
                    Logger.warn('[YaoExperience] 应物映照生成失败（非阻塞）:', reflectionErr.message);
                }
            }

            // ═══════════════════════════════════════════
            // 8. 【Agent-G 新增】额外写入 star_resonance 珠子
            // ═══════════════════════════════════════════
            let starResonanceBead = null;
            if (starTrigger && starTrigger.trigger) {
                try {
                    const starBeadData = buildStarResonanceBead({
                        character,
                        characterId: params.characterId,
                        currentCelestial,
                        starResonance,
                        starTrigger,
                        condensedExperience: condensed,
                        modifiedEncounter,
                        recordedExperience: bead
                    });
                    starResonanceBead = await chronicleService.record(starBeadData);
                    Logger.info(`[Agent-G] ★ star_resonance 珠子已记录: ${starResonanceBead?.entryId}`);
                } catch (starBeadErr) {
                    Logger.warn('[Agent-G] star_resonance 珠子写入失败:', starBeadErr.message);
                }
            }

            return {
                experienceBead: bead,
                starResonanceBead: starResonanceBead,
                reflectionBead: reflectionBead,
                resonance: starResonance,
                trigger: starTrigger
            };

        } catch (err) {
            Logger.error('[YaoExperience] 记录变爻经历失败:', err.message);
            // 不抛出错误，避免阻塞对话主流程
            return null;
        }
    }

    /**
     * YAO-EXP-01 甲方案（2026-08-22 雷定音·【过渡产物】）：辰凝触动时的轻量经历珠产珠。
     *
     * ═══ 过渡标注（雷定音原话：「后续会随着观测台更新而大改，先标好备注和注释」）═══
     * 本函数是观测台爻变面板（js/observatory/beads-yao.js）与主窗口角色卡经历区
     * （GET /chronicle/experiences/panel）的临时数据源——观测台重构（TRACK OBS-REFACTOR-01）
     * 时「经历珠」语义将重新定义，本函数届时大改或废弃。
     * 勿在本函数上叠加新能力；新需求一律等观测台重构定音。
     * ═══════════════════════════════════════════════════════════════════
     *
     * 与 recordYaoExperience（A 门时代一把梭重函数，E2 撤 A 门后无生产调用方）的区别：
     * - 零 AI 调用：summary/postManifest 直接用辰凝双产物（判定那轮已烧过 AI，不重复凝练）；
     * - 零状态写入：houtian/yaoHistory 由 `services/crossedYaoHistoryRecorder`（**唯一出口**）
     *   与 `DialogueBeadService._applyYaoVerdictDrift`（辰级路调用方）统一承担（防双写）；
     *   ★2026-09-23 更正（P3 反核 P1-5）：旧注释写「由 `_applyYaoVerdictDrift` **独占**」**已成过期事实**
     *   —— 收口后新增了 helper 这一出口（`yaoExperienceService` 存档隔离块也改走它）。
     * - 零命星共振 / embedding / 应物交互（过渡从简）；
     * - 保留 Y-P1 同辰同角色同爻位合并（versionHistory append-only）——面板消费依赖该结构。
     *
     * @param {Object}  params
     * @param {String}  params.gameId
     * @param {String}  params.saveId
     * @param {String}  [params.userId]
     * @param {String}  params.characterId
     * @param {Object}  params.character  - 角色 lean 对象（辰凝循环已读，避免二次查库）
     * @param {Object}  params.gameTime   - { year, month, day, hour }
     * @param {String}  [params.sceneId]   - 封珠场景 sceneId（YAO-EXP-FIX：经历珠须记录激发场景）
     * @param {String}  [params.sceneName] - 场景显示名（观测台地点展示）
     * @param {Object}  params.yaoVerdict - 辰凝判定（已 normalize；touched=true 才会进来）
     * @param {String}  params.summary    - 辰凝 summary（她的记忆凝练）
     * @param {String}  [params.beadId]   - 来源角色珠 entryId
     * @returns {Object|null} 新建或合并的 ChronicleV2 珠
     */
    static async recordCondenseExperience({ gameId, saveId, userId = null, characterId, character, gameTime, yaoVerdict, summary, sceneId = '', sceneName = '', beadId = '' }) {
        const { probe } = require('../utils/probeLogger');
        try {
            const congenital = character?.congenital;
            if (!saveId || !congenital?.hexagram?.name) {
                probe('经历-辰凝产珠', '角色=' + characterId + ' 跳过=' + (!saveId ? '无saveId' : '无先天卦'));
                return null;
            }
            const yaoPosition = yaoVerdict?.yaoPosition;
            if (!Number.isInteger(yaoPosition) || yaoPosition < 0 || yaoPosition > 5) return null;
            const sixYao = congenital.sixYao || [];
            const currentYao = sixYao[yaoPosition] || {};
            const charName = character?.name || characterId;
            const spacetime = this._extractSpacetime({ gameTime: gameTime || {} }, gameId);
            // YAO-EXP-FIX（2026-08-23 雷实测钓出）：经历珠必须锚定激发场景——调用方传入优先
            if (sceneId) spacetime.sceneId = sceneId;
            const directionText = yaoVerdict.driftDirection === 'yang' ? '向阳漂移' : '向阴漂移';
            const postManifest = yaoVerdict.postManifest || '';
            // 过渡口径：以辰凝裁定量为影响度近似（(0,1]），未裁量默认 0.1；观测台重构时复审
            const impact = (typeof yaoVerdict.driftAmount === 'number' && yaoVerdict.driftAmount > 0)
                ? Math.min(yaoVerdict.driftAmount, 1) : 0.1;

            const ChronicleV2 = require('../models/chronicle-v2');
            const chronicleService = require('./chronicleService');

            // Y-P1 合并口径复刻：同辰同角色同爻位 → versionHistory append-only（永不改写历史版本）
            const sameCellBead = await ChronicleV2.findOne({
                saveId,
                ownerType: 'character',
                ownerId: characterId,
                eventType: 'experience',
                'spacetime.year': spacetime.year,
                'spacetime.month': spacetime.month,
                'spacetime.day': spacetime.day,
                'spacetime.hour': spacetime.hour,
                'yaoAnchor.position': yaoPosition
            }).sort({ createdAt: -1 });

            if (sameCellBead) {
                const vh = sameCellBead.versionHistory || { updateCount: 0, updates: [], currentVersion: '', condensedSummary: '' };
                vh.updates = Array.isArray(vh.updates) ? vh.updates : [];
                vh.updates.push({
                    timestamp: new Date(),
                    previousVersion: vh.currentVersion || '',
                    currentVersion: postManifest,
                    triggerEncounter: '封珠辰凝',
                    shiftDirection: directionText,
                    condensedSummary: summary || '',
                    impactScore: impact
                });
                vh.updateCount = (vh.updateCount || 0) + 1;
                vh.currentVersion = postManifest;
                vh.condensedSummary = summary || '';
                sameCellBead.versionHistory = vh;
                sameCellBead.markModified('versionHistory');
                if (sameCellBead.experienceMeta) {
                    sameCellBead.experienceMeta.impactScore = Math.max(sameCellBead.experienceMeta.impactScore || 0, impact);
                    sameCellBead.markModified('experienceMeta');
                }
                await sameCellBead.save();   // timestamps:true 自动刷新 updatedAt
                probe('经历-辰凝产珠', '角色=' + charName + '(' + characterId + ') 合并=' + sameCellBead.entryId + ' 第' + vh.updateCount + '版 爻位=' + yaoPosition);
                return sameCellBead;
            }

            const bead = await chronicleService.record({
                gameId,
                saveId,
                userId,
                layer: 1,
                layerType: 'hour',
                spacetime,
                ownerType: 'character',
                ownerId: characterId,
                eventType: 'experience',
                summary: summary || '',
                narrativeDensity: 'flesh',
                source: 'ai',
                schemaVersion: 2,
                characterAnchor: {
                    characterId,
                    characterName: charName,
                    hexagram: congenital.hexagram.upperTrigram || '',
                    hexagramName: congenital.hexagram.name || '',
                    hexagramSymbol: congenital.hexagram.symbol || ''
                },
                yaoAnchor: {
                    position: yaoPosition,
                    name: currentYao.position || '初爻·足',
                    bodyCoordinate: currentYao.bodyCoordinate || '足/踵',
                    congenitalPhrase: currentYao.physicalDetail || ''
                },
                encounter: {
                    observerType: 'player',
                    observerId: userId || '',
                    observerName: '玩家',
                    observerHexagram: '',
                    congenitalRelation: '',
                    // YAO-EXP-FIX（2026-08-23 雷实测钓出）：观测台经历珠地点展示读 encounter.locationName
                    locationName: sceneName || '',
                    interactionSummary: (yaoVerdict.rationale || '').substring(0, 100)
                },
                yaoChange: {
                    preManifest: '',
                    postManifest,
                    // schema 枚举闸：yaoChange.shiftDirection 仅许 ['趋于完整','趋于破碎','凝练归档']——
                    // 过渡口径固定默认值（同 recordYaoExperience 缺省）；真实漂移方向见 versionHistory.updates.shiftDirection（自由串）与存档 driftHistory
                    shiftDirection: '趋于完整',
                    condensedText: summary || ''
                },
                versionHistory: {
                    updateCount: 1,
                    updates: [{
                        timestamp: new Date(),
                        previousVersion: '',
                        currentVersion: postManifest,
                        triggerEncounter: '封珠辰凝',
                        shiftDirection: directionText,
                        condensedSummary: summary || ''
                    }],
                    currentVersion: postManifest,
                    condensedSummary: summary || ''
                },
                experienceMeta: {
                    impactScore: impact,
                    isCoreMoment: false,   // 过渡口径：不判核心时刻；观测台重构时复审
                    isManual: false
                }
            });
            // chronicleService.record 对 player/character 珠会以 coreMomentDetector 输出整体覆写 experienceMeta
            // （A 门时代同款静默行为）——产珠后补丁回写裁定量影响度；isCoreMoment 留检测器判定
            if (bead?.entryId) {
                await ChronicleV2.updateOne(
                    { entryId: bead.entryId },
                    { $set: { 'experienceMeta.impactScore': impact } }
                );
                bead.experienceMeta = { ...(bead.experienceMeta || {}), impactScore: impact };
            }
            probe('经历-辰凝产珠', '角色=' + charName + '(' + characterId + ') 新建=' + (bead?.entryId || '-') + ' 爻位=' + yaoPosition + ' 量=' + (yaoVerdict.driftAmount ?? '默认') + ' 源珠=' + beadId);
            // ★TD-20261026-RELATION-A（M1·2026-10-26）：关系标签凝练**接回活链**——
            //   旧唯一调用点在 recordYaoExperience（E2 撤 A 门后无生产调用方）⇒ 关系标签 0 产出；
            //   本处 = 活链（封珠即凝辰珠记忆落库后）fire-and-forget，不 await、失败降级、不阻塞辰凝。
            this._fireRelationLabelCondense({ gameId, saveId, bead, userId });
            return bead;
        } catch (e) {
            Logger.warn('[YaoExperience] 辰凝经历珠产珠失败（非阻塞）:', e.message);
            try { probe('经历-辰凝产珠', '角色=' + characterId + ' 失败=' + e.message); } catch (_) { /* 埋点静默 */ }
            return null;
        }
    }

    /**
     * ★TD-20261026-RELATION-A（M1·2026-10-26）：关系标签凝练的**活链接线**（fire-and-forget）。
     *
     * 为什么单开一个静态包装（而不是在 recordCondenseExperience 里 require 直调）：
     *   · 可被测试直接 spy（P-1 判据：活链必须真的调一次），不必构造整条辰凝链；
     *   · 失败**永不外抛/不产生 unhandled rejection**（P-2）——`condenseRelationLabel` 自身也永不 throw。
     * ★边界：本方法只接线，不改闸、不改 prompt、不写库；落库由 relationLabelService 负责。
     *
     * @param {{gameId:string,saveId:string,bead:Object,userId?:string}} p
     * @returns {Promise|null} 不 await 的 Promise（调用方忽略）；无 bead.entryId 直接 null
     */
    static _fireRelationLabelCondense({ gameId, saveId, bead, userId = null } = {}) {
        try {
            if (!bead || !bead.entryId) return null;
            return require('./relationLabelService')
                // ★爻变链必须写库，勿改（M15：显式 dryRun:false，不走缺省）
                .condenseRelationLabel({ gameId, saveId, bead, userId, dryRun: false })
                .catch(() => null);
        } catch (_) {
            return null;
        }
    }

    /**
     * AI 凝练爻变 — 核心 Prompt
     * 
     * 调用 modelProvider.condense() 生成爻变描述。
     * 失败时由调用方捕获并降级。
     */
    static async _condenseYaoChange(params) {
        const { character, congenital, yaoPosition, dialogueContext, encounter } = params;

        const sixYao = congenital.sixYao || [];
        const currentYao = yaoPosition !== undefined ? sixYao[yaoPosition] : null;
        const hexagramName = congenital.hexagram?.name || '未知卦象';

        const prompt = `你是一位易经爻变记录员。请根据以下信息生成一次爻变记录。

【角色】${character.name}
【本命卦】${hexagramName} ${congenital.hexagram?.symbol || ''}
【六爻信息】
${sixYao.map((y, i) => `${i}·${y.position || ''}·${y.bodyCoordinate || ''}：${y.physicalDetail || ''}`).join('\n')}

${currentYao ? `【本次触动爻位】${currentYao.position || ''} · ${currentYao.bodyCoordinate || ''} · ${currentYao.lifeStage || ''}
【先天爻辞】${currentYao.physicalDetail || ''}
【当前版本】${currentYao.systemXin || ''}` : '【本次触动爻位】由你根据对话上下文判定'}

【缘相遇者】${encounter?.observerName || '玩家'}（${encounter?.observerHexagram || ''}）
【先天相合类型】${encounter?.congenitalRelation || ''}

【对话上下文】
${dialogueContext || '（无对话上下文）'}

请生成以下 JSON（严格遵守格式，不要 markdown 代码块）：

{
  "yaoPosition": 0,
  "preManifest": "触动前的爻位描述",
  "postManifest": "触动后更新的爻位描述",
  "shiftDirection": "趋于完整",
  "condensedText": "本次爻变的凝练文本（50-100字，要求具体、有画面感）",
  "auraSignature": {
    "temperature": "寒",
    "space": "封闭",
    "danger": "安",
    "light": "微",
    "sound": "静",
    "touch": "涩"
  },
  "resonanceField": {
    "resonanceNodes": [0],
    "interferencePattern": "干涉图样描述（20字内）",
    "fieldStrength": 0.5
  }
}

要求：
1. yaoPosition: 0~5 的整数，判定本次对话最触动的爻位
2. postManifest 必须基于先天爻辞进行更新，不能凭空编造
3. condensedText 必须包含：身体部位、空间细节、情感变化
4. shiftDirection 只能是"趋于完整"或"趋于破碎"
5. auraSignature 六维标签必须与 condensedText 的气质一致
6. 返回纯 JSON，不要任何解释或 markdown`;

        // 使用用户配置的 AI 设置（如果传入）
        const aiConfig = params.aiSettings ? {
            apiKey: params.aiSettings.apiKey,
            apiUrl: params.aiSettings.apiUrl,
            model: params.aiSettings.model
        } : null;
        const resultText = await modelProvider.condense(prompt, { temperature: 0.5, maxTokens: 1024, aiConfig, jsonMode: true });

        // 解析 JSON 响应
        let result = null;
        try {
            // 尝试直接解析
            result = JSON.parse(resultText);
        } catch (e) {
            // 尝试提取 JSON 块（去除可能的 markdown 代码块）
            // 策略 1：匹配 ```json ... ``` 代码块
            const codeBlockMatch = resultText.match(/```(?:json)?\s*([\s\S]*?)```/);
            if (codeBlockMatch) {
                try {
                    result = JSON.parse(codeBlockMatch[1].trim());
                } catch (e2) { /* ignore */ }
            }
            
            // 策略 2：匹配最外层的大括号
            if (!result) {
                const firstBrace = resultText.indexOf('{');
                const lastBrace = resultText.lastIndexOf('}');
                if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
                    try {
                        result = JSON.parse(resultText.substring(firstBrace, lastBrace + 1));
                    } catch (e3) { /* ignore */ }
                }
            }
            
            if (!result) {
                throw new Error('AI 返回无法解析为 JSON: ' + resultText.substring(0, 200));
            }
        }

        // 验证必需字段
        if (!result.condensedText) {
            throw new Error('AI 返回缺少 condensedText');
        }

        return {
            yaoPosition: result.yaoPosition ?? yaoPosition ?? 0,
            preManifest: result.preManifest || '',
            postManifest: result.postManifest || '',
            shiftDirection: result.shiftDirection || '趋于完整',
            condensedText: result.condensedText,
            auraSignature: result.auraSignature || {},
            resonanceField: result.resonanceField || { resonanceNodes: [], interferencePattern: '', fieldStrength: 0.5 }
        };
    }

    /**
     * 凝练降级 — AI 失败时的兜底数据
     */
    static _fallbackCondense(params, congenital) {
        const sixYao = congenital.sixYao || [];
        const yaoPosition = params.yaoPosition || 0;
        const yao = sixYao[yaoPosition] || {};
        const dialogueSnippet = params.dialogueContext?.substring(0, 50) || '';

        return {
            yaoPosition,
            preManifest: yao.physicalDetail || '',
            postManifest: `${yao.physicalDetail || ''}（经${params.encounter?.observerName || '玩家'}触动）`,
            shiftDirection: '趋于完整',
            condensedText: `${params.encounter?.observerName || '玩家'}与${congenital.hexagram?.name || '角色'}相遇，${dialogueSnippet}...`,
            auraSignature: { temperature: '温', space: '半开', danger: '安', light: '微', sound: '静', touch: '温' },
            resonanceField: { resonanceNodes: [yaoPosition], interferencePattern: '默认干涉', fieldStrength: 0.3 }
        };
    }

    /**
     * 从 worldState 提取皇极时空坐标
     */
    static _extractSpacetime(worldState, gameId) {
        if (!worldState) {
            return { year: 1, month: 1, day: 1, hour: 0, hourName: '子时', sceneId: '' };
        }
        // P1-4（2026-08-09）：优先读取嵌套 gameTime（时间推进后更新的结构），兼容旧格式。
        // 原实现只读顶层 worldState.year，游戏时间在 gameTime 嵌套时恒落 year=1，
        // 导致 experience 珠 spacetime 与同对话的场域应象珠（3421-1-1）不一致。
        const gt = worldState.gameTime || worldState;
        const hour = (gt.hour !== undefined ? gt.hour : null) ?? worldState.hour ?? 0;
        return {
            year: gt.year || worldState.year || 1,
            month: gt.month || worldState.month || 1,
            day: gt.day || worldState.day || 1,
            hour,
            // YAO-EXP-FIX（2026-08-23 雷实测钓出）：hourName 缺省时从 hour 推地支，不再恒兜底「子时」
            hourName: gt.hourName || worldState.hourName || this._hourToBranchName(hour),
            sceneId: worldState.currentLocation || '',
            calendarName: gt.calendarName || worldState.calendarName || ''
        };
    }

    /**
     * 小时索引（0~11）转时辰地支名——YAO-EXP-FIX（2026-08-23）：_extractSpacetime 兜底用
     */
    static _hourToBranchName(hour) {
        const names = ['子时', '丑时', '寅时', '卯时', '辰时', '巳时', '午时', '未时', '申时', '酉时', '戌时', '亥时'];
        const h = Number.isInteger(hour) ? hour : 0;
        return names[((h % 12) + 12) % 12];
    }

    /**
     * 时辰地支转小时索引（0~11）
     */
    static _branchToHourIndex(branch) {
        // BATCH-E E-3：旧码映射表**只认裸地支**且 `?? 0` 静默兜底 ⇒ 库存 `hourName='辰时'`（带时）
        // 会被静默落成 **子时(0)**（错值不报错，违反④「无据不判」）。改走单一来源并留痕。
        const res = require('../utils/hour-name').toHourIndex(branch, null);
        if (!res.resolved) {
            try {
                require('../utils/probeLogger').probe('时辰-无法识别', '输入=' + JSON.stringify(branch) + ' ⇒ 落子时(0)');
            } catch (_) { /* 埋点静默 */ }
        }
        return res.hour;
    }

    /**
     * 月份转季节
     */
    static _monthToSeason(month) {
        if (month >= 1 && month <= 3) return '春';
        if (month >= 4 && month <= 6) return '夏';
        if (month >= 7 && month <= 9) return '秋';
        if (month >= 10 && month <= 12) return '冬';
        return '春';
    }

    // ═══════════════════════════════════════════════════════════
    // 【Agent-O3 新增】应物交互检测辅助方法
    // ═══════════════════════════════════════════════════════════

    /**
     * 检测当前变爻经历是否涉及应物交互
     * Task-OBJ-03: 新增归属变更检测分支
     */
    static async _detectObjectInteraction(params) {
        // 归属变更检测（优先于普通交互检测）
        if (params.encounter?.ownershipChange) {
            const { objectId, newOwnerType, newOwnerId, reason } = params.encounter.ownershipChange;
            const ObjectModel = require('../models/object');
            const gameId = params.gameId || null;
            const object = gameId
                ? await ObjectModel.findOne({ gameId, objectId })
                : await ObjectModel.findOne({ objectId });
            if (!object) {
                Logger.warn(`[YaoExperience] 归属变更检测到未知应物: ${objectId}`);
                return null;
            }
            return {
                objectId: object.objectId,
                objectName: object.name,
                hexagram: object.congenital?.hexagram || '',
                element: object.congenital?.element || '',
                ownershipChange: {
                    newOwnerType,
                    newOwnerId,
                    reason
                }
            };
        }
        if (params.objectId) {
            return {
                objectId: params.objectId,
                objectName: params.objectName || params.objectId,
                hexagram: params.objectHexagram || '',
                element: params.objectElement || ''
            };
        }
        if (params.encounter?.objectAnchor) {
            return {
                objectId: params.encounter.objectAnchor.objectId,
                objectName: params.encounter.objectAnchor.objectName,
                hexagram: params.encounter.objectAnchor.hexagram || '',
                element: params.encounter.objectAnchor.element || ''
            };
        }
        if (params.encounter?.interactionType === 'scene_enter' && params.sceneObjects && params.sceneObjects.length > 0) {
            const primaryObject = params.sceneObjects[0];
            return {
                objectId: primaryObject.objectId || primaryObject.id,
                objectName: primaryObject.name || primaryObject.objectName || '未知应物',
                hexagram: primaryObject.hexagram || '',
                element: primaryObject.element || ''
            };
        }
        if (params.encounter?.interactionType === 'use' && params.encounter?.targetObjectId) {
            return {
                objectId: params.encounter.targetObjectId,
                objectName: params.encounter.targetObjectName || params.encounter.targetObjectId,
                hexagram: params.encounter.targetHexagram || '',
                element: params.encounter.targetElement || ''
            };
        }
        return null;
    }

    /**
     * 获取观察者角色卦象 symbol（优先后天，回退先天）
     */
    static _getObserverHexagramSymbol(character) {
        const hexName = getEffectiveHexagram(character);
        if (!hexName) return '';
        try {
            const result = nayiaEngine.deriveHexagram(hexName);
            return result?.symbol || '';
        } catch (err) {
            Logger.warn('[YaoExperienceService] 推导观察者卦象 symbol 失败:', err.message);
            return '';
        }
    }

    /**
     * 构建归属变更的感知意象
     */
    static _buildOwnershipImagery(objectName, ownerType, ownerId, reason) {
        const reasonMap = {
            'transfer': `${objectName}易主，归入${ownerId || '某人'}之手`,
            'inherit': `${objectName}承继而下，归于${ownerId || '传人'}`,
            'found': `${ownerId || '某人'}于某处得${objectName}，因缘际会`,
            'lost': `${objectName}失落无主，去向成谜`,
            'forge': `${objectName}新铸初成，尚无其主`,
            'stolen': `${objectName}被人窃走，持有者换作${ownerId || '某人'}`
        };
        return reasonMap[reason] || `${objectName}归属变更`;
    }

    /**
     * 提取映照意象文本
     */
    static _extractPerceivedImagery(dialogueContext, encounter, objectAnchor, character) {
        if (encounter?.perceivedImagery) return encounter.perceivedImagery;
        if (encounter?.interactionSummary) {
            return `${character.name || '角色'}于${encounter.sceneId || '此'}遇${objectAnchor.objectName}，${encounter.interactionSummary}`;
        }
        const contextSnippet = (dialogueContext || '').substring(0, 80);
        if (contextSnippet) {
            return `${character.name || '角色'}观照${objectAnchor.objectName}，${contextSnippet}...`;
        }
        return `${objectAnchor.objectName}静置于场中，${character.name || '角色'}行过，镜面无波`;
    }
}

module.exports = YaoExperienceService;