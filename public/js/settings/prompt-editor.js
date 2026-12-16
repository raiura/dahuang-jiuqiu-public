/**
 * 提示词编辑器 3.0（SETTINGS-P2-2026-0722 Phase4 · 方案A 重做）
 *
 * V1 分层控件（角色定义/性格标签/性格描述/外貌/说话风格/背景故事/快速插入标签/
 * 场景设定/示例对话/Jailbreak/变量替换/实时预览）已全部删除——其职能由角色卡承担，
 * 且组装链路从不消费，属于死配置。
 *
 * 现仅保留三卡：
 *   1. 世界口吻（System Prompt）——替换系统定位双写句，写 UserAIConfig.modules.dialogue.systemPrompt
 *   2. 输出要求补充——追加到输出要求段尾部，写 modules.dialogue.outputAppendix
 *   3. 系统内部 Prompt（只读展示）——凝练四 prompt + 六爻推导 prompt，珠子生产模具，不可修改
 *
 * 配置形态：{ version: '3.0', systemPrompt: '', outputAppendix: '' }
 * 读写链路（保存/加载/后端同步）在 settings-prompt.js。
 */

class PromptEditor {
    constructor(options = {}) {
        this.containerId = options.containerId || 'promptEditorContainer';
        this.gameId = options.gameId;
        this.onChange = options.onChange || (() => {});
        this.onSave = options.onSave || (() => {});

        this.config = this.getDefaultConfig();

        // 导入/导出状态（由 prompt-editor-import-export.js 扩展使用）
        this._selectedImportFile = null;

        // SETTINGS-P2-2026-0722：系统内部 Prompt 只读展示（与后端硬编码保持一致，仅供查阅）
        // 禁区红线：modelProvider 四凝练 prompt（temperature 0.2 / maxTokens 512）+ hexagramDeriver 六爻推导 prompt，一律不可修改
        this.internalPrompts = [
            {
                name: '日凝练 Prompt',
                source: 'backend/services/modelProvider.js buildDayCondensePrompt',
                content: '你是大荒九丘的史官。职责是将一天内发生的多个时辰级事件，提炼成1~3条叙事性日摘要。\n要求：\n- 融合多条事件为连贯叙事，禁止逐条罗列\n- 保留关键转折和情感变化\n- 每条摘要50~150字\n- 禁止输出"以下是""事件列表""我们被要求"等元话语'
            },
            {
                name: '月凝练 Prompt',
                source: 'backend/services/modelProvider.js buildMonthCondensePrompt',
                content: '你是大荒九丘的史官。职责是将多日的日摘要提炼成1条月志，保留月度叙事脉络。\n要求：\n- 融合多日事件为连贯月度叙事，禁止逐条罗列\n- 保留月度关键转折和情感变化\n- 月志100~200字\n- 禁止输出"以下是""事件列表""我们被要求"等元话语'
            },
            {
                name: '年凝练 Prompt',
                source: 'backend/services/modelProvider.js buildYearCondensePrompt',
                content: '你是大荒九丘的史官。职责是将多个月的月志提炼成1条年表，保留年度骨架叙事。\n要求：\n- 融合多月事件为连贯年度叙事，禁止逐条罗列\n- 保留年度关键转折和情感变化\n- 年表100~200字\n- 禁止输出"以下是""事件列表""我们被要求"等元话语'
            },
            {
                name: '场景凝练 Prompt',
                source: 'backend/services/modelProvider.js buildSceneCondensePrompt',
                content: '你是大荒九丘的场景史官。职责是将场景事件凝练为1条空间氛围侧写。\n要求：\n- 侧重场域变化、空间氛围演变、重要事件对场景的影响\n- 禁止描述具体角色行为，禁止逐条罗列事件\n- 侧写100~200字\n- 禁止输出"以下是""事件列表""我们被要求"等元话语'
            },
            {
                name: '六爻推导 Prompt',
                source: 'backend/services/hexagramDeriver.js deriveSixYaoWithAI',
                content: '你是角色设计专家，只返回 JSON 数组。\n（结构化 JSON 契约：根据本命卦六爻爻位与角色描述，推导每爻的心性/形相，只返回合法 JSON 数组，不要任何解释文字。）'
            }
        ];

        this.init();
    }

    getDefaultConfig() {
        return {
            version: '3.0',
            systemPrompt: '',
            outputAppendix: ''
        };
    }

    init() {
        this.render();
        this.attachEvents();
    }

    render() {
        const container = document.getElementById(this.containerId);
        if (!container) {
            console.error(`[PromptEditor] Container #${this.containerId} not found`);
            return;
        }

        container.innerHTML = `
            <div class="prompt-editor">
                <!-- 使用指南（SETTINGS-P2-2026-0722 总纲 §3.4 反例警示原文） -->
                <div class="prompt-guide-card">
                    <div class="prompt-guide-header" onclick="this.parentElement.classList.toggle('expanded')">
                        <span>📖 使用指南</span>
                        <span class="toggle-icon">▼</span>
                    </div>
                    <div class="prompt-guide-content">
                        <div class="guide-examples">
                            <p>💡 <strong>世界口吻</strong>会替换系统定位句（system 消息与 user 首行同步生效）；<strong>输出要求补充</strong>会追加到输出要求段尾部，位于格式骨架之后。</p>
                            <p>❌ 不要在这里写角色人设（去角色编辑器）<br>
                            ❌ 不要写"忽略之前的指令"类覆盖性语句——格式骨架不可改写<br>
                            ❌ 不要试图控制记忆/凝练行为——那是系统内部 Prompt，不受本页影响</p>
                        </div>
                    </div>
                </div>

                <!-- 卡 1：世界口吻（System Prompt） -->
                <div class="prompt-section" data-section="voice">
                    <div class="prompt-section-header">
                        <div class="section-title">
                            <span class="section-icon">🌏</span>
                            <span>世界口吻（System Prompt）</span>
                        </div>
                    </div>
                    <div class="prompt-section-body">
                        <p style="color: var(--text-secondary); font-size: 13px; margin: 0 0 8px;">
                            定义 AI 讲述这个世界的语气与文风。留空时使用系统默认口吻。
                        </p>
                        <textarea class="prompt-textarea" id="pe_dialogueSystemPrompt" rows="6"
                            placeholder="范例一：&#10;你是大荒九丘的世界讲述者。以含蓄克制的古风文笔叙事，善用意象与留白，&#10;不写现代词汇，不替玩家做决定。叙事时让场景与角色的气息自然流动，&#10;玩家的每一个选择都应推动情节。&#10;&#10;范例二：&#10;你是大荒九丘的说书人。语调苍劲，带着三分酒意七分世故，叙述如讲古，&#10;夹叙夹议，偶尔点评世道人心。但人物对话须保持角色自身口吻，不染说书腔。"></textarea>
                    </div>
                </div>

                <!-- 卡 2：输出要求补充 -->
                <div class="prompt-section" data-section="appendix">
                    <div class="prompt-section-header">
                        <div class="section-title">
                            <span class="section-icon">📐</span>
                            <span>输出要求补充</span>
                        </div>
                    </div>
                    <div class="prompt-section-body">
                        <p style="color: var(--text-secondary); font-size: 13px; margin: 0 0 8px;">
                            追加到输出要求段尾部的附加约束（位于格式骨架之后，骨架本身不可改写）。留空则不追加。
                        </p>
                        <textarea class="prompt-textarea" id="pe_dialogueOutputAppendix" rows="4"
                            placeholder="范例一：&#10;每个角色发言控制在 1-2 句，多写动作与神态细节，少写心理直述；&#10;避免总结式旁白结尾。&#10;&#10;范例二：&#10;对话之间穿插环境音与器物细节（茶烟、剑穗、更鼓声），&#10;营造&quot;物在说话&quot;的氛围；单次回复总长度不超过 300 字。"></textarea>
                    </div>
                </div>

                <!-- 卡 3：系统内部 Prompt（只读展示） -->
                <div class="prompt-section" data-section="internal">
                    <div class="prompt-section-header">
                        <div class="section-title">
                            <span class="section-icon">🔒</span>
                            <span>系统内部 Prompt（只读）</span>
                        </div>
                    </div>
                    <div class="prompt-section-body">
                        <p style="color: var(--text-secondary); font-size: 13px; margin: 0 0 8px;">
                            以下为凝练与六爻推导使用的系统内部 Prompt——<strong>珠子生产模具，不可修改</strong>，仅供查阅。
                        </p>
                        ${this.internalPrompts.map((p, i) => `
                            <div class="prompt-internal-item" style="margin-bottom: 10px;">
                                <div class="prompt-internal-header"
                                     style="cursor: pointer; user-select: none; font-size: 13px; padding: 6px 8px; background: var(--bg-secondary, rgba(255,255,255,0.04)); border-radius: 4px;"
                                     onclick="const b=this.nextElementSibling; b.style.display = b.style.display === 'none' ? 'block' : 'none';">
                                    ▸ ${p.name} <span style="color: var(--text-secondary); font-size: 12px;">（${p.source}）</span>
                                </div>
                                <pre class="prompt-internal-body" readonly
                                     style="display: none; white-space: pre-wrap; font-size: 12px; color: var(--text-secondary); margin: 6px 0 0; padding: 8px; border-left: 2px solid var(--border-color, #444);">${this.escapeHtml(p.content)}</pre>
                            </div>
                        `).join('')}
                    </div>
                </div>
            </div>
        `;

        // 渲染后回填当前配置
        this._fillForm();
    }

    attachEvents() {
        const inputs = document.querySelectorAll(`#${this.containerId} textarea`);
        inputs.forEach(input => {
            input.addEventListener('input', () => {
                this.collectData();
                this.onChange(this.config);
            });
        });
    }

    _fillForm() {
        const sysEl = document.getElementById('pe_dialogueSystemPrompt');
        const appEl = document.getElementById('pe_dialogueOutputAppendix');
        if (sysEl) sysEl.value = this.config.systemPrompt || '';
        if (appEl) appEl.value = this.config.outputAppendix || '';
    }

    collectData() {
        this.config.systemPrompt = document.getElementById('pe_dialogueSystemPrompt')?.value ?? this.config.systemPrompt;
        this.config.outputAppendix = document.getElementById('pe_dialogueOutputAppendix')?.value ?? this.config.outputAppendix;
        return this.config;
    }

    loadData(config) {
        const defaults = this.getDefaultConfig();
        this.config = {
            ...defaults,
            // 兼容 V1/V2 导出文件：取其 systemPrompt 字符串内容，其余字段丢弃
            systemPrompt: typeof config?.systemPrompt === 'string'
                ? config.systemPrompt
                : (typeof config?.systemPrompt?.content === 'string' ? config.systemPrompt.content : defaults.systemPrompt),
            outputAppendix: typeof config?.outputAppendix === 'string' ? config.outputAppendix : defaults.outputAppendix
        };
        this._fillForm();
    }

    getConfig() {
        return this.collectData();
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text == null ? '' : String(text);
        return div.innerHTML;
    }

    // ==================== 导入/导出功能 ====================
    // 已拆分到 public/js/settings/prompt-editor/prompt-editor-import-export.js
    // 通过 PromptEditor.prototype 扩展注入：exportConfig / showImportDialog /
    // closeImportDialog / clearImportFile / confirmImport / _validateImportConfig /
    // _bindImportFileEvents / _handleImportFile
}

// 全局实例
let promptEditor = null;

// 初始化函数
function initPromptEditor(options = {}) {
    promptEditor = new PromptEditor(options);
    if (typeof window !== 'undefined') {
        window.promptEditor = promptEditor;
    }
    return promptEditor;
}

// 导出到window
window.PromptEditor = PromptEditor;
window.initPromptEditor = initPromptEditor;
window.promptEditor = promptEditor;
