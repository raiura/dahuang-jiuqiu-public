/**
 * AIConfigEditor 生成参数扩展
 * 负责参数说明、停止序列（stop sequences）管理。
 */

(function() {
    'use strict';

    if (typeof window === 'undefined' || !window.AIConfigEditor) {
        console.warn('[AIConfigEditorGeneration] AIConfigEditor class not found');
        return;
    }

    const proto = window.AIConfigEditor.prototype;

    proto.updateParamDescription = function(paramKey) {
        const helpContent = document.getElementById('ai_paramHelp');
        if (!helpContent) return;

        const desc = this.paramDescriptions[paramKey];
        if (desc) {
            helpContent.innerHTML = `
                <h4>${desc.title}</h4>
                <p>${desc.desc}</p>
                <div class="param-meta">
                    <span>范围: ${desc.range}</span>
                    <span>推荐: ${desc.recommended}</span>
                </div>
            `;
        }
    };

    proto.addStopSequence = function(sequence = '') {
        this.config.generation.stopSequences.push(sequence);
        this.renderStopSequences();
    };

    proto.removeStopSequence = function(index) {
        this.config.generation.stopSequences.splice(index, 1);
        this.renderStopSequences();
    };

    proto.updateStopSequence = function(index, value) {
        this.config.generation.stopSequences[index] = value;
    };

    proto.renderStopSequences = function() {
        const container = document.getElementById('ai_stopSequences');
        if (!container) return;

        container.innerHTML = this.config.generation.stopSequences.map((seq, i) => `
            <div class="stop-sequence-item" data-stop-seq-index="${i}">
                <input type="text" value="${this.escapeHtml(seq)}"
                    data-stop-seq-input="true"
                    placeholder="输入停止词">
                <button class="btn-icon" data-ai-action="removeStopSequence" data-stop-seq-index="${i}" title="删除">×</button>
            </div>
        `).join('');
    };
})();
