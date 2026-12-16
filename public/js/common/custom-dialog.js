/**
 * custom-dialog.js
 * 自定义对话框组件，替代浏览器原生 confirm / alert / prompt
 * 解决部分浏览器 / 扩展 / 用户设置导致原生弹窗被自动关闭的问题
 */

let dialogContainer = null;

function ensureContainer() {
    if (dialogContainer) return dialogContainer;
    dialogContainer = document.createElement('div');
    dialogContainer.id = 'custom-dialog-container';
    dialogContainer.innerHTML = `
        <style>
            #custom-dialog-overlay {
                position: fixed; inset: 0;
                background: rgba(0, 0, 0, 0.75);
                backdrop-filter: blur(4px);
                z-index: 10000;
                display: none; align-items: center; justify-content: center;
                padding: 20px;
            }
            #custom-dialog-overlay.active { display: flex; }
            #custom-dialog-box {
                background: rgba(30, 30, 46, 0.98);
                border: 1px solid rgba(138, 109, 59, 0.4);
                border-radius: 16px;
                padding: 24px;
                width: 100%; max-width: 420px;
                box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
                animation: cd-modalIn 0.2s ease;
                color: #f5f2eb;
                font-family: 'Microsoft YaHei', 'SimSun', sans-serif;
            }
            @keyframes cd-modalIn {
                from { opacity: 0; transform: translateY(-20px) scale(0.96); }
                to { opacity: 1; transform: translateY(0) scale(1); }
            }
            #custom-dialog-title {
                font-size: 17px; font-weight: 600;
                color: #d4a574; margin-bottom: 14px;
            }
            #custom-dialog-message {
                font-size: 14px; line-height: 1.6;
                color: rgba(245, 242, 235, 0.9);
                margin-bottom: 20px;
                white-space: pre-wrap;
            }
            #custom-dialog-input {
                width: 100%; padding: 10px 12px;
                background: rgba(0, 0, 0, 0.3);
                border: 1px solid rgba(138, 109, 59, 0.3);
                border-radius: 8px; color: #f5f2eb;
                font-size: 14px; font-family: inherit;
                margin-bottom: 20px; outline: none;
            }
            #custom-dialog-input:focus { border-color: #d4a574; }
            #custom-dialog-actions {
                display: flex; justify-content: flex-end; gap: 10px;
            }
            .custom-dialog-btn {
                padding: 8px 18px; border-radius: 8px;
                font-size: 13px; cursor: pointer;
                border: none; transition: opacity 0.2s;
            }
            .custom-dialog-btn:hover { opacity: 0.85; }
            .custom-dialog-btn-primary {
                background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
                color: #fff;
            }
            .custom-dialog-btn-secondary {
                background: rgba(138, 109, 59, 0.2);
                color: #f5f2eb;
                border: 1px solid rgba(138, 109, 59, 0.3);
            }
            .custom-dialog-btn-danger {
                background: rgba(255, 107, 107, 0.85);
                color: #fff;
            }
        </style>
        <div id="custom-dialog-overlay">
            <div id="custom-dialog-box" onclick="event.stopPropagation()">
                <div id="custom-dialog-title"></div>
                <div id="custom-dialog-message"></div>
                <input id="custom-dialog-input" type="text" style="display:none;">
                <div id="custom-dialog-actions"></div>
            </div>
        </div>
    `;
    document.body.appendChild(dialogContainer);

    const overlay = dialogContainer.querySelector('#custom-dialog-overlay');
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay && overlay._cancel) {
            overlay._cancel();
        }
    });

    return dialogContainer;
}

function openDialog({ title, message, input = false, inputValue = '', danger = false }) {
    const container = ensureContainer();
    const overlay = container.querySelector('#custom-dialog-overlay');
    const titleEl = container.querySelector('#custom-dialog-title');
    const msgEl = container.querySelector('#custom-dialog-message');
    const inputEl = container.querySelector('#custom-dialog-input');
    const actionsEl = container.querySelector('#custom-dialog-actions');

    titleEl.textContent = title || '';
    msgEl.textContent = message || '';

    if (input) {
        inputEl.style.display = 'block';
        inputEl.value = inputValue || '';
        setTimeout(() => inputEl.focus(), 50);
    } else {
        inputEl.style.display = 'none';
    }

    return new Promise((resolve) => {
        const close = (value) => {
            overlay.classList.remove('active');
            overlay._cancel = null;
            resolve(value);
        };
        overlay._cancel = () => close(input ? null : false);

        actionsEl.innerHTML = '';
        overlay.classList.add('active');

        // 按钮：alert / prompt / confirm 根据类型渲染
        const type = input ? 'prompt' : (danger ? 'danger' : 'confirm');

        if (type === 'prompt') {
            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
            cancelBtn.textContent = '取消';
            cancelBtn.onclick = () => close(null);

            const okBtn = document.createElement('button');
            okBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
            okBtn.textContent = '确定';
            okBtn.onclick = () => close(inputEl.value);

            actionsEl.appendChild(cancelBtn);
            actionsEl.appendChild(okBtn);
        } else if (type === 'confirm' || type === 'danger') {
            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'custom-dialog-btn custom-dialog-btn-secondary';
            cancelBtn.textContent = '取消';
            cancelBtn.onclick = () => close(false);

            const okBtn = document.createElement('button');
            okBtn.className = `custom-dialog-btn ${danger ? 'custom-dialog-btn-danger' : 'custom-dialog-btn-primary'}`;
            okBtn.textContent = '确定';
            okBtn.onclick = () => close(true);

            actionsEl.appendChild(cancelBtn);
            actionsEl.appendChild(okBtn);
        } else {
            const okBtn = document.createElement('button');
            okBtn.className = 'custom-dialog-btn custom-dialog-btn-primary';
            okBtn.textContent = '确定';
            okBtn.onclick = () => close(true);
            actionsEl.appendChild(okBtn);
        }
    });
}

export async function showConfirm(message, options = {}) {
    return openDialog({
        title: options.title || '⚠️ 确认',
        message,
        danger: options.danger || false
    });
}

export async function showAlert(message, options = {}) {
    await openDialog({
        title: options.title || '提示',
        message
    });
}

export async function showPrompt(message, defaultValue = '', options = {}) {
    return openDialog({
        title: options.title || '请输入',
        message,
        input: true,
        inputValue: defaultValue
    });
}
