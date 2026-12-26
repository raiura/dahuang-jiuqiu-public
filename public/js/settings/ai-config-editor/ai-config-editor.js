/**
 * AI配置编辑器 2.0
 * 主控制器，负责渲染、事件委托、数据收集与标准格式转换。
 *
 * 子模块通过 prototype 扩展注入：
 * - ai-config-editor-data.js      默认配置、模型列表、预设加载
 * - ai-config-editor-utils.js     HTML 转义、API Key 清理
 * - ai-config-editor-connection.js 连接设置 UI 更新
 * - ai-config-editor-generation.js 生成参数与停止序列
 * - ai-config-editor-module.js    模块专属配置面板
 * - ai-config-editor-presets.js   预设管理
 * - ai-config-editor-test.js      测试连接
 */

class AIConfigEditor {
    constructor(options = {}) {
        this.containerId = options.containerId || 'aiConfigContainer';
        this.onChange = options.onChange || (() => {});
        this.onSave = options.onSave || (() => {});

        this.config = this.getDefaultConfig();
        this.presets = this.loadPresets();
        this.selectedPresetId = window.AIPresetManager ? window.AIPresetManager.getSelectedPresetId() : null;
        this.models = this.getModelList();

        this.init();
    }

    init() {
        this.render();

        // 尝试从 localStorage 恢复已有配置
        try {
            let loaded = false;
            if (window.AIConfigStandard) {
                const stdConfig = window.AIConfigStandard.loadFromStorage();
                if (stdConfig) {
                    const converted = this.fromStandardConfig(stdConfig);
                    this.loadData(converted);
                    loaded = true;
                    console.log('[AIConfigEditor] 已从标准格式 v2.0 加载');
                }
            }
            if (!loaded) {
                const saved = localStorage.getItem('galgame_ai_settings');
                if (saved) {
                    const parsed = JSON.parse(saved);
                    if (parsed.model && (parsed.model.apiKey || parsed.model.name)) {
                        this.loadData(parsed);
                    }
                }
            }
        } catch (e) {
            console.warn('[AIConfigEditor] 加载本地配置失败:', e);
        }

        this.attachEvents();
        this.updateParamDescription('temperature');
        this.collectData();

        // 异步从后端加载预设，与本地合并（后端优先）
        this.loadPresetsFromBackend();
        // ★2e：能力开关后端回填（★必须在上面 collectData() 之后：init 的 collectData 会按 DOM 默认把
        //   capabilities 重写成 true；本方法以**后端为准**覆盖，再 setChecked + 重跑 collectData）
        this.loadCapabilitiesFromBackend();
    }

    /**
     * ★2e：从后端 GET /user/settings/ai-config 回填能力开关（**后端优先**；LS 可能过时/换浏览器就没了）。
     * 时序（二选一，本批选"collectData 之后再走一次"）：
     *   init(): render → LS loadData → attachEvents → collectData()（此时 DOM 默认勾上 ⇒ config=true）
     *        → 本方法：GET 后端 → 有 capabilities ⇒ 覆盖 this.config.capabilities → setChecked → **再 collectData()**
     *   ⇒ 之后 this.config.capabilities 与 DOM 都与后端一致；用户改勾选时 collectData 仍按 DOM（正常行为）。
     * 后端无 capabilities/未登录/失败 ⇒ 保持本地/默认，不阻塞页面。
     */
    async loadCapabilitiesFromBackend() {
        try {
            const svc = window.userSettingsService;
            if (!svc || typeof svc.loadAIConfig !== 'function') return;
            const remote = await svc.loadAIConfig();
            const remoteCaps = remote && remote.capabilities;
            if (!remoteCaps || typeof remoteCaps !== 'object') return;
            const def = this.getDefaultConfig().capabilities || {};
            this.config.capabilities = {
                ...def,
                ...remoteCaps,
                movementNarrative: {
                    ...(def.movementNarrative || {}),
                    ...(remoteCaps.movementNarrative || {})
                }
            };
            const el = document.getElementById('ai_cap_movementNarrative');
            if (el) el.checked = this.config.capabilities.movementNarrative?.enabled !== false;
            // 再走一次 collectData：让 this.config 以"已回填的 DOM"为准（否则仍留 init 时的 true）
            this.collectData();
            console.log('[AIConfigEditor] 能力开关已从后端回填:', this.config.capabilities.movementNarrative?.enabled);
        } catch (e) {
            console.warn('[AIConfigEditor] 能力开关后端回填失败（保持本地/默认）:', e);
        }
    }

    /**
     * 从标准格式 v2.0 转换为 ai-config-editor 内部格式
     */
    fromStandardConfig(std) {
        const defaults = this.getDefaultConfig();
        const result = {
            ...defaults,
            version: '2.0',
            model: {
                ...defaults.model,
                provider: std.connection?.provider || defaults.model.provider,
                name: std.model?.name || defaults.model.name,
                customModelName: std.model?.customModelName || defaults.model.customModelName,
                apiKey: std.connection?.apiKey || defaults.model.apiKey,
                baseUrl: std.connection?.baseUrl || defaults.model.baseUrl
            },
            generation: {
                ...defaults.generation,
                ...std.generation
            },
            streaming: {
                ...defaults.streaming,
                enabled: std.behavior?.streaming !== undefined ? !!std.behavior.streaming : defaults.streaming.enabled
            },
            chainOfThought: {
                ...defaults.chainOfThought,
                enabled: std.behavior?.thinkChain !== undefined ? !!std.behavior.thinkChain : defaults.chainOfThought.enabled
            },
            // ★2e（雷实测）：能力开关必须随标准配置回填 —— 少了这格 ⇒ this.config.capabilities=undefined
            //   ⇒ :161/:941 的 !== false 恒 true（勾上）⇒ "取消勾选→保存→F5 又勾上"。
            capabilities: {
                ...(defaults.capabilities || {}),
                ...(std.capabilities || {})
            }
        };

        if (std.modules) {
            for (const [modType, modConf] of Object.entries(std.modules)) {
                if (result.modules[modType]) {
                    result.modules[modType] = {
                        ...defaults.modules[modType],
                        ...modConf,
                        overrideConnection: modConf.overrideConnection || null,
                        overrideModel: modConf.overrideModel || null,
                        overrideGeneration: modConf.overrideGeneration || null
                    };
                }
            }
        }

        return result;
    }

    render() {
        const container = document.getElementById(this.containerId);
        if (!container) {
            console.error(`[AIConfigEditor] Container #${this.containerId} not found`);
            return;
        }

        container.innerHTML = `
            <div class="ai-config-editor">
                <!-- 模块专属配置 (v2.0) —— ★G4（事4·L3 折叠）：本 section 已整体移入下方
                     「⚙️ 高级设置」折叠区（#ai_l3AdvancedFold），纯 DOM 层级，字段 id 不变 -->

                <!-- ★AICFG-UX B4B：DeepSeek 快速接入置顶；其他服务商/模型/地址仍进原折叠。 -->
                <div class="config-section" data-section="model">
                    <div class="config-section-header">
                        <span class="section-icon">🔌</span>
                        <span>DeepSeek 快速接入</span>
                        <span style="font-size: 11px; color: var(--text-secondary); margin-left: 8px;">只需填 API Key</span>
                    </div>
                    <div class="config-section-body">
                        <div class="ai-onboarding-intro">
                            <p class="ai-current-connection">当前连接：<strong>${this.config.model?.provider === 'deepseek' ? 'DeepSeek' : this.escapeHtml(this.config.model?.provider || '自定义')} · ${this.escapeHtml(this.config.model?.name || 'deepseek-flash')}</strong></p>
                            <p>已默认使用 <strong>DeepSeek</strong>，模型与接口地址已填好。粘贴 API Key，点「保存并测试」即可。</p>
                            <p><a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noopener">去 DeepSeek 开放平台创建 API Key →</a></p>
                        </div>
                        <div class="form-group">
                            <label for="ai_apiKey">API 密钥</label>
                            <input type="password" class="form-input" id="ai_apiKey" placeholder="sk-...">
                            <p class="form-hint" id="ai_apiKeyHint">粘贴你的 DeepSeek API Key；保存时会加密，测试由后端代理发出。</p>
                        </div>

                        <details id="ai_connectionAdvanced" style="margin: 10px 0 14px;">
                            <summary style="cursor:pointer; color:var(--text-secondary); font-size:13px;">使用其他服务商 / 更换模型 / 自定义接口地址（进阶）</summary>
                            <div style="margin-top:12px;">
                                <div class="form-row">
                                    <div class="form-group">
                                        <label>模型提供商</label>
                                        <select class="form-select" id="ai_provider">
                                            <option value="openai">OpenAI</option>
                                            <option value="anthropic">Anthropic (Claude)</option>
                                            <option value="google">Google (Gemini)</option>
                                            <option value="openrouter">OpenRouter</option>
                                            <option value="deepseek">DeepSeek</option>
                                            <option value="moonshot">Moonshot (Kimi)</option>
                                            <option value="siliconflow">SiliconFlow</option>
                                            <option value="aliyun">阿里云 (通义千问)</option>
                                            <option value="azure">Azure OpenAI</option>
                                            <option value="local">本地模型</option>
                                            <option value="custom">自定义</option>
                                        </select>
                                    </div>
                                    <div class="form-group">
                                        <label>模型选择</label>
                                        <select class="form-select" id="ai_model" style="margin-bottom: 8px;">
                                            <!-- 动态生成 -->
                                        </select>
                                        <input type="text" class="form-input" id="ai_customModel"
                                            placeholder="输入自定义模型名称" style="display: none;">
                                    </div>
                                </div>

                                <div class="model-info" id="ai_modelInfo" style="display: none;">
                                    <div class="model-badge">
                                        <span class="model-name"></span>
                                        <span class="model-context"></span>
                                        <span class="model-cost"></span>
                                    </div>
                                </div>

                                <div class="form-group">
                                    <label>API Base URL</label>
                                    <input type="text" class="form-input" id="ai_baseUrl" placeholder="https://api.deepseek.com/v1">
                                    <p class="form-hint" id="ai_baseUrlHint">OpenAI 兼容格式的 API 地址</p>
                                </div>

                                <!-- 死字段先下架 UI（AICFG-UX B0）；保留 DOM 以不动 collectData/旧锚，后续逐格拔出。 -->
                                <div hidden>
                                    <div class="form-row">
                                        <div class="form-group">
                                            <label>上下文窗口</label>
                                            <select class="form-select" id="ai_contextWindow" style="margin-bottom: 8px;">
                                                <option value="4096">4K</option>
                                                <option value="8192" selected>8K</option>
                                                <option value="16384">16K</option>
                                                <option value="32768">32K</option>
                                                <option value="64000">64K</option>
                                                <option value="128000">128K</option>
                                                <option value="200000">200K</option>
                                                <option value="1000000">1M (Gemini)</option>
                                                <option value="2000000">2M (Gemini)</option>
                                                <option value="custom">✏️ 自定义</option>
                                            </select>
                                            <input type="number" class="form-input" id="ai_customContextWindow"
                                                placeholder="输入自定义上下文长度" style="display: none;" min="1">
                                        </div>
                                        <div class="form-group">
                                            <label class="checkbox-label">
                                                <input type="checkbox" id="ai_streaming" checked>
                                                <span>启用流式输出</span>
                                            </label>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </details>

                        <div class="form-actions" style="margin-top: 6px;">
                            <button class="btn btn-primary" data-ai-action="testConnection" id="ai_testConnectionBtn">
                                保存并测试
                            </button>
                            <button class="btn btn-secondary" data-action="saveUserAIConfig">
                                仅保存
                            </button>
                            <span id="ai_testConnectionResult" style="margin-left: 12px; font-size: 13px;"></span>
                        </div>
                        <p class="form-hint">保存成功后自动测试当前填写；「仅保存」不发起测试。</p>
                    </div>
                </div>

                <!-- ★2c：AI 能力（与「模块专属配置」语义分开：这里管"开不开 AI"，模块那边管"用哪套 API"） -->
                <div class="config-section" data-section="capabilities" style="margin-bottom: 20px;">
                    <div class="config-section-header">
                        <span class="section-icon">🧠</span>
                        <span>AI 功能</span>
                        <span style="font-size: 11px; color: var(--text-secondary); margin-left: 8px;">选择哪些环节由 AI 参与；不启用时回落模板</span>
                    </div>
                    <div class="config-section-body">
                        <div class="form-row" style="display:flex; align-items:flex-start; gap:8px; flex-wrap:wrap;">
                            <label class="checkbox-label" style="margin:0; display:flex; align-items:center; gap:6px;">
                                <input type="checkbox" id="ai_cap_movementNarrative" ${this.config.capabilities?.movementNarrative?.enabled !== false ? 'checked' : ''}>
                                <span>🚶 移动叙事 AI（默认开启）</span>
                            </label>
                            <span style="font-size:12px; color:var(--text-secondary); line-height:1.6;">用 AI 生成移动旅程的旁白；关闭后改用模板文字。使用上面的主连接，无需另配 Key。</span>
                        </div>
                    </div>
                </div>

                <!-- 生成参数（进阶折叠） -->
                <details class="config-section" data-section="generation" style="margin-top: 12px;">
                    <summary class="config-section-header" style="cursor: pointer;">
                        <span class="section-icon">🎛️</span>
                        <span>生成参数（一般不用改）</span>
                    </summary>
                    <div class="config-section-body">
                        <!-- Temperature -->
                        <div class="param-control" data-param="temperature">
                            <div class="param-header">
                                <label>Temperature</label>
                                <span class="param-value" id="ai_tempValue">0.7</span>
                            </div>
                            <div class="param-slider-wrapper">
                                <span class="param-min">保守</span>
                                <input type="range" class="param-slider" id="ai_temperature"
                                    min="0" max="2" step="0.1" value="0.7">
                                <span class="param-max">创意</span>
                            </div>
                            <div class="param-description" id="ai_tempDesc"></div>
                        </div>

                        <!-- Max Tokens -->
                        <!-- ★TD-AITRUNC-P2 前后端上限对齐（2026-09-23）：max=8000 与
                             backend/models/userAIConfig.js:35、backend/validators/index.js（aiSettings.parameters.maxTokens）
                             三处必须一致——不一致 ⇒ 前端让你填 X、后端静默拒绝/400（或反之）。改上限请三处同改。 -->
                        <div class="param-control" data-param="maxTokens">
                            <div class="param-header">
                                <label>Max Tokens</label>
                                <span class="param-value" id="ai_tokensValue">2000</span>
                            </div>
                            <div class="param-slider-wrapper">
                                <span class="param-min">短</span>
                                <input type="range" class="param-slider" id="ai_maxTokens"
                                    min="100" max="8000" step="100" value="2000">
                                <span class="param-max">长</span>
                            </div>
                            <div class="param-description" id="ai_tokensDesc"></div>
                        </div>

                        <!-- Top P / Frequency Penalty / Presence Penalty —— ★G4（事4·L3 折叠）：
                             这三格已移入下方「⚙️ 高级设置」折叠区（#ai_l3AdvancedFold），
                             纯 DOM 层级，滑块 id 不变、collectData 零变化 -->

                        <!-- Stop Sequences -->
                        <div class="form-group" hidden>
                            <label>停止序列 (Stop Sequences)</label>
                            <div class="stop-sequences-list" id="ai_stopSequences">
                                <!-- 动态生成 -->
                            </div>
                            <button class="btn-text" data-ai-action="addStopSequence">+ 添加停止词</button>
                        </div>
                    </div>
                </details>

                <!-- 思维链设置（进阶折叠） -->
                <details class="config-section" data-section="cot" style="margin-top: 12px;">
                    <summary class="config-section-header" style="cursor: pointer;">
                        <span class="section-icon">🧠</span>
                        <span>思维链 (Chain of Thought)</span>
                    </summary>
                    <div class="config-section-body">
                        <div class="form-group">
                            <label class="checkbox-label">
                                <input type="checkbox" id="ai_cotEnabled">
                                <span>启用思维链</span>
                                <span class="checkbox-hint">AI会先思考再回答，提高逻辑性</span>
                            </label>
                        </div>

                        <div class="cot-options" id="ai_cotOptions" style="display: none;">
                            <!-- 显示思考过程：后端 0 消费，先下架 UI 保留 DOM（B1 逐格拔）。 -->
                            <div class="form-group" hidden>
                                <label class="checkbox-label">
                                    <input type="checkbox" id="ai_showThinking" checked>
                                    <span>显示思考过程</span>
                                </label>
                            </div>
                            <!-- 思考强度（CoT effort）—— ★G4（事4·L3 折叠）：已移入
                                 「⚙️ 高级设置」折叠区（#ai_l3AdvancedFold），radio name="cotEffort" 不变 -->
                        </div>
                    </div>
                </details>

                <!-- 安全与过滤（后端 0 消费；先下架 UI，保留 DOM 待 B1 逐格拔出） -->
                <div class="config-section" data-section="safety" hidden>
                    <div class="config-section-header">
                        <span class="section-icon">🛡️</span>
                        <span>安全与过滤</span>
                    </div>
                    <div class="config-section-body">
                        <div class="form-group">
                            <label>内容过滤级别</label>
                            <div class="filter-levels">
                                <label class="filter-level">
                                    <input type="radio" name="filterLevel" value="none">
                                    <span>无过滤</span>
                                </label>
                                <label class="filter-level">
                                    <input type="radio" name="filterLevel" value="standard" checked>
                                    <span>标准</span>
                                </label>
                                <label class="filter-level">
                                    <input type="radio" name="filterLevel" value="strict">
                                    <span>严格</span>
                                </label>
                            </div>
                        </div>

                        <div class="form-group">
                            <label class="checkbox-label">
                                <input type="checkbox" id="ai_autoTruncate" checked>
                                <span>自动截断敏感内容</span>
                            </label>
                        </div>

                        <!-- 最大重试次数/超时时间（retry）—— ★G4（事4·L3 折叠）：这两格已移入
                             「⚙️ 高级设置」折叠区（#ai_l3AdvancedFold），id 不变 -->
                    </div>
                </div>

                <!-- ★G4（TD-20261024-AICFG-G4 事4·L3 高级区折叠）：以下格子归 L3 专业深度面
                     （总纲 D4：modules 专属配置 · topP/frequencyPenalty/presencePenalty · retry ·
                     CoT effort），收进「⚙️ 高级设置」折叠区，默认收起（details 无 open 属性）。
                     ★纯 DOM 层级——所有输入格 id 不变、仍在 DOM 内，collectData/保存链/回填链零变化。
                     折叠复用全仓既有 details/summary 先例（settings.html:813、user-character.html:2976）。 -->
                <!-- ★TD-20261224-FRONTEND-AICFG-PRESET-ENTRY：新建预设入口外露在折叠区之前（不改结构、不美化） -->
                <div class="preset-quick-entry" style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px;">
                    <button class="btn-text" data-ai-action="newPreset">+ 新建预设</button>
                    <span class="form-hint" style="margin: 0;">展开下方「进阶设置」可改名、更新、删除已有预设。</span>
                </div>
                <details class="config-section l3-advanced-fold" id="ai_l3AdvancedFold" style="margin-bottom: 20px;">
                    <summary class="config-section-header" style="cursor: pointer;">
                        <span class="section-icon">⚙️</span>
                        <span>进阶设置</span>
                        <span style="font-size: 11px; color: var(--text-secondary); margin-left: 8px;">配置预设 · 对话系统提示词 · 思考强度（默认收起）</span>
                    </summary>
                    <div class="config-section-body" style="padding-top: 12px;">

                        <!-- ★AICFG-UX B0：配置预设从首屏移到进阶区（保留全部选中/应用/导入导出能力） -->
                        <div class="config-presets-card" style="margin-bottom: 18px;">
                            <div class="config-presets-header">
                                <span>💾 配置预设</span>
                                <div class="preset-actions">
                                    <button class="btn-text" data-ai-action="saveCurrentAsPreset">+ 保存当前</button>
                                    <button class="btn-text" data-ai-action="importPreset">导入</button>
                                    <button class="btn-text" data-ai-action="exportAllPresets">导出</button>
                                </div>
                            </div>
                            <p class="form-hint" style="margin: 4px 0 8px;">「平衡 / 创意 / 精确」等是风格参数模板，只改生成参数，不会改你的服务商、模型、地址或密钥。</p>
                            <div class="config-presets-list" id="ai_presetsList">
                                ${this.renderPresetsList()}
                            </div>
                        </div>

                        <!-- 模块专属配置 (v2.0)（G4：自原 data-section="modules" 位整体迁入） -->
                        <div class="config-section" data-section="modules" style="margin-bottom: 20px;">
                            <div class="config-section-header">
                                <span class="section-icon">⚙️</span>
                                <span>对话系统提示词</span>
                                <span style="font-size: 11px; color: var(--text-secondary); margin-left: 8px;">只对对话模块生效</span>
                            </div>
                            <div class="config-section-body">
                                <div class="form-group" style="margin-bottom: 12px;">
                                    <label style="font-size: 12px;">对话专属系统提示词（可选）</label>
                                    <textarea class="form-input" id="ai_module_dialogue_systemPrompt" rows="3" placeholder="留空则使用全局默认提示词">${this.config.modules?.dialogue?.systemPrompt || ''}</textarea>
                                    <p class="form-hint">只影响对话口吻/定位；留空回到默认。记忆整理、经历生成的专属提示词当前后端未消费，先不显示；专属 API 覆盖同样已下架。</p>
                                </div>
                            </div>
                        </div>

                        <!-- ★AICFG-UX B0：以下均为后端 0 消费的死字段，先下架 UI；DOM/id 保留给旧锚与 collectData，后续逐格拔出。 -->
                        <div hidden>
                        <!-- Top P / Penalties（G4：自「生成参数」区迁入，滑块 id 原样） -->
                        <div class="param-control" data-param="topP">
                            <div class="param-header">
                                <label>Top P</label>
                                <span class="param-value" id="ai_topPValue">0.9</span>
                            </div>
                            <div class="param-slider-wrapper">
                                <span class="param-min">集中</span>
                                <input type="range" class="param-slider" id="ai_topP"
                                    min="0" max="1" step="0.05" value="0.9">
                                <span class="param-max">多样</span>
                            </div>
                            <div class="param-description" id="ai_topPDesc"></div>
                        </div>

                        <div class="param-control" data-param="frequencyPenalty">
                            <div class="param-header">
                                <label>Frequency Penalty</label>
                                <span class="param-value" id="ai_freqValue">0.0</span>
                            </div>
                            <div class="param-slider-wrapper">
                                <span class="param-min">允许重复</span>
                                <input type="range" class="param-slider" id="ai_frequencyPenalty"
                                    min="-2" max="2" step="0.1" value="0">
                                <span class="param-max">避免重复</span>
                            </div>
                            <div class="param-description" id="ai_freqDesc"></div>
                        </div>

                        <div class="param-control" data-param="presencePenalty">
                            <div class="param-header">
                                <label>Presence Penalty</label>
                                <span class="param-value" id="ai_presValue">0.0</span>
                            </div>
                            <div class="param-slider-wrapper">
                                <span class="param-min">允许重复主题</span>
                                <input type="range" class="param-slider" id="ai_presencePenalty"
                                    min="-2" max="2" step="0.1" value="0">
                                <span class="param-max">新主题</span>
                            </div>
                            <div class="param-description" id="ai_presDesc"></div>
                        </div>
                        </div>

                        <!-- retry（G4：自「安全与过滤」区迁入，id 原样） -->
                        <div class="form-row" hidden>
                            <div class="form-group">
                                <label>最大重试次数</label>
                                <input type="number" class="form-input" id="ai_maxRetries"
                                    value="3" min="1" max="10" style="width: 100px;">
                            </div>
                            <div class="form-group">
                                <label>超时时间 (毫秒)</label>
                                <input type="number" class="form-input" id="ai_timeout"
                                    value="30000" min="5000" max="120000" step="5000" style="width: 150px;">
                            </div>
                        </div>

                        <!-- CoT effort：★AICFG-UX B0 起保存链会写入当前生效预设，真生效 -->
                        <div class="form-group">
                            <label>思考强度（开启思维链时生效）</label>
                            <div class="radio-group">
                                <label class="radio-label">
                                    <input type="radio" name="cotEffort" value="high" checked>
                                    <span>高（high）</span>
                                </label>
                                <label class="radio-label">
                                    <input type="radio" name="cotEffort" value="max">
                                    <span>最大（max）</span>
                                </label>
                            </div>
                        </div>

                    </div>
                </details>

                <!-- 参数说明 -->
                <div class="config-help-card" hidden>
                    <div class="config-help-header">
                        <span>💡 参数说明</span>
                    </div>
                    <div class="config-help-content" id="ai_paramHelp">
                        <p>将鼠标悬停在参数上查看详细说明</p>
                    </div>
                </div>
            </div>

            <!-- 保存预设弹窗 -->
            <div class="preset-modal" id="ai_presetModal" style="display: none;">
                <div class="preset-modal-content">
                    <div class="preset-modal-header">
                        <span>保存预设</span>
                        <button class="btn-icon" data-ai-action="closePresetModal">×</button>
                    </div>
                    <div class="preset-modal-body">
                        <div class="form-group">
                            <label>预设名称</label>
                            <input type="text" class="form-input" id="ai_presetName" placeholder="我的配置">
                        </div>
                        <div class="form-group">
                            <label>描述</label>
                            <input type="text" class="form-input" id="ai_presetDesc" placeholder="简短描述这个配置的用途">
                        </div>
                    </div>
                    <div class="preset-modal-footer">
                        <button class="btn btn-secondary" data-ai-action="closePresetModal">取消</button>
                        <button class="btn btn-primary" data-ai-action="confirmSavePreset">保存</button>
                    </div>
                </div>
            </div>
        `;

        this.updateModelOptions();
    }

    attachEvents() {
        const providerSelect = document.getElementById('ai_provider');
        if (providerSelect) {
            providerSelect.addEventListener('change', (e) => {
                const prevProvider = this.config?.model?.provider || '';
                if (typeof this.autoFillBaseUrlForProvider === 'function') {
                    this.autoFillBaseUrlForProvider(prevProvider, e.target.value);
                }
                this.updateModelOptions();
                this.collectData();
            });
        }

        const modelSelect = document.getElementById('ai_model');
        if (modelSelect) {
            modelSelect.addEventListener('change', () => {
                this.toggleCustomModel();
                this.collectData();
            });
        }

        const customModelInput = document.getElementById('ai_customModel');
        if (customModelInput) {
            const debounce = (fn, delay) => {
                let timer = null;
                return (...args) => {
                    clearTimeout(timer);
                    timer = setTimeout(() => fn.apply(this, args), delay);
                };
            };
            customModelInput.addEventListener('input', debounce(() => {
                this.updateModelInfo();
                this.collectData();
            }, 300));
        }

        const contextSelect = document.getElementById('ai_contextWindow');
        if (contextSelect) {
            contextSelect.addEventListener('change', () => {
                this.toggleCustomContext();
                this.collectData();
            });
        }

        const customContextInput = document.getElementById('ai_customContextWindow');
        if (customContextInput) {
            customContextInput.addEventListener('input', () => this.collectData());
        }

        const apiKeyInput = document.getElementById('ai_apiKey');
        if (apiKeyInput) {
            apiKeyInput.addEventListener('change', () => this.collectData());
        }
        const baseUrlInput = document.getElementById('ai_baseUrl');
        if (baseUrlInput) {
            baseUrlInput.addEventListener('change', () => this.collectData());
        }

        const sliders = [
            { id: 'ai_temperature', display: 'ai_tempValue', key: 'temperature' },
            { id: 'ai_maxTokens', display: 'ai_tokensValue', key: 'maxTokens' },
            { id: 'ai_topP', display: 'ai_topPValue', key: 'topP' },
            { id: 'ai_frequencyPenalty', display: 'ai_freqValue', key: 'frequencyPenalty' },
            { id: 'ai_presencePenalty', display: 'ai_presValue', key: 'presencePenalty' }
        ];

        sliders.forEach(({ id, display, key }) => {
            const slider = document.getElementById(id);
            if (slider) {
                slider.addEventListener('input', (e) => {
                    const displayEl = document.getElementById(display);
                    if (displayEl) displayEl.textContent = e.target.value;
                    this.collectData();
                    this.updateParamDescription(key);
                });

                slider.addEventListener('mouseenter', () => {
                    this.updateParamDescription(key);
                });
            }
        });

        document.querySelectorAll(`#${this.containerId} input, #${this.containerId} select`).forEach(input => {
            if (!input.id?.startsWith('ai_preset')) {
                input.addEventListener('change', () => this.collectData());
            }
        });

        const cotEnabled = document.getElementById('ai_cotEnabled');
        if (cotEnabled) {
            cotEnabled.addEventListener('change', (e) => {
                const cotOptions = document.getElementById('ai_cotOptions');
                if (cotOptions) {
                    cotOptions.style.display = e.target.checked ? 'block' : 'none';
                }
                this.collectData();
            });
        }

        for (const moduleType of ['dialogue', 'memory', 'experience']) {
            const connCb = document.getElementById(`ai_module_${moduleType}_overrideConn`);
            if (connCb) {
                connCb.addEventListener('change', (e) => {
                    const fields = document.getElementById(`ai_module_${moduleType}_connFields`);
                    if (fields) fields.style.display = e.target.checked ? 'block' : 'none';
                    this.collectData();
                });
            }
            const modelCb = document.getElementById(`ai_module_${moduleType}_overrideModel`);
            if (modelCb) {
                modelCb.addEventListener('change', (e) => {
                    const fields = document.getElementById(`ai_module_${moduleType}_modelFields`);
                    if (fields) fields.style.display = e.target.checked ? 'block' : 'none';
                    this.collectData();
                });
            }
            const genCb = document.getElementById(`ai_module_${moduleType}_overrideGen`);
            if (genCb) {
                genCb.addEventListener('change', (e) => {
                    const fields = document.getElementById(`ai_module_${moduleType}_genFields`);
                    if (fields) fields.style.display = e.target.checked ? 'block' : 'none';
                    this.collectData();
                });
            }
        }

        // 统一 data-ai-action 事件委托
        const container = document.getElementById(this.containerId);
        if (container) {
            container.addEventListener('click', (e) => {
                if (e.target.closest('.module-panel-header .checkbox-label, .module-panel-header input[type="checkbox"]')) {
                    return;
                }

                const actionEl = e.target.closest('[data-ai-action]');
                if (!actionEl) {
                    const presetEl = e.target.closest('[data-preset]');
                    if (presetEl) {
                        this.selectPreset(presetEl.dataset.preset);
                    }
                    return;
                }

                const action = actionEl.dataset.aiAction;
                const presetId = actionEl.dataset.aiPresetId;
                const moduleType = actionEl.dataset.aiModuleType;
                const stopSeqIndex = actionEl.dataset.stopSeqIndex;

                switch (action) {
                    case 'saveCurrentAsPreset': this.saveCurrentAsPreset(); break;
                    case 'newPreset': this.openNewPresetModal(); break;
                    case 'renamePreset':
                        if (presetId) {
                            e.stopPropagation();
                            this.renamePreset(presetId);
                        }
                        break;
                    case 'importPreset': this.importPreset(); break;
                    case 'exportAllPresets': this.exportAllPresets(); break;
                    case 'testConnection': this.saveAndTestConnection(); break;
                    case 'addStopSequence': this.addStopSequence(); break;
                    case 'closePresetModal': this.closePresetModal(); break;
                    case 'confirmSavePreset': this.confirmSavePreset(); break;
                    case 'toggleModulePanel':
                        if (moduleType) this.toggleModulePanel(moduleType);
                        break;
                    case 'applyPreset':
                        if (presetId) {
                            e.stopPropagation();
                            this.applyPreset(presetId);
                        }
                        break;
                    case 'updatePreset':
                        if (presetId) {
                            e.stopPropagation();
                            this.updatePreset(presetId);
                        }
                        break;
                    case 'deletePreset':
                        if (presetId) {
                            e.stopPropagation();
                            this.deletePreset(presetId);
                        }
                        break;
                    case 'removeStopSequence':
                        if (stopSeqIndex !== undefined) {
                            this.removeStopSequence(parseInt(stopSeqIndex, 10));
                        }
                        break;
                    default:
                        console.warn('[AIConfigEditor] Unknown action:', action);
                }
            });

            container.addEventListener('change', (e) => {
                const stopSeqInput = e.target.closest('[data-stop-seq-input]');
                if (stopSeqInput) {
                    const item = stopSeqInput.closest('[data-stop-seq-index]');
                    if (item) {
                        this.updateStopSequence(parseInt(item.dataset.stopSeqIndex, 10), stopSeqInput.value);
                    }
                }
            });
        }
    }

    collectData() {
        const provider = document.getElementById('ai_provider')?.value || 'deepseek';
        let modelName = document.getElementById('ai_model')?.value || 'deepseek-flash';
        const customModelName = document.getElementById('ai_customModel')?.value?.trim() || '';

        if (modelName === '__custom__' && customModelName) {
            modelName = customModelName;
        }

        const modelInfo = this.models[provider]?.find(m => m.id === modelName);

        let contextWindow = parseInt(document.getElementById('ai_contextWindow')?.value) || 0;
        if (document.getElementById('ai_contextWindow')?.value === 'custom') {
            const customValue = parseInt(document.getElementById('ai_customContextWindow')?.value);
            if (!customValue || customValue < 1) {
                contextWindow = 8192;
                console.warn('[AIConfigEditor] Invalid custom context window, using default 8192');
            } else {
                contextWindow = customValue;
            }
        }

        const rawBaseUrl = this.sanitizeApiKey(document.getElementById('ai_baseUrl')?.value || '');
        // ★AICFG-UX B0：空 Base URL 不再允许保存成 '' 落回 SiliconFlow fallback。
        //   对已知服务商自动用其默认地址；custom/Azure 仍交给用户填写。
        const baseUrl = rawBaseUrl || (typeof this.getDefaultBaseUrl === 'function' ? this.getDefaultBaseUrl(provider) : '');

        this.config.model = {
            provider: provider,
            name: modelName,
            contextWindow: contextWindow || modelInfo?.context || 8192,
            customModelName: customModelName,
            apiKey: this.sanitizeApiKey(document.getElementById('ai_apiKey')?.value || ''),
            baseUrl: baseUrl
        };

        this.config.generation = {
            // ★AICFG-UX B0：0 是合法采样值；用 ?? / Number.isFinite，不用 || 0.7。
            temperature: Number.isFinite(parseFloat(document.getElementById('ai_temperature')?.value))
                ? parseFloat(document.getElementById('ai_temperature')?.value) : 0.7,
            maxTokens: parseInt(document.getElementById('ai_maxTokens')?.value) || 2000,
            topP: Number.isFinite(parseFloat(document.getElementById('ai_topP')?.value))
                ? parseFloat(document.getElementById('ai_topP')?.value) : 0.9,
            frequencyPenalty: parseFloat(document.getElementById('ai_frequencyPenalty')?.value) || 0,
            presencePenalty: parseFloat(document.getElementById('ai_presencePenalty')?.value) || 0,
            stopSequences: this.config.generation?.stopSequences || []
        };

        this.config.streaming = {
            enabled: document.getElementById('ai_streaming')?.checked ?? true,
            chunkSize: 10
        };

        this.config.chainOfThought = {
            enabled: document.getElementById('ai_cotEnabled')?.checked || false,
            effort: document.querySelector('input[name="cotEffort"]:checked')?.value || 'high',
            showThinking: document.getElementById('ai_showThinking')?.checked ?? true
        };

        this.config.safety = {
            filterLevel: document.querySelector('input[name="filterLevel"]:checked')?.value || 'standard',
            autoTruncate: document.getElementById('ai_autoTruncate')?.checked ?? true
        };

        this.config.retry = {
            maxAttempts: parseInt(document.getElementById('ai_maxRetries')?.value) || 3,
            timeout: parseInt(document.getElementById('ai_timeout')?.value) || 30000
        };

        // ★2c：能力开关（独立字段；默认开）
        if (!this.config.capabilities) this.config.capabilities = {};
        this.config.capabilities = {
            ...this.config.capabilities,
            movementNarrative: {
                ...(this.config.capabilities.movementNarrative || {}),
                enabled: !!document.getElementById('ai_cap_movementNarrative')?.checked
            }
        };

        if (!this.config.modules) this.config.modules = {};
        for (const moduleType of ['dialogue', 'memory', 'experience']) {
            const prevMod = this.config.modules[moduleType] || {};
            const enabledEl = document.getElementById(`ai_module_${moduleType}_enabled`);
            // ★AICFG-UX B0：模块覆盖控件多数已下架；缺 DOM 时保留库中值，不能静默清空。
            const enabled = enabledEl ? !!enabledEl.checked : (prevMod.enabled || false);
            const systemPromptEl = document.getElementById(`ai_module_${moduleType}_systemPrompt`);
            const systemPrompt = systemPromptEl ? systemPromptEl.value : (prevMod.systemPrompt || '');

            const moduleConf = {
                enabled: enabled,
                systemPrompt: systemPrompt
            };

            if (document.getElementById(`ai_module_${moduleType}_overrideConn`)?.checked) {
                moduleConf.overrideConnection = {
                    provider: document.getElementById(`ai_module_${moduleType}_provider`)?.value || '',
                    apiKey: document.getElementById(`ai_module_${moduleType}_apiKey`)?.value || '',
                    baseUrl: document.getElementById(`ai_module_${moduleType}_baseUrl`)?.value || ''
                };
            } else if (document.getElementById(`ai_module_${moduleType}_overrideConn`)) {
                moduleConf.overrideConnection = null;
            } else {
                moduleConf.overrideConnection = prevMod.overrideConnection ?? null;
            }

            if (document.getElementById(`ai_module_${moduleType}_overrideModel`)?.checked) {
                moduleConf.overrideModel = {
                    name: document.getElementById(`ai_module_${moduleType}_modelName`)?.value || '',
                    provider: document.getElementById(`ai_module_${moduleType}_provider`)?.value || '',
                    customModelName: document.getElementById(`ai_module_${moduleType}_customModel`)?.value || ''
                };
            } else if (document.getElementById(`ai_module_${moduleType}_overrideModel`)) {
                moduleConf.overrideModel = null;
            } else {
                moduleConf.overrideModel = prevMod.overrideModel ?? null;
            }

            if (document.getElementById(`ai_module_${moduleType}_overrideGen`)?.checked) {
                const tempVal = document.getElementById(`ai_module_${moduleType}_temperature`)?.value;
                const maxVal = document.getElementById(`ai_module_${moduleType}_maxTokens`)?.value;
                moduleConf.overrideGeneration = {};
                if (tempVal !== '' && tempVal !== undefined) moduleConf.overrideGeneration.temperature = parseFloat(tempVal);
                if (maxVal !== '' && maxVal !== undefined) moduleConf.overrideGeneration.maxTokens = parseInt(maxVal);
            } else if (document.getElementById(`ai_module_${moduleType}_overrideGen`)) {
                moduleConf.overrideGeneration = null;
            } else {
                moduleConf.overrideGeneration = prevMod.overrideGeneration ?? null;
            }

            this.config.modules[moduleType] = moduleConf;
        }

        this.onChange(this.config);
        try {
            localStorage.setItem('galgame_ai_settings', JSON.stringify(this.config));
            if (window.AIConfigStandard) {
                window.AIConfigStandard.saveToStorage(this.config);
                console.log('[AIConfigEditor] 已同步到标准格式 v2.0');
            }
            if (typeof window !== 'undefined' && window.DataSync) {
                window.DataSync.notify('ai_settings', { action: 'save' });
            }
        } catch (e) {
            console.warn('[AIConfigEditor] Failed to auto-save current config:', e);
        }
        return this.config;
    }

    loadData(config) {
        const defaults = this.getDefaultConfig();

        if (config.model?.endpoint && !config.model?.baseUrl) {
            config.model = { ...config.model, baseUrl: config.model.endpoint };
        }

        this.config = {
            ...defaults,
            ...config,
            model: { ...defaults.model, ...(config.model || {}) },
            generation: { ...defaults.generation, ...(config.generation || {}) },
            streaming: { ...defaults.streaming, ...(config.streaming || {}) },
            retry: { ...defaults.retry, ...(config.retry || {}) },
            chainOfThought: { ...defaults.chainOfThought, ...(config.chainOfThought || {}) },
            safety: { ...defaults.safety, ...(config.safety || {}) },
            modules: { ...defaults.modules, ...(config.modules || {}) },
            // ★2e：能力开关也随 loadData 回填（否则 fromStandardConfig/后端合并的值会被这里丢掉）
            capabilities: {
                ...(defaults.capabilities || {}),
                ...(config.capabilities || {}),
                movementNarrative: {
                    ...(defaults.capabilities?.movementNarrative || {}),
                    ...(config.capabilities?.movementNarrative || {})
                }
            }
        };

        if (config.modules) {
            for (const [modType, modConf] of Object.entries(config.modules)) {
                if (this.config.modules[modType]) {
                    this.config.modules[modType] = {
                        ...defaults.modules[modType],
                        ...modConf
                    };
                }
            }
        }

        const setValue = (id, value) => {
            const el = document.getElementById(id);
            if (el) el.value = value;
        };

        const setChecked = (id, value) => {
            const el = document.getElementById(id);
            if (el) el.checked = value;
        };

        const setText = (id, value) => {
            const el = document.getElementById(id);
            if (el) el.textContent = value;
        };

        setValue('ai_provider', this.config.model.provider);
        this.updateModelOptions();

        const modelSelect = document.getElementById('ai_model');
        const customModelInput = document.getElementById('ai_customModel');
        if (modelSelect) {
            const knownModels = Array.from(modelSelect.options).map(o => o.value);
            if (knownModels.includes(this.config.model.name)) {
                setValue('ai_model', this.config.model.name);
                if (customModelInput) customModelInput.style.display = 'none';
            } else if (this.config.model.name || this.config.model.customModelName) {
                modelSelect.value = '__custom__';
                if (customModelInput) {
                    customModelInput.value = this.config.model.customModelName || this.config.model.name || '';
                    customModelInput.style.display = 'block';
                }
            }
        }
        this.updateModelInfo();

        const contextWindow = this.config.model.contextWindow;
        const contextSelect = document.getElementById('ai_contextWindow');
        const customContextInput = document.getElementById('ai_customContextWindow');
        if (contextSelect) {
            const knownContexts = Array.from(contextSelect.options).map(o => o.value);
            if (knownContexts.includes(String(contextWindow))) {
                setValue('ai_contextWindow', contextWindow);
                if (customContextInput) customContextInput.style.display = 'none';
            } else {
                contextSelect.value = 'custom';
                if (customContextInput) {
                    customContextInput.value = contextWindow || '';
                    customContextInput.style.display = 'block';
                }
            }
        }

        setValue('ai_apiKey', this.config.model.apiKey || '');
        let loadedBaseUrl = this.config.model.baseUrl || '';
        if (!loadedBaseUrl && typeof this.getDefaultBaseUrl === 'function') {
            loadedBaseUrl = this.getDefaultBaseUrl(this.config.model.provider) || '';
            this.config.model.baseUrl = loadedBaseUrl;
        }
        setValue('ai_baseUrl', loadedBaseUrl);

        setValue('ai_temperature', this.config.generation.temperature);
        setText('ai_tempValue', this.config.generation.temperature);

        setValue('ai_maxTokens', this.config.generation.maxTokens);
        setText('ai_tokensValue', this.config.generation.maxTokens);

        setValue('ai_topP', this.config.generation.topP);
        setText('ai_topPValue', this.config.generation.topP);

        setValue('ai_frequencyPenalty', this.config.generation.frequencyPenalty);
        setText('ai_freqValue', this.config.generation.frequencyPenalty);

        setValue('ai_presencePenalty', this.config.generation.presencePenalty);
        setText('ai_presValue', this.config.generation.presencePenalty);

        setChecked('ai_streaming', this.config.streaming.enabled);
        setChecked('ai_cotEnabled', this.config.chainOfThought.enabled);
        setChecked('ai_showThinking', this.config.chainOfThought.showThinking);

        const cotEffortRadio = document.querySelector(`input[name="cotEffort"][value="${this.config.chainOfThought.effort}"]`);
        if (cotEffortRadio) cotEffortRadio.checked = true;

        const cotOptions = document.getElementById('ai_cotOptions');
        if (cotOptions) {
            cotOptions.style.display = this.config.chainOfThought.enabled ? 'block' : 'none';
        }

        const filterRadio = document.querySelector(`input[name="filterLevel"][value="${this.config.safety.filterLevel}"]`);
        if (filterRadio) filterRadio.checked = true;

        setChecked('ai_autoTruncate', this.config.safety.autoTruncate);

        setValue('ai_maxRetries', this.config.retry.maxAttempts);
        setValue('ai_timeout', this.config.retry.timeout);

        // ★2c：能力开关回填（默认开：无字段/非 false ⇒ 勾上）
        setChecked('ai_cap_movementNarrative', this.config.capabilities?.movementNarrative?.enabled !== false);

        if (this.config.modules) {
            for (const moduleType of ['dialogue', 'memory', 'experience']) {
                const mod = this.config.modules[moduleType];
                if (!mod) continue;

                setChecked(`ai_module_${moduleType}_enabled`, mod.enabled);
                setValue(`ai_module_${moduleType}_systemPrompt`, mod.systemPrompt || '');

                const hasConn = mod.overrideConnection && mod.overrideConnection.provider;
                setChecked(`ai_module_${moduleType}_overrideConn`, !!hasConn);
                const connFields = document.getElementById(`ai_module_${moduleType}_connFields`);
                if (connFields) connFields.style.display = hasConn ? 'block' : 'none';
                if (hasConn) {
                    setValue(`ai_module_${moduleType}_provider`, mod.overrideConnection.provider || '');
                    setValue(`ai_module_${moduleType}_apiKey`, mod.overrideConnection.apiKey || '');
                    setValue(`ai_module_${moduleType}_baseUrl`, mod.overrideConnection.baseUrl || '');
                }

                const hasModel = mod.overrideModel && mod.overrideModel.name;
                setChecked(`ai_module_${moduleType}_overrideModel`, !!hasModel);
                const modelFields = document.getElementById(`ai_module_${moduleType}_modelFields`);
                if (modelFields) modelFields.style.display = hasModel ? 'block' : 'none';
                if (hasModel) {
                    setValue(`ai_module_${moduleType}_modelName`, mod.overrideModel.name || '');
                    setValue(`ai_module_${moduleType}_customModel`, mod.overrideModel.customModelName || '');
                }

                const hasGen = mod.overrideGeneration && mod.overrideGeneration.temperature !== undefined;
                setChecked(`ai_module_${moduleType}_overrideGen`, !!hasGen);
                const genFields = document.getElementById(`ai_module_${moduleType}_genFields`);
                if (genFields) genFields.style.display = hasGen ? 'block' : 'none';
                if (hasGen) {
                    setValue(`ai_module_${moduleType}_temperature`, mod.overrideGeneration.temperature !== undefined ? mod.overrideGeneration.temperature : '');
                    setValue(`ai_module_${moduleType}_maxTokens`, mod.overrideGeneration.maxTokens !== undefined ? mod.overrideGeneration.maxTokens : '');
                }
            }
        }

        if (!this.config.generation.stopSequences) {
            this.config.generation.stopSequences = [];
        }
        this.renderStopSequences();
    }

    getConfig() {
        return this.collectData();
    }

    toStandardConfig() {
        const config = this.collectData();
        const _temperature = Number.isFinite(parseFloat(config.generation.temperature))
            ? parseFloat(config.generation.temperature) : 0.7;
        const _topP = Number.isFinite(parseFloat(config.generation.topP))
            ? parseFloat(config.generation.topP) : 0.9;
        return {
            version: '2.0',
            connection: {
                provider: config.model.provider || 'deepseek',
                apiKey: config.model.apiKey || '',
                baseUrl: config.model.baseUrl || ''
            },
            model: {
                name: config.model.name || 'deepseek-flash',
                provider: config.model.provider || 'deepseek',
                customModelName: config.model.customModelName || ''
            },
            generation: {
                temperature: _temperature,
                maxTokens: parseInt(config.generation.maxTokens) || 2000,
                topP: _topP,
                frequencyPenalty: parseFloat(config.generation.frequencyPenalty) || 0,
                presencePenalty: parseFloat(config.generation.presencePenalty) || 0
            },
            behavior: {
                streaming: config.streaming.enabled !== undefined ? !!config.streaming.enabled : true,
                thinkChain: config.chainOfThought.enabled !== undefined ? !!config.chainOfThought.enabled : false,
                jsonMode: false
            },
            modules: config.modules || {},
            // ★2c：能力开关随标准配置走既有保存链（PUT /user/settings/ai-config）
            capabilities: config.capabilities || { movementNarrative: { enabled: true } }
        };
    }

    getStandardConfig() {
        return this.toStandardConfig();
    }

    validateConfig(config) {
        const errors = [];

        if (config.generation.temperature < 0 || config.generation.temperature > 2) {
            errors.push('Temperature 必须在 0-2 之间');
        }
        if (config.generation.topP < 0 || config.generation.topP > 1) {
            errors.push('Top P 必须在 0-1 之间');
        }
        if (config.generation.maxTokens < 1) {
            errors.push('Max Tokens 必须大于 0');
        }
        if (config.generation.maxTokens > config.model.contextWindow) {
            errors.push(`Max Tokens 不能超过模型上下文窗口 (${config.model.contextWindow})`);
        }

        return { valid: errors.length === 0, errors };
    }
}

let aiConfigEditor = null;

function initAIConfigEditor(options = {}) {
    aiConfigEditor = new AIConfigEditor(options);
    return aiConfigEditor;
}

window.AIConfigEditor = AIConfigEditor;
window.initAIConfigEditor = initAIConfigEditor;
