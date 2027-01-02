/**
 * Settings Modal Manager
 * 大荒九丘 · Settings 页面统一模态框管理器
 *
 * 设计目标：
 * - 替代动态生成的 `onclick="closeXxxModal()"` / `onclick="event.stopPropagation()"` 等内联事件
 * - 统一处理遮罩点击关闭、ESC 关闭、内容区阻止冒泡、DOM 清理
 * - 支持通过 `data-modal-close` / `data-modal-save` 约定绑定按钮
 * - 支持传入上下文数据，保存回调接收上下文
 */

(function (global) {
    'use strict';

    const ACTIVE_MODALS = new Map();

    /**
     * 打开一个模态框
     * @param {Object} options
     * @param {string} options.id - 模态框 overlay ID
     * @param {string} options.html - 模态框内部 HTML（不要包含外层 overlay）
     * @param {string} [options.size='md'] - 模态框尺寸：sm/md/lg/xl
     * @param {Function} [options.onClose] - 关闭回调
     * @param {Function} [options.onSave] - 保存回调，接收 context
     * @param {*} [options.context] - 保存时回传的上下文
     * @param {boolean} [options.closeOnBackdrop=true] - 点击遮罩是否关闭
     * @param {boolean} [options.closeOnEsc=true] - 按 ESC 是否关闭
     * @returns {Object} { close, save, element, context }
     */
    function openModal(options) {
        const {
            id,
            html,
            size = 'md',
            onClose,
            onSave,
            context,
            closeOnBackdrop = true,
            closeOnEsc = true
        } = options || {};

        if (!id) {
            console.error('[ModalManager] openModal requires an id');
            return null;
        }

        // 关闭同 ID 的已存在模态框
        closeModal(id);

        const overlay = document.createElement('div');
        // TD-20261230-SETTINGS-SCENE-PICKER 实测发现：settings.css 的 .modal-overlay 默认 opacity:0/visibility:hidden，
        // 需 .show 才可见；此处补齐（原实现漏了，特殊日程/关系动态等弹窗此前不可见）。
        overlay.className = 'modal-overlay show';
        overlay.id = id;
        overlay.dataset.modalOverlay = 'true';
        overlay.style.display = 'flex';
        overlay.style.zIndex = '2000';

        const sizeClass = `modal-${size}`;
        overlay.innerHTML = `
            <div class="modal ${sizeClass}" data-modal-content role="dialog" aria-modal="true">
                ${html}
            </div>
        `;

        document.body.appendChild(overlay);

        const content = overlay.querySelector('[data-modal-content]');

        function doClose() {
            closeModal(id);
        }

        function doSave() {
            try {
                onSave?.(context);
            } catch (err) {
                console.error('[ModalManager] onSave error:', err);
            }
        }

        // 阻止内容区点击冒泡到遮罩
        if (content) {
            content.addEventListener('click', (e) => {
                e.stopPropagation();
            });
        }

        // 遮罩点击关闭
        if (closeOnBackdrop) {
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) {
                    doClose();
                }
            });
        }

        // 关闭按钮
        overlay.querySelectorAll('[data-modal-close]').forEach((btn) => {
            btn.addEventListener('click', doClose);
        });

        // 保存按钮
        overlay.querySelectorAll('[data-modal-save]').forEach((btn) => {
            btn.addEventListener('click', doSave);
        });

        // ESC 关闭
        function escHandler(e) {
            if (e.key === 'Escape') {
                const top = getTopModal();
                if (top && top.id === id) {
                    doClose();
                }
            }
        }

        if (closeOnEsc) {
            document.addEventListener('keydown', escHandler);
        }

        const modalRecord = {
            id,
            element: overlay,
            content,
            onClose,
            onSave,
            context,
            escHandler,
            closeOnEsc
        };

        ACTIVE_MODALS.set(id, modalRecord);

        return {
            id,
            element: overlay,
            content,
            context,
            close: doClose,
            save: doSave
        };
    }

    /**
     * 关闭指定模态框
     * @param {string} id
     */
    function closeModal(id) {
        const record = ACTIVE_MODALS.get(id);
        if (!record) return;

        if (record.closeOnEsc && record.escHandler) {
            document.removeEventListener('keydown', record.escHandler);
        }

        try {
            record.onClose?.(record.context);
        } catch (err) {
            console.error('[ModalManager] onClose error:', err);
        }

        if (record.element && record.element.parentNode) {
            record.element.parentNode.removeChild(record.element);
        }

        ACTIVE_MODALS.delete(id);
    }

    /**
     * 关闭所有模态框
     */
    function closeAllModals() {
        const ids = Array.from(ACTIVE_MODALS.keys());
        ids.forEach(closeModal);
    }

    /**
     * 获取当前最顶层的模态框
     */
    function getTopModal() {
        if (ACTIVE_MODALS.size === 0) return null;
        const entries = Array.from(ACTIVE_MODALS.values());
        return entries[entries.length - 1];
    }

    /**
     * 判断是否有打开的模态框
     */
    function hasOpenModal() {
        return ACTIVE_MODALS.size > 0;
    }

    const ModalManager = {
        open: openModal,
        close: closeModal,
        closeAll: closeAllModals,
        getTopModal,
        hasOpenModal
    };

    if (typeof global !== 'undefined') {
        global.ModalManager = ModalManager;
    }

    // 兼容 CommonJS / ES Module 测试环境
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = ModalManager;
    }
})(typeof window !== 'undefined' ? window : globalThis);
