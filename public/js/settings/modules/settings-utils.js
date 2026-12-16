/**
 * 设置页面工具函数模块
 */

// 全局错误处理
window.onerror = function(msg, url, lineNo, columnNo, error) {
    console.error('[Settings] Error:', msg, 'at', lineNo + ':' + columnNo);
    return false;
};

// 确认对话框
function showConfirm(message, onConfirm, onCancel) {
    if (confirm(message)) {
        onConfirm?.();
    } else {
        onCancel?.();
    }
}

// 下载 JSON 文件
function downloadJSON(data, filename) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

// 读取文件为 JSON
function readFileAsJSON(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const data = JSON.parse(e.target.result);
                resolve(data);
            } catch (err) {
                reject(new Error('文件格式不正确'));
            }
        };
        reader.onerror = () => reject(new Error('读取文件失败'));
        reader.readAsText(file);
    });
}

// 格式化日期
function formatDate(date, format = 'YYYY-MM-DD HH:mm') {
    const d = new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hour = String(d.getHours()).padStart(2, '0');
    const minute = String(d.getMinutes()).padStart(2, '0');
    
    return format
        .replace('YYYY', year)
        .replace('MM', month)
        .replace('DD', day)
        .replace('HH', hour)
        .replace('mm', minute);
}

// 防抖函数
function debounce(fn, delay = 300) {
    let timer = null;
    return function(...args) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), delay);
    };
}

// 节流函数
function throttle(fn, limit = 300) {
    let inThrottle;
    return function(...args) {
        if (!inThrottle) {
            fn.apply(this, args);
            inThrottle = true;
            setTimeout(() => inThrottle = false, limit);
        }
    };
}

function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.style.display = 'none';
}

function closeAllModals() {
    document.querySelectorAll('.modal, .modal-overlay, [id$="Modal"]').forEach(m => {
        m.style.display = 'none';
        m.classList.remove('show', 'active');
    });
}

// 导出到全局（showToast/escapeHtml已由 core/config.js 统一提供）
if (typeof window !== 'undefined') {
    window.showConfirm = showConfirm;
    window.downloadJSON = downloadJSON;
    window.readFileAsJSON = readFileAsJSON;
    window.formatDate = formatDate;
    window.debounce = debounce;
    window.throttle = throttle;
    window.closeModal = closeModal;
    window.closeAllModals = closeAllModals;
}
