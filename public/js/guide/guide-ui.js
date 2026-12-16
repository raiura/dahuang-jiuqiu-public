/**
 * 世界引导页面 - UI 组件模块
 * 处理通知、弹窗、动画等通用UI功能
 */

const GuideUI = {
    // 通知样式是否已初始化
    _stylesInitialized: false,

    /**
     * 显示通知
     * @param {string} message - 通知消息
     * @param {string} type - 通知类型: 'info' | 'success' | 'error'
     */
    showNotification(message, type = 'info') {
        // 初始化动画样式
        this._initStyles();

        const colors = {
            info: '#8a6d3b',
            success: '#4CAF50',
            error: '#f44336'
        };

        const notif = document.createElement('div');
        notif.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            padding: 12px 20px;
            background: ${colors[type] || colors.info};
            color: #fff;
            border-radius: 8px;
            z-index: 10000;
            animation: slideIn 0.3s ease;
            box-shadow: 0 4px 12px rgba(0,0,0,0.3);
            font-size: 14px;
        `;
        notif.textContent = message;
        document.body.appendChild(notif);

        // 自动关闭
        setTimeout(() => {
            notif.style.animation = 'slideOut 0.3s ease';
            setTimeout(() => notif.remove(), 300);
        }, 2000);
    },

    /**
     * 初始化动画样式
     */
    _initStyles() {
        if (this._stylesInitialized) return;

        const style = document.createElement('style');
        style.textContent = `
            @keyframes slideIn {
                from { transform: translateX(100px); opacity: 0; }
                to { transform: translateX(0); opacity: 1; }
            }
            @keyframes slideOut {
                from { transform: translateX(0); opacity: 1; }
                to { transform: translateX(100px); opacity: 0; }
            }
            @keyframes fadeIn {
                from { opacity: 0; }
                to { opacity: 1; }
            }
            @keyframes scaleIn {
                from { transform: scale(0.9); opacity: 0; }
                to { transform: scale(1); opacity: 1; }
            }
        `;
        document.head.appendChild(style);
        this._stylesInitialized = true;
    },

    /**
     * 创建模态弹窗
     * @param {Object} options - 配置选项
     * @param {string} options.title - 标题
     * @param {string} options.content - HTML内容
     * @param {string} options.confirmText - 确认按钮文字
     * @param {string} options.cancelText - 取消按钮文字
     * @param {Function} options.onConfirm - 确认回调
     * @param {Function} options.onCancel - 取消回调
     * @returns {HTMLElement} 弹窗元素
     */
    createModal(options = {}) {
        const {
            title = '提示',
            content = '',
            confirmText = '确定',
            cancelText = '取消',
            onConfirm = () => {},
            onCancel = () => {}
        } = options;

        const modal = document.createElement('div');
        modal.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0,0,0,0.8);
            z-index: 9999;
            display: flex;
            align-items: center;
            justify-content: center;
            animation: fadeIn 0.2s ease;
        `;

        const modalContent = document.createElement('div');
        modalContent.style.cssText = `
            background: linear-gradient(135deg, #1a1a2e, #16213e);
            border: 1px solid rgba(138, 109, 59, 0.3);
            border-radius: 16px;
            padding: 30px;
            max-width: 400px;
            width: 90%;
            text-align: center;
            animation: scaleIn 0.2s ease;
        `;

        modalContent.innerHTML = `
            <h2 style="color: #fff; margin: 0 0 20px 0; font-size: 20px;">${title}</h2>
            <div style="margin-bottom: 20px;">${content}</div>
            <div style="display: flex; gap: 10px; justify-content: center;">
                <button class="modal-cancel" style="
                    padding: 10px 20px;
                    border: 1px solid rgba(138, 109, 59, 0.3);
                    border-radius: 8px;
                    background: rgba(255,255,255,0.1);
                    color: #fff;
                    font-size: 16px;
                    cursor: pointer;
                    transition: all 0.2s;
                ">${cancelText}</button>
                <button class="modal-confirm" style="
                    padding: 10px 20px;
                    border: 1px solid rgba(138, 109, 59, 0.3);
                    border-radius: 8px;
                    background: #8a6d3b;
                    color: #fff;
                    font-size: 16px;
                    cursor: pointer;
                    transition: all 0.2s;
                ">${confirmText}</button>
            </div>
        `;

        // 事件绑定
        const cancelBtn = modalContent.querySelector('.modal-cancel');
        const confirmBtn = modalContent.querySelector('.modal-confirm');

        cancelBtn.addEventListener('click', () => {
            modal.remove();
            onCancel();
        });

        confirmBtn.addEventListener('click', () => {
            onConfirm();      // ← 先执行回调（此时输入框还在DOM中）
            modal.remove();   // ← 再移除弹窗
        });

        // 点击背景关闭
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                modal.remove();
                onCancel();
            }
        });

        // 回车确认
        const input = modalContent.querySelector('input');
        if (input) {
            input.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    modal.remove();
                    onConfirm();
                }
            });
            // 自动聚焦
            setTimeout(() => input.focus(), 100);
        }

        modal.appendChild(modalContent);
        return modal;
    },

    /**
     * 创建输入弹窗
     * @param {Object} options - 配置选项
     * @param {string} options.title - 标题
     * @param {string} options.placeholder - 输入框占位符
     * @param {string} options.defaultValue - 默认值
     * @returns {Promise<string|null>} 用户输入的值，取消时返回null
     */
    async prompt(options = {}) {
        const {
            title = '请输入',
            placeholder = '',
            defaultValue = ''
        } = options;

        return new Promise((resolve) => {
            const modal = this.createModal({
                title,
                content: `
                    <input type="text" id="prompt-input" value="${defaultValue}" placeholder="${placeholder}" style="
                        width: 100%;
                        padding: 10px;
                        border: 1px solid rgba(138, 109, 59, 0.3);
                        border-radius: 8px;
                        background: rgba(255,255,255,0.1);
                        color: #fff;
                        font-size: 16px;
                        box-sizing: border-box;
                    ">
                `,
                onConfirm: () => {
                    const value = document.getElementById('prompt-input')?.value;
                    resolve(value);
                },
                onCancel: () => resolve(null)
            });

            document.body.appendChild(modal);
        });
    },

    /**
     * 创建确认弹窗
     * @param {Object} options - 配置选项
     * @param {string} options.title - 标题
     * @param {string} options.message - 消息内容
     * @returns {Promise<boolean>} 用户是否确认
     */
    async confirm(options = {}) {
        const {
            title = '确认',
            message = '确定要执行此操作吗？'
        } = options;

        return new Promise((resolve) => {
            const modal = this.createModal({
                title,
                content: `<p style="color: #ccc; margin: 0;">${message}</p>`,
                onConfirm: () => resolve(true),
                onCancel: () => resolve(false)
            });

            document.body.appendChild(modal);
        });
    },

    /**
     * 绑定弹窗关闭事件（点击背景关闭）
     * @param {string} modalId - 弹窗ID
     */
    bindModalClose(modalId) {
        const modal = document.getElementById(modalId);
        if (!modal) return;

        modal.addEventListener('click', (e) => {
            if (e.target.id === modalId) {
                modal.style.display = 'none';
            }
        });
    }
};

// 导出到全局
window.GuideUI = GuideUI;
