/**
 * AIConfigEditor 测试连接扩展
 * 通过后端代理测试当前用户 AI 配置，前端不再直接暴露 API 密钥。
 */

(function() {
    'use strict';

    if (typeof window === 'undefined' || !window.AIConfigEditor) {
        console.warn('[AIConfigEditorTest] AIConfigEditor class not found');
        return;
    }

    const proto = window.AIConfigEditor.prototype;

    // ★AICFG-UX B4B：保留原按钮 ID / data-ai-action，把主动作升级为「保存并测试」。
    //   保存函数只增加 boolean 返回；成功才走下方既有 testConnection，失败绝不拿旧值假验。
    proto.saveAndTestConnection = async function() {
        const btn = document.getElementById('ai_testConnectionBtn');
        const resultEl = document.getElementById('ai_testConnectionResult');
        const originalText = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '⏳ 保存中...';
        }

        let saved = false;
        try {
            if (typeof window.saveUserAIConfig !== 'function') {
                if (resultEl) resultEl.textContent = '保存入口尚未就绪，未发起连接测试。';
                return false;
            }
            saved = (await window.saveUserAIConfig()) === true;
            if (!saved) {
                if (resultEl) resultEl.textContent = '保存失败，未发起连接测试。';
                return false;
            }
        } catch (err) {
            if (resultEl) resultEl.textContent = '保存失败，未发起连接测试。';
            return false;
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = originalText;
            }
        }

        await this.testConnection();
        return true;
    };

    proto.testConnection = async function() {
        const btn = document.getElementById('ai_testConnectionBtn');
        const resultEl = document.getElementById('ai_testConnectionResult');
        if (!btn || !resultEl) return;

        const config = this.collectData();
        const baseUrl = (config.model.baseUrl || '').replace(/[\u200B-\u200D\uFEFF\u3000\n\r\t]/g, '').trim();

        if (!baseUrl) {
            resultEl.innerHTML = '<span style="color: #ff6b6b;">❌ 请先填写 API Base URL 并保存</span>';
            return;
        }

        // ★G4（R-4·TD-20261024-AICFG-G4）：测「填的」——当前表单值（apiKey/apiUrl/model）放进 body；
        // apiKey 为脱敏占位 '***' 或空 ⇒ 不放进 body，回落测库值并提示「未修改密钥，测试的是已保存配置」。
        const formKey = (config.model.apiKey || '').trim();
        const formModel = (config.model.name || '').trim();
        const useFormValues = !!(formKey && formKey !== '***' && baseUrl);
        const testBody = useFormValues ? { apiKey: formKey, apiUrl: baseUrl, model: formModel } : {};
        const fallbackHint = useFormValues ? '' : '<br><span style="font-size: 12px;">💡 未修改密钥，测试的是已保存配置</span>';

        const originalText = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '⏳ 测试中...';
        resultEl.innerHTML = '<span style="color: var(--text-secondary);">正在通过后端代理发送测试请求...</span>';

        try {
            // G4：带 body 测填的；空 body 由后端读库测已保存配置（向后兼容）
            const data = await window.API.post('/user/settings/ai-config/test', testBody);

            // ★G4b（2026-10-25）：判**内层** data.data.success ——外层 success 只表示"请求到了后端"，
            //   厂商 400（如模型名拼错）时外层仍 true；旧判断只读外层 ⇒ 拼错也亮绿灯（雷 2026-10-25 实测踩到）。
            const ok = data.success && data.data?.success === true;
            if (ok) {
                const responseTime = data.data?.responseTime ? ` (${data.data.responseTime}ms)` : '';
                resultEl.innerHTML = `<span style="color: #4ecdc4;">✅ 连接成功！API 可用${responseTime}${fallbackHint}</span>`;
            } else {
                const errMsg = data.data?.error || data.message || data.error || '未知错误';
                if (/model/i.test(errMsg)) {
                    resultEl.innerHTML = `<span style="color: #feca57;">⚠️ 模型名称可能不正确: ${this.escapeHtml(errMsg)}${fallbackHint}</span>`;
                } else {
                    resultEl.innerHTML = `<span style="color: #ff6b6b;">❌ 连接失败: ${this.escapeHtml(errMsg)}${fallbackHint}</span>`;
                }
            }
        } catch (err) {
            resultEl.innerHTML = `<span style="color: #ff6b6b;">❌ 请求异常: ${this.escapeHtml(err.message)}</span>`;
        } finally {
            btn.disabled = false;
            btn.innerHTML = originalText;
        }
    };
})();
