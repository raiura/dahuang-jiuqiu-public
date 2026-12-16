/**
 * AI Debug Panel - AI调试面板模块
 * 提取自 galgame_framework.html 的内联脚本，独立为模块化文件
 * 
 * 功能：
 * 1. 收集并展示每一次对话发送给AI的完整提示词历史
 * 2. 解析提示词结构（系统定位、世界书、记忆、角色设定等）
 * 3. 支持历史列表浏览、详情查看、复制、搜索、清空
 * 4. 显示统计信息（总次数、平均长度、token估算）
 */

const AIDebugPanel = {
    // 配置
    config: {
        maxHistory: 50,           // 最大保存历史条数
        defaultPanelWidth: 560,   // 默认面板宽度
        parseSections: true       // 是否自动解析提示词结构
    },

    // 状态
    state: {
        history: [],              // 提示词历史数组
        selectedIndex: -1,        // 当前选中的历史索引
        isVisible: false,         // 面板是否可见
        filterText: '',           // 搜索过滤文本
        expandedSections: {}      // 各部分的展开状态
    },

    // DOM 缓存
    dom: {},

    /**
     * 初始化模块
     */
    init() {
        this.cacheDOM();
        this.bindEvents();
        this.renderEmpty();
        console.log('[AIDebugPanel] 初始化完成');
    },

    /**
     * 缓存 DOM 元素引用
     */
    cacheDOM() {
        this.dom.panel = document.getElementById('ai-debug-panel');
        this.dom.toggleBtn = document.getElementById('debug-btn');
        this.dom.closeBtn = document.getElementById('close-ai-debug');
        
        // 这些元素在新版 HTML 结构中需要存在
        this.dom.historyList = document.getElementById('ai-debug-history');
        this.dom.detailView = document.getElementById('ai-debug-detail');
        this.dom.statsBar = document.getElementById('ai-debug-stats');
        this.dom.searchInput = document.getElementById('ai-debug-search');
        this.dom.clearBtn = document.getElementById('ai-debug-clear');
        this.dom.copyBtn = document.getElementById('ai-debug-copy');
        this.dom.emptyState = document.getElementById('ai-debug-empty');
    },

    /**
     * 绑定事件
     */
    bindEvents() {
        // 打开面板
        if (this.dom.toggleBtn) {
            this.dom.toggleBtn.addEventListener('click', () => this.show());
        }

        // 关闭面板
        if (this.dom.closeBtn) {
            this.dom.closeBtn.addEventListener('click', () => this.hide());
        }

        // 清空历史
        if (this.dom.clearBtn) {
            this.dom.clearBtn.addEventListener('click', () => this.clearHistory());
        }

        // 复制当前
        if (this.dom.copyBtn) {
            this.dom.copyBtn.addEventListener('click', () => this.copyCurrent());
        }

        // 搜索过滤
        if (this.dom.searchInput) {
            this.dom.searchInput.addEventListener('input', (e) => {
                this.state.filterText = e.target.value.trim().toLowerCase();
                this.renderHistoryList();
            });
        }

        // 监听后端推送的调试信息
        window.addEventListener('dialogueDebugUpdated', (e) => {
            this.addEntry(e.detail);
        });

        // ESC 关闭面板
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.state.isVisible) {
                this.hide();
            }
        });
    },

    /**
     * 添加一条调试记录
     * @param {Object} debugInfo - 后端返回的 debug 信息
     */
    addEntry(debugInfo) {
        if (!debugInfo || !debugInfo.prompt) {
            console.warn('[AIDebugPanel] 收到无效的 debug 信息');
            return;
        }

        const entry = {
            id: 'dbg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
            timestamp: new Date(),
            prompt: debugInfo.prompt,
            promptLength: debugInfo.promptLength || debugInfo.prompt.length,
            // 如果有结构化的 sections，直接使用；否则前端解析
            sections: debugInfo.sections || (this.config.parseSections ? this.parsePromptSections(debugInfo.prompt) : null),
            // 元数据
            metadata: debugInfo.metadata || {},
            // 世界状态（如果后端返回）
            worldState: debugInfo.worldState || null
        };

        // 添加到历史头部
        this.state.history.unshift(entry);

        // 限制历史条数
        if (this.state.history.length > this.config.maxHistory) {
            this.state.history = this.state.history.slice(0, this.config.maxHistory);
        }

        // 自动选中最新的一条
        this.state.selectedIndex = 0;

        // 如果面板可见，刷新显示
        if (this.state.isVisible) {
            this.renderHistoryList();
            this.renderDetail();
            this.renderStats();
        }

        // 同时在控制台输出（方便开发者）
        console.log(`[AIDebugPanel] 记录 #${this.state.history.length}, 长度 ${entry.promptLength}`);
    },

    /**
     * 解析提示词结构（前端兜底解析）
     * 通过识别 【...】 标题来分割各个部分
     * @param {string} prompt - 完整提示词
     * @returns {Array} sections 数组
     */
    parsePromptSections(prompt) {
        const sections = [];
        if (!prompt) return sections;

        // 1. 系统定位（通常在最开头，没有【】包裹）
        const systemMatch = prompt.match(/^(你是一个修仙世界的故事讲述者[\s\S]*?)(?=【|$)/);
        if (systemMatch) {
            sections.push({
                title: '系统定位',
                content: systemMatch[1].trim(),
                type: 'system'
            });
        }

        // 2. 识别所有 【标题】内容 块
        const sectionRegex = /【([^】]+)】\n?([\s\S]*?)(?=\n【|$)/g;
        let match;
        while ((match = sectionRegex.exec(prompt)) !== null) {
            const title = match[1].trim();
            const content = match[2].trim();
            if (content) {
                sections.push({
                    title: title,
                    content: content,
                    type: this.classifySectionType(title)
                });
            }
        }

        // 3. 如果正则没匹配到， fallback：按行首【】分割
        if (sections.length <= 1) {
            const lines = prompt.split('\n');
            let currentSection = null;
            for (const line of lines) {
                const titleMatch = line.match(/【([^】]+)】/);
                if (titleMatch) {
                    if (currentSection) sections.push(currentSection);
                    currentSection = {
                        title: titleMatch[1].trim(),
                        content: '',
                        type: this.classifySectionType(titleMatch[1])
                    };
                } else if (currentSection) {
                    currentSection.content += (currentSection.content ? '\n' : '') + line;
                }
            }
            if (currentSection) sections.push(currentSection);
        }

        return sections;
    },

    /**
     * 分类 section 类型（用于样式和图标）
     */
    classifySectionType(title) {
        const map = {
            '系统定位': 'system',
            '当前时空': 'world',
            '世界书': 'worldbook',
            '当前上下文': 'memory-current_context',
            '精炼摘要': 'memory-refined_summary',
            '重要时刻': 'memory-milestone',
            '核心洞察': 'memory-insight',
            '玩家角色': 'character-user',
            '当前角色': 'character-npc',
            '角色当前状态': 'stats',
            '用户输入': 'user-input',
            '输出要求': 'output',
            '与玩家的重要时刻': 'experience',
            '待回应的心事': 'experience-pending'
        };
        for (const key in map) {
            if (title.includes(key)) return map[key];
        }
        return 'general';
    },

    /**
     * 获取 section 对应的图标
     */
    getSectionIcon(type) {
        const icons = {
            system: '⚙️',
            world: '🌍',
            'memory-current_context': '⚡',
            'memory-refined_summary': '📚',
            'memory-milestone': '✨',
            'memory-insight': '💎',
            'memory-short': '⚡',
            'character-user': '👤',
            'character-npc': '🎭',
            stats: '📊',
            'user-input': '💬',
            output: '📝',
            experience: '✨',
            'experience-pending': '💭',
            general: '📄'
        };
        return icons[type] || '📄';
    },

    /**
     * 显示面板
     */
    show() {
        if (!this.dom.panel) return;
        this.dom.panel.style.display = 'flex';
        this.state.isVisible = true;
        this.renderHistoryList();
        this.renderDetail();
        this.renderStats();
    },

    /**
     * 隐藏面板
     */
    hide() {
        if (!this.dom.panel) return;
        this.dom.panel.style.display = 'none';
        this.state.isVisible = false;
    },

    /**
     * 切换面板显示/隐藏
     */
    toggle() {
        if (this.state.isVisible) {
            this.hide();
        } else {
            this.show();
        }
    },

    /**
     * 清空历史
     */
    clearHistory() {
        if (!confirm('确定清空所有调试记录吗？')) return;
        this.state.history = [];
        this.state.selectedIndex = -1;
        this.renderHistoryList();
        this.renderDetail();
        this.renderStats();
    },

    /**
     * 复制当前选中的提示词到剪贴板
     */
    async copyCurrent() {
        const entry = this.state.history[this.state.selectedIndex];
        if (!entry) return;
        try {
            await navigator.clipboard.writeText(entry.prompt);
            this.showToast('已复制到剪贴板');
        } catch (err) {
            // fallback
            const textarea = document.createElement('textarea');
            textarea.value = entry.prompt;
            document.body.appendChild(textarea);
            textarea.select();
            document.execCommand('copy');
            document.body.removeChild(textarea);
            this.showToast('已复制到剪贴板');
        }
    },

    /**
     * 显示临时提示
     */
    showToast(message) {
        const toast = document.createElement('div');
        toast.textContent = message;
        toast.style.cssText = `
            position: fixed;
            top: 60px;
            right: 20px;
            background: #27ae60;
            color: #fff;
            padding: 10px 18px;
            border-radius: 6px;
            font-size: 13px;
            z-index: 9999;
            animation: toastIn 0.3s ease;
        `;
        document.body.appendChild(toast);
        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transition = 'opacity 0.3s';
            setTimeout(() => toast.remove(), 300);
        }, 2000);
    },

    /**
     * 渲染历史列表
     */
    renderHistoryList() {
        if (!this.dom.historyList) return;

        const filtered = this.state.filterText
            ? this.state.history.filter((entry, idx) => {
                const text = (entry.prompt + ' ' + (entry.metadata.characterName || '')).toLowerCase();
                return text.includes(this.state.filterText);
            })
            : this.state.history;

        if (filtered.length === 0) {
            this.dom.historyList.innerHTML = `
                <div style="text-align: center; padding: 40px 20px; color: rgba(255,255,255,0.3); font-size: 13px;">
                    <div style="font-size: 32px; margin-bottom: 12px;">🔍</div>
                    ${this.state.filterText ? '没有找到匹配的记录' : '暂无调试记录\n开始对话后将自动收集'}
                </div>
            `;
            return;
        }

        const html = filtered.map((entry, filteredIdx) => {
            const originalIdx = this.state.history.indexOf(entry);
            const isSelected = originalIdx === this.state.selectedIndex;
            const timeStr = entry.timestamp.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            const charName = entry.metadata.characterName || '';
            const lengthStr = this.formatLength(entry.promptLength);

            return `
                <div class="ai-debug-history-item ${isSelected ? 'active' : ''}" 
                     data-index="${originalIdx}"
                     style="
                        padding: 10px 14px;
                        border-radius: 8px;
                        cursor: pointer;
                        margin-bottom: 6px;
                        font-size: 12px;
                        transition: all 0.2s;
                        background: ${isSelected ? 'rgba(76, 175, 80, 0.15)' : 'rgba(255,255,255,0.03)'};
                        border: 1px solid ${isSelected ? 'rgba(76, 175, 80, 0.3)' : 'transparent'};
                     "
                     onmouseover="this.style.background='${isSelected ? 'rgba(76, 175, 80, 0.2)' : 'rgba(255,255,255,0.06)'}'"
                     onmouseout="this.style.background='${isSelected ? 'rgba(76, 175, 80, 0.15)' : 'rgba(255,255,255,0.03)'}'"
                >
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                        <span style="color: #d4a574; font-weight: 600;">#${this.state.history.length - originalIdx}</span>
                        <span style="color: rgba(255,255,255,0.35); font-size: 11px;">${timeStr}</span>
                    </div>
                    <div style="color: rgba(255,255,255,0.6); margin-bottom: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                        ${charName ? '🎭 ' + charName : '💬 对话'}
                    </div>
                    <div style="display: flex; justify-content: space-between; align-items: center;">
                        <span style="color: rgba(255,255,255,0.35); font-size: 11px;">${lengthStr}</span>
                        ${entry.sections ? `<span style="color: rgba(255,255,255,0.3); font-size: 11px;">${entry.sections.length} 个部分</span>` : ''}
                    </div>
                </div>
            `;
        }).join('');

        this.dom.historyList.innerHTML = html;

        // 绑定点击事件
        this.dom.historyList.querySelectorAll('.ai-debug-history-item').forEach(item => {
            item.addEventListener('click', () => {
                this.state.selectedIndex = parseInt(item.dataset.index);
                this.renderHistoryList();
                this.renderDetail();
            });
        });
    },

    /**
     * 渲染详情视图
     */
    renderDetail() {
        if (!this.dom.detailView) return;

        const entry = this.state.history[this.state.selectedIndex];
        if (!entry) {
            this.dom.detailView.innerHTML = `
                <div style="text-align: center; padding: 60px 20px; color: rgba(255,255,255,0.3);">
                    <div style="font-size: 48px; margin-bottom: 16px;">📝</div>
                    <div>选择左侧记录查看详情</div>
                </div>
            `;
            return;
        }

        const timeStr = entry.timestamp.toLocaleString('zh-CN');
        const charName = entry.metadata.characterName || '';
        const model = entry.metadata.model || '未知模型';

        let sectionsHtml = '';
        if (entry.sections && entry.sections.length > 0) {
            sectionsHtml = entry.sections.map((section, idx) => {
                const isExpanded = this.state.expandedSections[`${entry.id}_${idx}`] !== false; // 默认展开
                const icon = this.getSectionIcon(section.type);
                const contentPreview = section.content.substring(0, 200);
                const hasMore = section.content.length > 200;

                return `
                    <div style="margin-bottom: 10px; border-radius: 8px; overflow: hidden; background: rgba(0,0,0,0.2); border: 1px solid rgba(255,255,255,0.05);">
                        <div class="ai-debug-section-header" 
                             data-entry-id="${entry.id}" data-section-idx="${idx}"
                             style="
                                padding: 8px 12px;
                                background: rgba(255,255,255,0.04);
                                cursor: pointer;
                                display: flex;
                                align-items: center;
                                gap: 8px;
                                font-size: 12px;
                                color: #d4a574;
                                font-weight: 600;
                                user-select: none;
                             ">
                            <span style="transition: transform 0.2s; display: inline-block; transform: ${isExpanded ? 'rotate(90deg)' : 'rotate(0deg)'};">▶</span>
                            <span>${icon}</span>
                            <span style="flex: 1;">${section.title}</span>
                            <span style="color: rgba(255,255,255,0.3); font-weight: normal;">${this.formatLength(section.content.length)}</span>
                        </div>
                        <div class="ai-debug-section-content" 
                             style="padding: ${isExpanded ? '10px 12px' : '0 12px'}; 
                                    max-height: ${isExpanded ? '300px' : '0'}; 
                                    overflow-y: auto;
                                    font-size: 11px;
                                    color: #c0c0c0;
                                    line-height: 1.6;
                                    white-space: pre-wrap;
                                    word-break: break-all;
                                    transition: all 0.2s ease;
                                    font-family: 'Consolas', 'Monaco', monospace;
                                 "
                             data-full-content="${this.escapeHtml(section.content)}">
                            ${this.escapeHtml(isExpanded && hasMore ? contentPreview + '...' : section.content)}
                        </div>
                        ${isExpanded && hasMore ? `
                            <div style="padding: 0 12px 8px; text-align: center;">
                                <button class="ai-debug-expand-btn" data-entry-id="${entry.id}" data-section-idx="${idx}"
                                    style="background: rgba(138,109,59,0.15); border: 1px solid rgba(138,109,59,0.3); color: #d4a574; border-radius: 4px; padding: 4px 12px; cursor: pointer; font-size: 11px;">
                                    展开全部 (${this.formatLength(section.content.length)})
                                </button>
                            </div>
                        ` : ''}
                    </div>
                `;
            }).join('');
        }

        // 世界状态
        let worldStateHtml = '';
        if (entry.worldState) {
            worldStateHtml = `
                <div style="margin-bottom: 16px; padding: 10px 12px; background: rgba(0,0,0,0.2); border-radius: 8px; border: 1px solid rgba(138,109,59,0.15);">
                    <div style="font-size: 11px; color: #d4a574; margin-bottom: 6px; font-weight: 600;">🌍 世界状态</div>
                    <div style="font-size: 11px; color: #b0a080; line-height: 1.8;">
                        ${entry.worldState.location ? `<div>📍 ${entry.worldState.location}</div>` : ''}
                        ${entry.worldState.time ? `<div>🕐 ${entry.worldState.time}</div>` : ''}
                        ${entry.worldState.atmosphere ? `<div>🌤️ ${entry.worldState.atmosphere}</div>` : ''}
                    </div>
                </div>
            `;
        }

        this.dom.detailView.innerHTML = `
            <div style="margin-bottom: 16px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                    <span style="color: #d4a574; font-size: 14px; font-weight: 600;">
                        #${this.state.history.length - this.state.selectedIndex} 
                        ${charName ? '🎭 ' + charName : '💬 对话'}
                    </span>
                    <span style="color: rgba(255,255,255,0.35); font-size: 11px;">${timeStr}</span>
                </div>
                <div style="display: flex; gap: 12px; font-size: 11px; color: rgba(255,255,255,0.4);">
                    <span>🤖 ${model}</span>
                    <span>📏 ${this.formatLength(entry.promptLength)}</span>
                    <span>📦 ${entry.sections ? entry.sections.length + ' 个部分' : '未解析'}</span>
                </div>
            </div>
            
            ${worldStateHtml}
            
            <div style="margin-bottom: 8px;">
                <div style="font-size: 12px; color: #d4a574; font-weight: 600; margin-bottom: 8px;">📋 提示词结构</div>
                ${sectionsHtml || `
                    <pre style="
                        background: rgba(0,0,0,0.2);
                        border: 1px solid rgba(255,255,255,0.05);
                        border-radius: 8px;
                        padding: 12px;
                        font-size: 11px;
                        color: #c0c0c0;
                        line-height: 1.6;
                        white-space: pre-wrap;
                        word-break: break-all;
                        max-height: 400px;
                        overflow-y: auto;
                        font-family: 'Consolas', 'Monaco', monospace;
                    ">${this.escapeHtml(entry.prompt)}</pre>
                `}
            </div>
            
            <div style="margin-top: 16px; padding-top: 12px; border-top: 1px solid rgba(255,255,255,0.08);">
                <div style="font-size: 12px; color: #d4a574; font-weight: 600; margin-bottom: 8px;">📝 完整原始提示词</div>
                <pre style="
                    background: rgba(0,0,0,0.2);
                    border: 1px solid rgba(255,255,255,0.05);
                    border-radius: 8px;
                    padding: 12px;
                    font-size: 11px;
                    color: #c0c0c0;
                    line-height: 1.6;
                    white-space: pre-wrap;
                    word-break: break-all;
                    max-height: 300px;
                    overflow-y: auto;
                    font-family: 'Consolas', 'Monaco', monospace;
                ">${this.escapeHtml(entry.prompt)}</pre>
            </div>
        `;

        // 绑定 section 折叠/展开事件
        this.dom.detailView.querySelectorAll('.ai-debug-section-header').forEach(header => {
            header.addEventListener('click', () => {
                const entryId = header.dataset.entryId;
                const sectionIdx = parseInt(header.dataset.sectionIdx);
                const key = `${entryId}_${sectionIdx}`;
                this.state.expandedSections[key] = this.state.expandedSections[key] !== false ? false : true;
                this.renderDetail();
            });
        });

        // 绑定展开全部按钮
        this.dom.detailView.querySelectorAll('.ai-debug-expand-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const entryId = btn.dataset.entryId;
                const sectionIdx = parseInt(btn.dataset.sectionIdx);
                const contentDiv = btn.closest('div').previousElementSibling;
                const fullContent = contentDiv.dataset.fullContent;
                contentDiv.textContent = fullContent;
                contentDiv.style.maxHeight = 'none';
                btn.style.display = 'none';
            });
        });
    },

    /**
     * 渲染统计栏
     */
    renderStats() {
        if (!this.dom.statsBar) return;

        const total = this.state.history.length;
        if (total === 0) {
            this.dom.statsBar.innerHTML = '';
            return;
        }

        const avgLength = Math.round(this.state.history.reduce((sum, e) => sum + e.promptLength, 0) / total);
        const maxLength = Math.max(...this.state.history.map(e => e.promptLength));
        const totalTokens = this.state.history.reduce((sum, e) => sum + this.estimateTokens(e.promptLength), 0);

        this.dom.statsBar.innerHTML = `
            <span style="display: flex; align-items: center; gap: 4px;">
                <span style="color: #4CAF50; font-weight: 600;">${total}</span>
                <span style="color: rgba(255,255,255,0.4);">条记录</span>
            </span>
            <span style="width: 1px; height: 14px; background: rgba(255,255,255,0.1);"></span>
            <span style="display: flex; align-items: center; gap: 4px;">
                <span style="color: #d4a574; font-weight: 600;">${this.formatLength(avgLength)}</span>
                <span style="color: rgba(255,255,255,0.4);">平均</span>
            </span>
            <span style="width: 1px; height: 14px; background: rgba(255,255,255,0.1);"></span>
            <span style="display: flex; align-items: center; gap: 4px;">
                <span style="color: #e94560; font-weight: 600;">${this.formatLength(maxLength)}</span>
                <span style="color: rgba(255,255,255,0.4);">最大</span>
            </span>
            <span style="width: 1px; height: 14px; background: rgba(255,255,255,0.1);"></span>
            <span style="display: flex; align-items: center; gap: 4px;">
                <span style="color: #4a9eff; font-weight: 600;">~${totalTokens.toLocaleString()}</span>
                <span style="color: rgba(255,255,255,0.4);">tokens</span>
            </span>
        `;
    },

    /**
     * 渲染空状态
     */
    renderEmpty() {
        if (this.dom.emptyState) {
            this.dom.emptyState.style.display = this.state.history.length === 0 ? 'block' : 'none';
        }
    },

    /**
     * 格式化长度显示
     */
    formatLength(len) {
        if (len >= 10000) return (len / 1000).toFixed(1) + 'k';
        if (len >= 1000) return (len / 1000).toFixed(1) + 'k';
        return len + '';
    },

    /**
     * 估算 token 数（粗略：中文字符 ≈ 1 token，英文 ≈ 0.25 token）
     */
    estimateTokens(charCount) {
        // 粗略估算：平均每个字符约 0.6 token（中文占多数）
        return Math.round(charCount * 0.6);
    },

    /**
     * HTML 转义
     */
    escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
};

// 自动初始化
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => AIDebugPanel.init());
} else {
    AIDebugPanel.init();
}

// 导出到全局
window.AIDebugPanel = AIDebugPanel;
