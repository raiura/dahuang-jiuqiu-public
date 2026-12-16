/**
 * AIConfigEditor 导入/导出扩展
 * 通过 prototype 扩展注入，负责预设的批量导出与导入。
 * 数据层统一委托给 window.AIPresetManager。
 */

(function () {
    'use strict';

    if (typeof window === 'undefined' || !window.AIConfigEditor) {
        console.warn('[AIConfigEditorImportExport] AIConfigEditor class not found');
        return;
    }

    const proto = window.AIConfigEditor.prototype;

    function getPM() {
        return window.AIPresetManager;
    }

    /**
     * 导出所有预设为 JSON 文件
     */
    proto.exportAllPresets = function () {
        const pm = getPM();
        const presets = pm ? pm.getPresets() : (this.presets || []);
        const dataStr = JSON.stringify(presets, null, 2);
        const blob = new Blob([dataStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = url;
        a.download = `ai-config-presets-${Date.now()}.json`;
        a.click();

        URL.revokeObjectURL(url);
        showToast('预设已导出', 'success');
    };

    /**
     * 从 JSON 文件导入预设
     */
    proto.importPreset = function () {
        const pm = getPM();
        const self = this;
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';

        input.onchange = (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = (event) => {
                try {
                    const imported = JSON.parse(event.target.result);

                    if (Array.isArray(imported)) {
                        let count = 0;
                        imported.forEach(preset => {
                            if (preset.id && preset.name && preset.config) {
                                preset.isBuiltin = false;
                                preset.id = 'imported_' + Date.now() + '_' + count;
                                if (pm) {
                                    pm.savePreset(preset);
                                } else {
                                    self.presets.push(preset);
                                }
                                self.syncPresetToBackend(preset);
                                count++;
                            }
                        });

                        if (!pm) self.savePresetsToStorage();
                        document.getElementById('ai_presetsList').innerHTML = self.renderPresetsList();
                        showToast(`成功导入 ${count} 个预设`, 'success');
                    } else if (imported.config) {
                        self.loadData(imported.config);
                        showToast('配置已导入', 'success');
                    }
                } catch (err) {
                    showToast('导入失败: ' + err.message, 'error');
                }
            };
            reader.readAsText(file);
        };

        input.click();
    };

    console.log('[AIConfigEditorImportExport] Import/export extension loaded');
})();
