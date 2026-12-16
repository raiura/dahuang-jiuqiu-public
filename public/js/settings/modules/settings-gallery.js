/**
 * Settings Gallery Module
 * 负责图库管理功能
 */

// ==================== 图库管理 ====================
async function loadGallery() {
    // V2.0 图库管理，使用新的加载逻辑
    if (typeof loadGalleryV2Images === 'function') {
        await loadGalleryV2Images();
    } else if (typeof initGalleryV2 === 'function') {
        initGalleryV2();
    } else {
        console.log('[Gallery] V2 editor not loaded yet');
    }
}

/**
 * 关闭图库模态框
 */
function closeGalleryModal() {
    const overlay = document.getElementById('galleryModalOverlay');
    if (overlay) {
        overlay.classList.remove('show');
        setTimeout(() => {
            overlay.style.display = 'none';
        }, 300);
    }
}

// ==================== 导出到全局 ====================
if (typeof window !== 'undefined') {
    window.loadGallery = loadGallery;
    window.closeGalleryModal = closeGalleryModal;
}
