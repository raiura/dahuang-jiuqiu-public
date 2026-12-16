/**
 * PromptEditor 导入/导出扩展
 * 通过 prototype 扩展注入 PromptEditor，负责配置导出、导入对话框、文件上传/拖拽/粘贴。
 */

(function () {
    'use strict';

    if (typeof window === 'undefined' || !window.PromptEditor) {
        console.warn('[PromptEditorImportExport] PromptEditor class not found');
        return;
    }

    const proto = window.PromptEditor.prototype;
    let _importActionsBound = false;

    /**
     * 绑定导入对话框的 data-action 事件委托（全局只绑定一次）
     */
    function bindImportActionDelegate() {
        if (_importActionsBound) return;
        _importActionsBound = true;

        document.body.addEventListener('click', function (e) {
            const actionEl = e.target.closest('[data-pe-import-action]');
            if (!actionEl) return;

            const action = actionEl.dataset.peImportAction;
            const editor = window.promptEditor;
            if (!editor) {
                console.warn('[PromptEditorImportExport] promptEditor instance not ready');
                return;
            }

            switch (action) {
                case 'closeImportDialog':
                    editor.closeImportDialog();
                    break;
                case 'confirmImport':
                    editor.confirmImport();
                    break;
                case 'clearImportFile':
                    editor.clearImportFile();
                    break;
                default:
                    console.warn('[PromptEditorImportExport] Unknown action:', action);
            }
        });
    }

    bindImportActionDelegate();

    /**
     * 导出配置
     */
    proto.exportConfig = function () {
        // 收集当前配置
        this.collectData();

        // 构建导出数据（SETTINGS-P2-2026-0722 Phase4：新双字段配置，无角色字段）
        const exportData = {
            version: this.config.version || '3.0',
            exportTime: new Date().toISOString(),
            exportName: '提示词配置备份（世界口吻/输出要求补充）',
            gameId: this.gameId,
            ...JSON.parse(JSON.stringify(this.config)) // 深拷贝
        };

        // 生成文件名
        const filename = `prompt_config_${this.gameId || 'export'}_${Date.now()}.json`;

        // 下载文件
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        showToast('配置已导出', 'success');
    };

    /**
     * 显示导入对话框
     */
    proto.showImportDialog = function () {
        // 创建对话框
        const dialog = document.createElement('dialog');
        dialog.id = 'pe_importDialog';
        dialog.className = 'pe-import-dialog';
        dialog.innerHTML = `
            <div class="pe-dialog-content">
                <h3>📥 导入提示词配置</h3>

                <!-- 方式一：文件上传 -->
                <div class="pe-import-section">
                    <div class="pe-section-title">方式一：上传文件</div>
                    <div class="pe-file-upload" id="pe_importFileArea">
                        <input type="file" id="pe_importFileInput" accept=".json,application/json" style="display: none;">
                        <div class="pe-file-upload-content">
                            <div class="pe-file-icon">📁</div>
                            <div class="pe-file-text">点击选择 JSON 文件</div>
                            <div class="pe-file-hint">或将文件拖拽到此处</div>
                        </div>
                        <div class="pe-file-selected" id="pe_importFileSelected" style="display: none;">
                            <span class="pe-file-name"></span>
                            <button type="button" class="pe-file-clear" data-pe-import-action="clearImportFile">×</button>
                        </div>
                    </div>
                </div>

                <div class="pe-import-divider">
                    <span>或</span>
                </div>

                <!-- 方式二：粘贴代码 -->
                <div class="pe-import-section">
                    <div class="pe-section-title">方式二：粘贴代码</div>
                    <textarea id="pe_importTextarea" class="pe-import-textarea"
                        placeholder="将 JSON 配置代码粘贴到这里..."></textarea>
                </div>

                <div class="pe-import-warning">
                    ⚠️ 注意：导入将覆盖当前所有配置
                </div>

                <div class="pe-dialog-actions">
                    <button type="button" class="pe-btn" data-pe-import-action="closeImportDialog">取消</button>
                    <button type="button" class="pe-btn pe-btn-primary" data-pe-import-action="confirmImport">确认导入</button>
                </div>
            </div>
        `;

        document.body.appendChild(dialog);

        // 绑定文件上传事件
        this._bindImportFileEvents();

        // 显示对话框
        dialog.showModal();
    };

    /**
     * 关闭导入对话框
     */
    proto.closeImportDialog = function () {
        const dialog = document.getElementById('pe_importDialog');
        if (dialog) {
            dialog.close();
            dialog.remove();
        }
        this._selectedImportFile = null;
    };

    /**
     * 清除选择的文件
     */
    proto.clearImportFile = function () {
        this._selectedImportFile = null;
        const fileInput = document.getElementById('pe_importFileInput');
        if (fileInput) fileInput.value = '';

        const fileArea = document.getElementById('pe_importFileArea');
        if (fileArea) {
            fileArea.querySelector('.pe-file-upload-content').style.display = 'block';
        }
        const selectedDiv = document.getElementById('pe_importFileSelected');
        if (selectedDiv) selectedDiv.style.display = 'none';
    };

    /**
     * 确认导入
     */
    proto.confirmImport = function () {
        let configData = null;

        // 尝试从文件获取
        if (this._selectedImportFile) {
            try {
                configData = JSON.parse(this._selectedImportFile.content);
            } catch (e) {
                showToast('文件格式错误：' + e.message, 'error');
                return;
            }
        }

        // 尝试从文本框获取
        if (!configData) {
            const textarea = document.getElementById('pe_importTextarea');
            const text = textarea?.value.trim();
            if (text) {
                try {
                    configData = JSON.parse(text);
                } catch (e) {
                    showToast('JSON格式错误：' + e.message, 'error');
                    return;
                }
            }
        }

        if (!configData) {
            showToast('请选择文件或粘贴配置代码', 'warning');
            return;
        }

        // 验证配置
        if (!this._validateImportConfig(configData)) {
            return;
        }

        // 确认覆盖
        if (!confirm('确定要导入此配置吗？当前配置将被覆盖。')) {
            return;
        }

        // 加载配置
        this.loadData(configData);
        this.closeImportDialog();
        showToast('配置导入成功', 'success');

        // 触发保存
        this.onSave(this.config);
    };

    /**
     * 验证导入的配置
     */
    proto._validateImportConfig = function (config) {
        // SETTINGS-P2-2026-0722 Phase4：新配置为 { version, systemPrompt, outputAppendix }，
        // 兼容 V1/V2 导出（systemPrompt 为对象时 loadData 内做兼容转换）
        if (!config.version) {
            showToast('配置格式错误：缺少版本号', 'error');
            return false;
        }

        const hasSystemPrompt = typeof config.systemPrompt === 'string' || typeof config.systemPrompt?.content === 'string';
        const hasAppendix = typeof config.outputAppendix === 'string';
        if (!hasSystemPrompt && !hasAppendix) {
            showToast('配置格式错误：缺少必要的配置项', 'error');
            return false;
        }

        return true;
    };

    /**
     * 绑定文件上传事件
     */
    proto._bindImportFileEvents = function () {
        const fileInput = document.getElementById('pe_importFileInput');
        const fileArea = document.getElementById('pe_importFileArea');

        if (!fileInput || !fileArea) return;

        // 点击上传区域
        fileArea.addEventListener('click', (e) => {
            if (!e.target.closest('.pe-file-clear')) {
                fileInput.click();
            }
        });

        // 文件选择
        fileInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (file) this._handleImportFile(file);
        });

        // 拖拽事件
        fileArea.addEventListener('dragover', (e) => {
            e.preventDefault();
            fileArea.classList.add('dragover');
        });

        fileArea.addEventListener('dragleave', (e) => {
            e.preventDefault();
            fileArea.classList.remove('dragover');
        });

        fileArea.addEventListener('drop', (e) => {
            e.preventDefault();
            fileArea.classList.remove('dragover');
            const file = e.dataTransfer.files[0];
            if (file && file.name.endsWith('.json')) {
                this._handleImportFile(file);
            } else {
                showToast('请选择 JSON 文件', 'warning');
            }
        });
    };

    /**
     * 处理导入文件
     */
    proto._handleImportFile = function (file) {
        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                // 验证JSON格式
                JSON.parse(e.target.result);

                this._selectedImportFile = {
                    name: file.name,
                    content: e.target.result
                };

                // 更新UI
                const fileArea = document.getElementById('pe_importFileArea');
                if (fileArea) fileArea.querySelector('.pe-file-upload-content').style.display = 'none';
                const selectedDiv = document.getElementById('pe_importFileSelected');
                if (selectedDiv) {
                    selectedDiv.style.display = 'flex';
                    selectedDiv.querySelector('.pe-file-name').textContent = file.name;
                }

                // 自动填充到文本框
                const textarea = document.getElementById('pe_importTextarea');
                if (textarea && !textarea.value) {
                    textarea.value = e.target.result;
                }
            } catch (err) {
                showToast('文件格式错误：' + err.message, 'error');
                this.clearImportFile();
            }
        };
        reader.onerror = () => {
            showToast('读取文件失败', 'error');
            this.clearImportFile();
        };
        reader.readAsText(file);
    };

    console.log('[PromptEditorImportExport] Import/export extension loaded');
})();
