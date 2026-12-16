/**
 * Gallery Picker Component
 * 可复用的 Gallery V2 图片选择器
 * 
 * 特点：
 * - 零耦合：不依赖页面全局变量（API_BASE、getAuthHeaders 等）
 * - 自包含：自己获取 gameId 和 token，管理 DOM 生命周期
 * - 可复用：scene-editor.html 和 map-window.html 均可使用
 * 
 * 用法：
 *   GalleryPicker.open({
 *       gameId: 'xxx',        // 可选，默认自动检测
 *       filter: 'background', // 可选，按类型预过滤
 *       onSelect: (image) => { console.log('选中:', image); }
 *   });
 */

(function(global) {
    'use strict';

    // ===== 类型标签映射 =====
    var TYPE_LABELS = {
        'background':       { label: '🌄 背景',       color: '#4ecdc4' },
        'character_default':{ label: '👤 默认立绘',   color: '#feca57' },
        'character_extended':{ label: '✨ 拓展CG',    color: '#ff6b6b' },
        'scene_event':      { label: '🎭 场景事件',   color: '#a29bfe' },
        'special_action':   { label: '⚔️ 特殊动作',   color: '#fd79a8' }
    };

    // ===== 组件状态 =====
    var state = {
        images: [],
        filtered: [],
        selectedId: null,
        gameId: null,
        options: null,
        dom: null
    };

    // ===== 工具函数 =====

    /**
     * 获取 gameId（多来源兼容）
     */
    function resolveGameId(preferred) {
        if (preferred) return preferred;
        if (window.gameId) return window.gameId;
        var params = new URLSearchParams(window.location.search);
        return params.get('id') || params.get('gameId') || null;
    }

    /**
     * 获取认证 Token
     */
    function getToken() {
        return (typeof getToken === 'function' ? getToken() : localStorage.getItem((window.APP_CONFIG?.KEYS?.TOKEN) || 'galgame_token')) || '';
    }

    /**
     * 构建请求头
     */
    function buildHeaders() {
        var headers = { 'Content-Type': 'application/json' };
        var token = getToken();
        if (token) {
            headers['Authorization'] = 'Bearer ' + token;
        }
        return headers;
    }

    /**
     * 模糊搜索匹配
     */
    function matchesSearch(image, keyword) {
        if (!keyword) return true;
        var k = keyword.toLowerCase();
        var name = (image.name || '').toLowerCase();
        var charName = (image.characterName || '').toLowerCase();
        return name.indexOf(k) !== -1 || charName.indexOf(k) !== -1;
    }

    /**
     * 按当前过滤条件刷新列表
     */
    function applyFilters() {
        if (!state.dom) return;

        var filterType = state.dom.filterSelect ? state.dom.filterSelect.value : 'all';
        var searchText = state.dom.searchInput ? state.dom.searchInput.value.trim() : '';

        state.filtered = state.images.filter(function(img) {
            var typeOk = filterType === 'all' || img.type === filterType;
            var searchOk = matchesSearch(img, searchText);
            return typeOk && searchOk;
        });

        renderGrid();
        updateCount();
    }

    // ===== DOM 构建 =====

    function createDOM() {
        var overlay = document.createElement('div');
        overlay.className = 'gallery-picker-overlay';
        overlay.id = 'galleryPickerOverlay';

        overlay.innerHTML =
            '<div class="gallery-picker-modal">' +
                '<div class="gallery-picker-header">' +
                    '<h3>🖼️ 从图库选择图片</h3>' +
                    '<button class="gallery-picker-close" title="关闭">×</button>' +
                '</div>' +
                '<div class="gallery-picker-filter">' +
                    '<select class="gallery-picker-filter-type">' +
                        '<option value="all">全部类型</option>' +
                        '<option value="background">🌄 背景</option>' +
                        '<option value="character_default">👤 默认立绘</option>' +
                        '<option value="character_extended">✨ 拓展CG</option>' +
                        '<option value="scene_event">🎭 场景事件</option>' +
                        '<option value="special_action">⚔️ 特殊动作</option>' +
                    '</select>' +
                    '<input type="text" class="gallery-picker-search" placeholder="搜索图片名称或角色...">' +
                    '<span class="gallery-picker-count">加载中...</span>' +
                '</div>' +
                '<div class="gallery-picker-grid">' +
                    '<div class="gallery-picker-loading">' +
                        '<div class="gallery-picker-spinner"></div>' +
                        '<div>正在加载图库...</div>' +
                    '</div>' +
                '</div>' +
                '<div class="gallery-picker-footer">' +
                    '<button class="btn btn-secondary gallery-picker-btn-cancel">取消</button>' +
                    '<button class="btn btn-primary gallery-picker-btn-confirm" disabled>确认选择</button>' +
                '</div>' +
            '</div>';

        document.body.appendChild(overlay);

        // 缓存 DOM 引用
        var dom = {
            overlay: overlay,
            modal: overlay.querySelector('.gallery-picker-modal'),
            grid: overlay.querySelector('.gallery-picker-grid'),
            filterSelect: overlay.querySelector('.gallery-picker-filter-type'),
            searchInput: overlay.querySelector('.gallery-picker-search'),
            countLabel: overlay.querySelector('.gallery-picker-count'),
            btnCancel: overlay.querySelector('.gallery-picker-btn-cancel'),
            btnConfirm: overlay.querySelector('.gallery-picker-btn-confirm'),
            btnClose: overlay.querySelector('.gallery-picker-close')
        };

        // 绑定事件
        dom.btnCancel.addEventListener('click', handleCancel);
        dom.btnClose.addEventListener('click', handleCancel);
        dom.btnConfirm.addEventListener('click', handleConfirm);
        dom.overlay.addEventListener('click', function(e) {
            if (e.target === dom.overlay) handleCancel();
        });
        dom.filterSelect.addEventListener('change', applyFilters);
        dom.searchInput.addEventListener('input', debounce(applyFilters, 200));

        // ESC 关闭
        var escHandler = function(e) {
            if (e.key === 'Escape') handleCancel();
        };
        dom._escHandler = escHandler;
        document.addEventListener('keydown', escHandler);

        return dom;
    }

    function destroyDOM() {
        if (!state.dom) return;
        document.removeEventListener('keydown', state.dom._escHandler);
        if (state.dom.overlay && state.dom.overlay.parentNode) {
            state.dom.overlay.parentNode.removeChild(state.dom.overlay);
        }
        state.dom = null;
    }

    // ===== 防抖 =====
    function debounce(fn, wait) {
        var timer = null;
        return function() {
            var args = arguments;
            clearTimeout(timer);
            timer = setTimeout(function() { fn.apply(null, args); }, wait);
        };
    }

    // ===== 渲染 =====

    function renderGrid() {
        var grid = state.dom.grid;
        if (state.filtered.length === 0) {
            grid.innerHTML =
                '<div class="gallery-picker-empty">' +
                    '<div class="gallery-picker-empty-icon">🖼️</div>' +
                    '<div class="gallery-picker-empty-text">暂无匹配的图片</div>' +
                    '<div class="gallery-picker-empty-hint">尝试切换类型或修改搜索词</div>' +
                '</div>';
            return;
        }

        grid.innerHTML = state.filtered.map(function(img) {
            var typeInfo = TYPE_LABELS[img.type] || { label: img.type || '未知', color: '#999' };
            var isSelected = state.selectedId === img._id;
            var thumb = img.thumbnail || img.url || '';
            var name = escapeHtml(img.name || '未命名');
            var meta = img.characterName ? ('👤 ' + escapeHtml(img.characterName)) : '🌐 通用CG';

            return (
                '<div class="gallery-picker-card' + (isSelected ? ' selected' : '') + '" data-id="' + img._id + '">' +
                    '<div class="gallery-picker-card-image">' +
                        (thumb
                            ? '<img src="' + thumb + '" alt="' + name + '" loading="lazy" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\';">' +
                              '<div class="no-image" style="display:none">图片加载失败</div>'
                            : '<div class="no-image">无图片</div>'
                        ) +
                        '<span class="gallery-picker-card-type" style="background:' + typeInfo.color + '">' + typeInfo.label + '</span>' +
                    '</div>' +
                    '<div class="gallery-picker-card-info">' +
                        '<div class="gallery-picker-card-name" title="' + name + '">' + name + '</div>' +
                        '<div class="gallery-picker-card-meta">' + meta + '</div>' +
                    '</div>' +
                '</div>'
            );
        }).join('');

        // 绑定卡片点击
        grid.querySelectorAll('.gallery-picker-card').forEach(function(card) {
            card.addEventListener('click', function() {
                var id = card.getAttribute('data-id');
                selectImage(id);
            });
        });
    }

    function updateCount() {
        var total = state.images.length;
        var showing = state.filtered.length;
        state.dom.countLabel.textContent = '显示 ' + showing + ' / ' + total + ' 张';
    }

    function selectImage(id) {
        state.selectedId = id;
        // 更新 UI
        var cards = state.dom.grid.querySelectorAll('.gallery-picker-card');
        cards.forEach(function(card) {
            if (card.getAttribute('data-id') === id) {
                card.classList.add('selected');
            } else {
                card.classList.remove('selected');
            }
        });
        state.dom.btnConfirm.disabled = false;
    }

    function escapeHtml(text) {
        var div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // ===== 事件处理 =====

    function handleConfirm() {
        if (!state.selectedId) return;
        var image = state.images.find(function(img) { return img._id === state.selectedId; });
        if (image && state.options) {
            // 支持 onSelect 和 onConfirm 两种回调名
            var callback = state.options.onSelect || state.options.onConfirm;
            if (typeof callback === 'function') {
                callback(image);
            }
        }
        close();
    }

    function handleCancel() {
        if (state.options && typeof state.options.onCancel === 'function') {
            state.options.onCancel();
        }
        close();
    }

    // ===== 数据加载 =====

    async function loadImages() {
        if (!state.dom) return;
        var gameId = state.gameId;
        if (!gameId) {
            showError('无法确定游戏ID，请通过 URL 参数或 options.gameId 指定');
            return;
        }

        // 显示加载状态
        state.dom.grid.innerHTML =
            '<div class="gallery-picker-loading">' +
                '<div class="gallery-picker-spinner"></div>' +
                '<div>正在加载图库...</div>' +
            '</div>';

        try {
            var result = await window.API.get('/gallery/v2', { gameId: gameId });

            if (result.success) {
                state.images = result.data.images || [];
                state.filtered = state.images.slice();

                // 如果指定了预过滤类型
                if (state.options && state.options.filter) {
                    state.dom.filterSelect.value = state.options.filter;
                }
                // 如果指定了初始搜索词
                if (state.options && state.options.search) {
                    state.dom.searchInput.value = state.options.search;
                }

                applyFilters();
            } else {
                showError(result.message || '加载图库失败');
            }
        } catch (error) {
            console.error('[GalleryPicker] 加载失败:', error);
            showError('网络错误，请检查连接后重试', true);
        }
    }

    function showError(message, showRetry) {
        if (!state.dom) return;
        state.dom.grid.innerHTML =
            '<div class="gallery-picker-error">' +
                '<div>⚠️ ' + escapeHtml(message) + '</div>' +
                (showRetry ? '<button onclick="GalleryPicker._retryLoad()">重试</button>' : '') +
            '</div>';
        state.dom.countLabel.textContent = '加载失败';
    }

    // ===== 公开 API =====

    var GalleryPicker = {
        /**
         * 打开图片选择器
         * @param {Object} options
         *   - gameId {string}  游戏ID（可选，自动从 URL 或 window.gameId 获取）
         *   - filter {string}  预过滤类型：background|character_default|character_extended|scene_event|special_action
         *   - search {string}  初始搜索关键词
         *   - onSelect {function(image)}  选择回调（必填）
         *   - onCancel {function()}       取消回调（可选）
         */
        open: function(options) {
            options = options || {};

            // 必须先有关闭之前的
            if (state.dom) {
                destroyDOM();
            }

            // 检查 onSelect 回调
            if (typeof options.onSelect !== 'function') {
                console.error('[GalleryPicker] 必须提供 onSelect 回调');
                return;
            }

            state.options = options;
            state.selectedId = null;
            state.gameId = resolveGameId(options.gameId);

            // 创建 DOM
            state.dom = createDOM();

            // 显示动画
            requestAnimationFrame(function() {
                state.dom.overlay.classList.add('active');
            });

            // 加载数据
            loadImages();
        },

        /**
         * 关闭选择器
         */
        close: function() {
            close();
        },

        /**
         * 内部：重试加载（供错误状态按钮调用）
         */
        _retryLoad: function() {
            loadImages();
        }
    };

    function close() {
        if (!state.dom) return;
        state.dom.overlay.classList.remove('active');
        setTimeout(function() {
            destroyDOM();
            state.images = [];
            state.filtered = [];
            state.selectedId = null;
            state.options = null;
            state.gameId = null;
        }, 300);
    }

    // 挂载到全局
    global.GalleryPicker = GalleryPicker;

})(window);
