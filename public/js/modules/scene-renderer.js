/**
 * SceneRenderer - 场景渲染共享模块
 * 编辑器与地图窗口的唯一渲染真相源
 * 纯逻辑模块，无状态管理，无 API 调用，无 DOM 操作（除返回 HTML 字符串外）
 * 
 * 层级规则：作者自由定义（1~9 级），不再硬编码层级名称
 * 最大 9 级（MAX_LEVEL），超出按第 9 级样式渲染
 */
const SceneRenderer = {
    MAX_LEVEL: 9,

    iconConfig: {
        1: { withChildren: '🗺️', leaf: '🌍', name: '世界' },
        2: { withChildren: '🏯', leaf: '🏘️', name: '域' },
        3: { withChildren: '🏛️', leaf: '📍', name: '地' },
        4: { withChildren: '🏰', leaf: '🚪', name: '点-1' },
        5: { withChildren: '🏠', leaf: '🪧', name: '点-2' },
        6: { withChildren: '📂', leaf: '📄', name: '点-3' },
        7: { withChildren: '📋', leaf: '📌', name: '点-4' },
        8: { withChildren: '🔖', leaf: '🏷️', name: '点-5' },
        9: { withChildren: '📁', leaf: '📋', name: '细节' }
    },

    HOUR_NAMES: ['子时','丑时','寅时','卯时','辰时','巳时','午时','未时','申时','酉时','戌时','亥时'],
    SEASON_NAMES: ['春','夏','秋','冬'],

    getNodeIcon(scene, hasChildren) {
        if (scene.customIconUrl) {
            var safeUrl = String(scene.customIconUrl).replace(/"/g, '&quot;');
            return '<img src="' + safeUrl + '" class="node-custom-icon" onerror="this.outerHTML=\'📍\'">';
        }
        if (scene.iconId) {
            return '<span class="gallery-icon" data-icon-id="' + scene.iconId + '">🎨</span>';
        }
        var level = this.getDepth(scene);
        var config = this.iconConfig[Math.min(level, this.MAX_LEVEL)];
        return hasChildren ? config.withChildren : config.leaf;
    },

    // scene 可选：传入时按 parentRef 派生深度渲染（GW-013 C+），否则退化为路径段数
    getIconClass(sceneId, scene) {
        var level = scene ? this.getDepth(scene) : this.getLevel(sceneId);
        if (level === 1) return 'icon-world';
        if (level === 2) return 'icon-region';
        return 'icon-level' + Math.min(level, this.MAX_LEVEL);
    },

    splitPath(sceneId) {
        return sceneId.split('/').filter(function(p) { return p; });
    },

    // 纯路径层级（sceneId 字面段数）——GW-013 C+ 起仅作兜底/出生证明语义，
    // 权威层级请用 getDepth(scene)（读 parentRef 派生缓存 depth 字段）
    getLevel(sceneId) {
        return this.splitPath(sceneId).length;
    },

    getParent(sceneId) {
        var parts = this.splitPath(sceneId);
        if (parts.length <= 1) return null;
        return parts.slice(0, -1).join('/');
    },

    // ===== GW-013 C+：parentRef 优先的层级判定（标识 immutable / 层级 mutable）=====
    // 有效父级：parentRef 字段存在即用（含 ''=根），否则兜底 sceneId 路径推导（旧数据兼容）
    getEffectiveParent(scene) {
        if (!scene) return '';
        if (scene.parentRef !== undefined && scene.parentRef !== null) return scene.parentRef;
        return this.getParent(scene.sceneId) || '';
    },

    // 权威深度：depth 字段（parentRef 链派生缓存）兜底路径段数
    getDepth(scene) {
        if (!scene) return 1;
        if (typeof scene.depth === 'number' && scene.depth >= 1) return scene.depth;
        return this.getLevel(scene.sceneId);
    },

    // 沿 parentRef 链回溯祖先链（含自身），返回 [根sceneId, ..., sceneId]；断链/环时截断
    buildAncestorChain(scenes, sceneId) {
        var byId = {};
        scenes.forEach(function(s) { byId[s.sceneId] = s; });
        var chain = [];
        var cur = sceneId;
        var guard = 0;
        while (cur && guard++ <= 20) {
            chain.unshift(cur);
            var scene = byId[cur];
            if (!scene) break;
            var parent = this.getEffectiveParent(scene);
            if (!parent || parent === cur || chain.indexOf(parent) !== -1) break;
            cur = parent;
        }
        return chain;
    },

    isChild(parentId, childId) {
        var pp = this.splitPath(parentId);
        var cp = this.splitPath(childId);
        if (cp.length !== pp.length + 1) return false;
        return cp.slice(0, pp.length).join('/') === parentId;
    },

    // GW-013 工序5：opts.includeDeprecated=true 时才返回废弃场景（默认隐藏——废弃不删除）
    getChildren(scenes, parentId, opts) {
        var self = this;
        var includeDeprecated = !!(opts && opts.includeDeprecated);
        function ok(s) { return includeDeprecated || !s.deprecated; }
        if (!parentId) {
            return scenes.filter(function(s) { return ok(s) && self.getEffectiveParent(s) === ''; });
        }
        return scenes.filter(function(s) { return ok(s) && self.getEffectiveParent(s) === parentId; });
    },

    getWorldViewNodes(scenes) {
        var self = this;
        var root = null;
        for (var i = 0; i < scenes.length; i++) {
            if (self.getEffectiveParent(scenes[i]) === '') {
                root = scenes[i];
                break;
            }
        }
        if (root) {
            return self.getChildren(scenes, root.sceneId);
        }
        return scenes.filter(function(s) { return self.getEffectiveParent(s) === ''; });
    },

    getRegionViewNodes(scenes, regionId) {
        return this.getChildren(scenes, regionId);
    },

    scaleCoords(scene, containerWidth, containerHeight, refWidth, refHeight) {
        refWidth = refWidth || 1000;
        refHeight = refHeight || 800;
        return {
            x: (scene.x / refWidth) * containerWidth,
            y: (scene.y / refHeight) * containerHeight
        };
    },

    getNodeClass(sceneId, isSelected, isCurrent, scene) {
        var level = scene ? this.getDepth(scene) : this.getLevel(sceneId);
        var cls = 'scene-node map-node-level' + Math.min(level, this.MAX_LEVEL);
        if (isSelected) cls += ' selected';
        if (isCurrent) cls += ' current-location';
        return cls;
    },

    getThumbnail(scene) {
        // ★P2-γ-1.7（2026-10-28）：卡片/侧栏缩略图原只读 thumbnail ⇒ 新场景在编辑器只填
        //   「层级视图背景图」(levelView) 时，卡片仍显示 🏠（不是没存，是读的字段不同）。
        //   旧数据通常 thumbnail=levelView；新场景可能只有 levelView ⇒ 回退 levelView。
        return scene.backgroundCG && scene.backgroundCG.thumbnail
            || scene.backgroundCG && scene.backgroundCG.levelView
            || scene.backgroundCG && scene.backgroundCG.default
            || '';
    },

    hourToName(hour) {
        return this.HOUR_NAMES[hour % 12] || '辰时';
    },

    formatGameTime(gameTime) {
        if (!gameTime) return '未知时间';
        var year = gameTime.year || 1;
        var month = gameTime.month || 1;
        var day = gameTime.day || 1;
        var hour = gameTime.hour || 0;
        var season = this.SEASON_NAMES[Math.floor((month - 1) / 3)] || '春';
        var hourName = this.hourToName(hour);
        return year + '年 ' + season + ' ' + day + '日 ' + hourName;
    }
};

window.SceneRenderer = SceneRenderer;
