'use strict';

// ═══════ 工具函数 ═══════
function $(id){ return document.getElementById(id); }
let allBeads = [];
let selectedBead = null;
let currentRound = 0;
let roundMessages = 0;
let API_HISTORY = []; // 全局API请求响应记录，用于诊断导出
let isSending = false;


// 观测台配置持久化键
var OBS_CONFIG_KEY = 'observatory_config_v1';


/** 保存观测台配置到 localStorage */

// ═══════ 世界推演 ═══════

/** 推进游戏时间 */

/** 场景移动 */

/** 观测模式切换 —— 已废弃，由 onPerspectiveChange 替代 */

/** 加载角色群像 */

/** 渲染角色群像到详情区 */

/** 点击角色群像中的角色，切换到单角色观测 */

/** 加载时间轴 */

/** 渲染时间轴 */

/** 加载 Embedding AI 配置 */

/** 加载用户的AI预设列表 */
var _aiPresets = [];

/**
 * 统一 AI 预设字段结构。
 * 支持后端扁平结构 {apiKey, apiUrl, modelName, provider, ...}
 * 与前端/旧版嵌套结构 {config:{model:{provider,name,apiKey,baseUrl}, generation:{temperature,maxTokens}, streaming:{enabled}}}
 */
function normalizePreset(p){
    if(!p || typeof p !== 'object') return null;
    var config = p.config || p;
    var model = config.model || {};
    var conn = config.connection || {};
    var gen = config.generation || {};
    var stream = config.streaming || {};
    return {
        id: p.id || p._id || ('preset_' + Math.random().toString(36).slice(2)),
        name: p.name || '未命名预设',
        description: p.description || '',
        provider: p.provider || model.provider || conn.provider || '',
        modelName: p.modelName || model.name || p.model || config.modelName || '',
        apiKey: p.apiKey || conn.apiKey || model.apiKey || '',
        apiUrl: p.apiUrl || conn.baseUrl || model.baseUrl || p.baseUrl || config.apiUrl || '',
        temperature: parseFloat(p.temperature !== undefined ? p.temperature : (gen.temperature !== undefined ? gen.temperature : 0.7)) || 0.7,
        maxTokens: parseInt(p.maxTokens !== undefined ? p.maxTokens : (gen.maxTokens !== undefined ? gen.maxTokens : 2000)) || 2000,
        topP: parseFloat(p.topP !== undefined ? p.topP : (gen.topP !== undefined ? gen.topP : 0.9)) || 0.9,
        streaming: p.streaming !== undefined ? !!p.streaming : (stream.enabled !== undefined ? !!stream.enabled : true),
        // 保留原始对象引用，便于需要时读取扩展字段
        _raw: p
    };
}

/** AI预设切换 */


/** 根据存档ID查询并自动填充游戏ID */

// ═══════ 存档列表加载 ═══════

// ═══════════════════════════════════════════
// Task-4.2 存档管理面板函数
// ═══════════════════════════════════════════

/**
 * 显示新建存档 Modal
 */

/**
 * 确认新建存档
 */

/**
 * 删除当前存档
 */

/**
 * 复制当前存档
 */

/**
 * 隐藏 Modal（通用）
 */

// ═══════════════════════════════════════════
// Task-4.2-C 存档信息卡片函数
// ═══════════════════════════════════════════

/**
 * 填充存档信息卡片（Task-4.2-C）
 */

/**
 * 查询存档珠子数量（异步）
 * TODO-0521-BEADCOUNT: /chronicle-v2/timeline 当前不直接返回总数量。
 * 如需精确珠子数量，建议后端新增 GET /games/:gameId/chronicle-v2/count?saveId=xxx 接口。
 * 当前使用 timeline?limit=1 的 pagination.total 近似值。
 */

/**
 * 格式化游玩时长
 */

/**
 * 折叠/展开存档卡片
 */

// ═══════════════════════════════════════════
// Task-4.2-D 存档隔离验证增强
// ═══════════════════════════════════════════

/**
 * 获取当前存档ID并校验一致性（Task-4.2-D）
 * 所有珠子查询必须通过此函数获取 saveId
 */

/** 选择存档后自动加载存档信息和角色列表 */
/**
 * 选择存档后：完整状态重置 + 新存档数据加载
 * Task-4.2-B：切换存档必须清空所有前端状态，杜绝"旧世界幽灵"
 */

/**
 * 重置所有前端状态（Task-4.2-B 核心）
 * TODO-0521-CROSSSAVE: 当前 resetAllState 只清理前端状态。
 * 如需清理后端缓存（如 session 级数据），需扩展后端 /user/saves/:id/reset 接口。
 */

// ═══════ 角色列表加载 ═══════

// ═══════ 角色选择弹窗 ═══════
let PICKER_CHARS = [];






/** 加载游戏场景列表 */

// ═══════ 对话区 ═══════
const presets = {
    confession: {text: '我喜欢你，愿意永远和你在一起', emotion: true},
    conflict: {text: '你为什么要骗我！', emotion: true},
    comfort: {text: '别怕，有我在', emotion: false},
    apology: {text: '对不起，是我误会你了', emotion: false},
    teasing: {text: '你脸红了，好可爱', emotion: false}
};













// ═══════ 珠串区 ═══════

/** 视角切换联动 */

/** 珠串面板视角切换（与配置栏同步） */

/** 加载角色列表到视角选择器 */

/** 加载应物列表到视角选择器 */

/** 加载场景列表到视角选择器 */

/** 从珠子数据中提取关联的角色名称列表（用于进一步分类标注） */

/** 从珠子数据中提取产生者名称（带方向/对象标注） */





// ===================== 六十四卦符号映射 =====================
var guaSymbols = {
  '乾为天': '\u2630\u2630', '坤为地': '\u2637\u2637', '水雷屯': '\u2635\u2633', '山水蒙': '\u2636\u2635',
  '水天需': '\u2635\u2630', '天水讼': '\u2630\u2635', '地水师': '\u2637\u2635', '水地比': '\u2635\u2637',
  '风天小畜': '\u2634\u2630', '天泽履': '\u2630\u2631', '地天泰': '\u2637\u2630', '天地否': '\u2630\u2637',
  '天火同人': '\u2630\u2632', '火天大有': '\u2632\u2630', '地山谦': '\u2637\u2636', '雷地豫': '\u2633\u2637',
  '泽雷随': '\u2631\u2633', '山风蛊': '\u2636\u2634', '地泽临': '\u2637\u2631', '风地观': '\u2634\u2637',
  '火雷噬嗑': '\u2632\u2633', '山火贲': '\u2636\u2632', '山地剥': '\u2636\u2637', '地雷复': '\u2637\u2633',
  '天雷无妄': '\u2630\u2633', '山天大畜': '\u2636\u2630', '山雷颐': '\u2636\u2633', '泽风大过': '\u2631\u2634',
  '坎为水': '\u2635\u2635', '离为火': '\u2632\u2632', '泽山咸': '\u2631\u2636', '雷风恒': '\u2633\u2634',
  '天山遁': '\u2630\u2636', '雷天大壮': '\u2633\u2630', '火地晋': '\u2632\u2637', '地火明夷': '\u2637\u2632',
  '风火家人': '\u2634\u2632', '火泽睽': '\u2632\u2631', '水山蹇': '\u2635\u2636', '雷水解': '\u2633\u2635',
  '山泽损': '\u2636\u2631', '风雷益': '\u2634\u2633', '泽天夬': '\u2631\u2630', '天风姤': '\u2630\u2634',
  '泽地萃': '\u2631\u2637', '地风升': '\u2637\u2634', '泽水困': '\u2631\u2635', '水风井': '\u2635\u2634',
  '泽火革': '\u2631\u2632', '火风鼎': '\u2632\u2634', '震为雷': '\u2633\u2633', '艮为山': '\u2636\u2636',
  '风山渐': '\u2634\u2636', '雷泽归妹': '\u2633\u2631', '雷火丰': '\u2633\u2632', '火山旅': '\u2632\u2636',
  '巽为风': '\u2634\u2634', '兑为泽': '\u2631\u2631', '风水涣': '\u2634\u2635', '水泽节': '\u2635\u2631',
  '风泽中孚': '\u2634\u2631', '雷山小过': '\u2633\u2636', '水火既济': '\u2635\u2632', '火水未济': '\u2632\u2635'
};

/**
 * renderBeadYao - 渲染珠串的象数（卦象、六爻、五行旺衰、纳甲六亲）
 */

/**
 * 加载单行爻辞（点击触发）
 * Task-4.3: 从后端 API 查询爻辞并填充到对应单元格
 */

/**
 * 自动加载第一行（世爻或动爻优先）的爻辞作为示例
 */

/**
 * 截断爻辞文本（显示用）
 */

/**
 * 显示完整爻辞 Modal
 * TODO-0521-YAO-MODAL: 当前使用 alert 展示完整爻辞，建议后续改为 Modal 组件。
 */


/** 珠串本地过滤 —— 已由 refreshBeads 多维查询替代，保留备用 */





// ═══════ 变爻面板 ═══════
// 全局缓存先天六爻，供后天变爻推导使用
var cachedCongenitalSixYao = [];




// 五行旺衰表（按月份）
var WUXING_WANGSHUAI = {
    1:  {旺:'木',相:'火',休:'水',囚:'金',死:'土'},
    2:  {旺:'木',相:'火',休:'水',囚:'金',死:'土'},
    3:  {旺:'木',相:'火',休:'水',囚:'金',死:'土'},
    4:  {旺:'火',相:'土',休:'木',囚:'水',死:'金'},
    5:  {旺:'火',相:'土',休:'木',囚:'水',死:'金'},
    6:  {旺:'火',相:'土',休:'木',囚:'水',死:'金'},
    7:  {旺:'金',相:'水',休:'土',囚:'火',死:'木'},
    8:  {旺:'金',相:'水',休:'土',囚:'火',死:'木'},
    9:  {旺:'金',相:'水',休:'土',囚:'火',死:'木'},
    10: {旺:'水',相:'木',休:'金',囚:'土',死:'火'},
    11: {旺:'水',相:'木',休:'金',囚:'土',死:'火'},
    12: {旺:'水',相:'木',休:'金',囚:'土',死:'火'}
};






// ═══════ 底部详情区 ═══════

// 修正标签切换
var detailTabNames = ['json', 'aura', 'prompt', 'artifact', 'funnel', 'embedding', 'roster', 'timeline', 'condensation'];
document.querySelectorAll('.detail-tab').forEach(function(tab, idx){
    tab.onclick = function(){ switchDetailTabByIndex(idx); };
});

// ═══════ 三层漏斗 ═══════

// ═══════ Prompt 预览 ═══════

// ═══════ 日志导出 ═══════

// ═══════ 诊断报告导出（JSON） ═══════

// ═══════ 应物加载 ═══════

// ═══════ URL 参数自动加载 ═══════
function applyUrlParams(){
    var params = new URLSearchParams(window.location.search);
    var hasAuto = false;

    var apiBase = params.get('apiBase');
    if(apiBase){ $('apiBase').value = apiBase; hasAuto = true; }

    var token = params.get('token');
    if(token){ $('jwtToken').value = token; hasAuto = true; }

    var gameId = params.get('gameId') || params.get('game_id');
    if(gameId){ $('gameId').value = gameId; window._pendingGameId = gameId; hasAuto = true; }

    var saveId = params.get('saveId') || params.get('save_id');
    if(saveId){ window._pendingSaveId = saveId; hasAuto = true; }

    var characterId = params.get('characterId') || params.get('character_id');
    if(characterId){ window._pendingCharacterId = characterId; hasAuto = true; }

    var sceneId = params.get('sceneId') || params.get('scene_id');
    if(sceneId){ window._pendingSceneId = sceneId; hasAuto = true; }

    if(hasAuto) log('info', '已从 URL 参数恢复观测台配置');
    return hasAuto;
}

// ═══════ 初始化 ═══════
window.addEventListener('DOMContentLoaded', async function(){
    loadConfig();
    applyUrlParams();
    testConnection();
    log('info', '对话珠串观测台已启动');

    // 先加载存档列表，若有历史配置则自动恢复选中并级联加载角色/场景
    await loadSaveList();
    if(window._pendingSaveId){
        var sel = $('saveId');
        var exists = Array.from(sel.options).some(function(o){ return o.value === window._pendingSaveId; });
        if(exists){
            sel.value = window._pendingSaveId;
            await onSaveSelect();
            // 恢复角色选择
            if(window._pendingCharacterId){
                var csel = $('characterId');
                var cexists = Array.from(csel.options).some(function(o){ return o.value === window._pendingCharacterId; });
                if(cexists) csel.value = window._pendingCharacterId;
            }
            // 恢复场景选择
            if(window._pendingSceneId && $('sceneId')){
                $('sceneId').value = window._pendingSceneId;
            }
        }
    }

    // 2026-07-08: loadAIPresets / loadEmbeddingConfig 已在 loadConfig() 中调用，
    // 此处不再重复调用，避免 401 错误日志翻倍。
    // 检查 AI key 配置，给出友好提示
    var key = G('aiApiKey');
    if(!key){
        log('warn', '⚠️ 未配置 AI API Key，请在「AI 预设」下拉框选择预设，或点击「✏️ 自定义」填入自己的 key');
        log('info', '💡 SiliconFlow 注册: https://cloud.siliconflow.cn (免费 2000万 tokens)');
    }
});

// ═══════ Task-4.1 凝练链路树渲染 ═══════

/**
 * TODO-0521-CROSSSAVE: 当前链路查询限制在当前 saveId 内。
 * 跨存档链路查询需 backend API 支持 saveId 数组或 gameId-only 模式。
 */

/**
 * 渲染单节点（非递归，用于根节点）
 */

/**
 * 递归渲染子节点树
 */

/**
 * 节点点击：双击判断
 */
var condensationClickTimer = null;

/**
 * 展开/折叠分支
 */

/**
 * 在主列表中定位并选中指定珠子（双击跳转）
 */

/**
 * TODO-0521-ENTRYID-QUERY: /v2/beads 接口当前不支持 entryId 精确查询单条。
 * 叶子节点「👁 查看」按钮暂时通过 locateAndSelectBead() 在主列表中查找。
 * 如需精确查询，建议新增 GET /v2/bead/:entryId 接口。
 */

/**
 * 格式化时空坐标为短文本
 */

/**
 * 格式化层级分布统计
 */

function G(v){ return $(v).value.trim(); }


function log(level, msg){
    var t = new Date().toTimeString().split(' ')[0];
    var d = document.createElement('div');
    d.className = 'log-entry';
    d.innerHTML = '<span class="log-time">' + t + '</span> <span class="log-' + level + '">' + msg + '</span>';
    $('logPanel').insertBefore(d, $('logPanel').firstChild);
}

function clearLogs(){ $('logPanel').innerHTML = ''; }


async function api(method, endpoint, body){
    var url = G('apiBase') + endpoint;
    var opts = {
        method: method,
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + G('jwtToken')
        }
    };
    if(body) opts.body = JSON.stringify(body);
    var start = performance.now();
    var r = await fetch(url, opts);
    var d = await r.json();
    var elapsed = Math.round(performance.now() - start);

    // 2026-07-08: 401 统一处理 — Token 缺失/过期时给出明确指引，避免静默失败
    if(r.status === 401 && !window._authWarningShown){
        window._authWarningShown = true;
        log('error', '认证失败 (401)：Token 无效或已过期');
        log('info', '请打开主页面重新登录，或手动粘贴有效 Token 到顶部 JWT Token 输入框');
        // 5秒后重置，允许再次提示（比如用户换 Token 后又 401）
        setTimeout(function(){ window._authWarningShown = false; }, 5000);
    }

    // 记录到诊断历史（限制长度避免内存爆炸）
    API_HISTORY.push({
        t: new Date().toISOString(),
        method: method,
        endpoint: endpoint,
        body: body,
        status: r.status,
        elapsedMs: elapsed,
        responsePreview: d && typeof d === 'object' ? JSON.stringify(d).slice(0,2000) : String(d)
    });
    if(API_HISTORY.length > 300) API_HISTORY.shift();
    return {status: r.status, data: d};
}

function loadConfig(){
    // 2026-07-08: 始终用当前页面 origin 设置 apiBase，与 index.html / user-settings.html 行为一致。
    // 不再检查是否为空 — 即使用户手动改过也会被覆盖，避免 localhost vs 127.0.0.1 导致的路径错误。
    // 如需使用其他 API 地址，页面加载后手动修改输入框即可。
    $('apiBase').value = window.location.origin + '/api';
    log('info', 'API基地址: ' + $('apiBase').value);

    // 2026-07-08: 扩展 Token 读取键名，覆盖项目中所有可能的存储 key
    // 标准键: galgame_token (config.js / auth-helpers.js)
    // 旧键: token / dhjq_token / auth_token (历史遗留)
    var t = localStorage.getItem('galgame_token')
        || localStorage.getItem('token')
        || localStorage.getItem('dhjq_token')
        || localStorage.getItem('auth_token');
    if(t){
        $('jwtToken').value = t;
        log('success', 'Token已加载');
        // 2026-07-08: 如果读到的是非标准键，同步写入标准键确保后续一致
        if(!localStorage.getItem('galgame_token')){
            try{ localStorage.setItem('galgame_token', t); }catch(e){}
        }
    } else {
        // 2026-07-08: Token 缺失时的友好提示
        log('warn', '未检测到登录Token，/api/user/* 接口将返回 401');
        log('info', '请先在主页面 (index.html) 或设置页 (user-settings.html) 登录后再使用观测台');
    }

    // 恢复观测台专属配置
    var saved = localStorage.getItem(OBS_CONFIG_KEY);
    if(saved){
        try{
            var cfg = JSON.parse(saved);
            if(cfg.saveId) $('saveId').value = cfg.saveId;
            if(cfg.gameId) $('gameId').value = cfg.gameId;
            if(cfg.characterId) $('characterId').value = cfg.characterId;
            if(cfg.sceneId){
                window._pendingSceneId = cfg.sceneId;
            }
            if(cfg.aiPreset !== undefined){
                window._pendingAiPreset = cfg.aiPreset;
            }
            if(cfg.aiPresetId !== undefined){
                window._pendingAiPresetId = cfg.aiPresetId;
            }
            if(cfg.roundMode) $('roundMode').value = cfg.roundMode;
            // 恢复过滤器状态（兼容旧select + 新按钮组）
            if(cfg.perspective){
                $('perspective').value = cfg.perspective;
                document.querySelectorAll('#perspectiveBtnGroup .filter-btn').forEach(function(btn){
                    btn.classList.toggle('active', btn.dataset.value === cfg.perspective);
                });
                // 显示对应子面板
                var p = cfg.perspective;
                if($('charFilterSection')) $('charFilterSection').style.display = (p === 'character') ? 'flex' : 'none';
                if($('objectFilterSection')) $('objectFilterSection').style.display = (p === 'object') ? 'flex' : 'none';
                if($('scenePerspectiveSection')) $('scenePerspectiveSection').style.display = (p === 'scene') ? 'flex' : 'none';
            }
            if(cfg.sceneFilter){
                $('sceneFilter').value = cfg.sceneFilter;
                document.querySelectorAll('#sceneFilterBtnGroup .filter-btn').forEach(function(btn){
                    btn.classList.toggle('active', btn.dataset.value === cfg.sceneFilter);
                });
            }
            if(cfg.eventTypeFilter){
                $('eventTypeFilter').value = cfg.eventTypeFilter;
                document.querySelectorAll('#eventTypeBtnGroup .filter-btn').forEach(function(btn){
                    btn.classList.toggle('active', btn.dataset.value === cfg.eventTypeFilter);
                });
            }
            if(cfg.beadTypeFilter && $('beadTypeFilter')){
                $('beadTypeFilter').value = cfg.beadTypeFilter;
                document.querySelectorAll('#beadTypeBtnGroup .filter-btn').forEach(function(btn){
                    btn.classList.toggle('active', btn.dataset.value === cfg.beadTypeFilter);
                });
            }
            // 恢复子选择器
            if(cfg.perspectiveCharacterId) window._pendingPerspectiveCharacterId = cfg.perspectiveCharacterId;
            if(cfg.perspectiveObjectId) window._pendingPerspectiveObjectId = cfg.perspectiveObjectId;
            if(cfg.perspectiveSceneId) window._pendingPerspectiveSceneId = cfg.perspectiveSceneId;
            log('success', '已恢复测试配置');

            if(cfg.saveId) window._pendingSaveId = cfg.saveId;
            if(cfg.characterId) window._pendingCharacterId = cfg.characterId;
        }catch(e){ /* ignore */ }
    }

    loadAIPresets().then(function(){
        // AI预设加载完成后再恢复选择
        if($('aiPreset') && $('aiPreset').options.length > 2){
            var opts = Array.from($('aiPreset').options);
            var found = null;
            // 优先按 presetId 匹配（更稳定，不受改名影响）
            if(window._pendingAiPresetId){
                found = opts.find(function(o){ return o.dataset.presetId === window._pendingAiPresetId; });
            }
            // 再按显示名称匹配（兼容旧配置）
            if(!found && window._pendingAiPreset){
                found = opts.find(function(o){ return o.textContent === window._pendingAiPreset; });
            }
            if(found){
                $('aiPreset').value = found.value;
                onAiPresetChange();
                log('info', '已恢复AI预设: ' + found.textContent);
            } else if(window._pendingAiPreset || window._pendingAiPresetId){
                log('warn', '未找到保存的AI预设: ' + (window._pendingAiPreset || window._pendingAiPresetId) + '，使用默认预设0');
                $('aiPreset').value = '0';
                onAiPresetChange();
            }
            // 强制回退：恢复后如果隐藏字段 key 仍为空，从 preset 填充
            setTimeout(function(){
                var key = G('aiApiKey');
                var idx = parseInt($('aiPreset').value);
                var p = !isNaN(idx) ? _aiPresets[idx] : null;
                if((!key || key.trim() === '') && p){
                    $('aiApiKey').value = p.apiKey || '';
                    $('aiApiUrl').value = p.apiUrl || '';
                    $('aiModel').value = p.modelName || '';
                    log('info', '配置恢复后强制填充预设: ' + (p.name || '预设'));
                }
            }, 100);
        }
    });
    loadEmbeddingConfig();
    log('info', '配置加载完成');
}

function saveObservatoryConfig(){
    var selectedOpt = $('aiPreset').selectedOptions[0];
    var cfg = {
        saveId: $('saveId').value,
        gameId: $('gameId').value,
        characterId: $('characterId').value,
        sceneId: $('sceneId').value,
        perspective: $('perspective').value,
        sceneFilter: $('sceneFilter').value,
        eventTypeFilter: $('eventTypeFilter').value,
        beadTypeFilter: $('beadTypeFilter') ? $('beadTypeFilter').value : 'all',
        perspectiveCharacterId: $('perspectiveCharacterId').value,
        perspectiveObjectId: $('perspectiveObjectId').value,
        perspectiveSceneId: $('perspectiveSceneId').value,
        aiPreset: selectedOpt ? selectedOpt.textContent || '' : '',
        aiPresetId: selectedOpt ? selectedOpt.dataset.presetId || '' : '',
        roundMode: $('roundMode').value,
        savedAt: new Date().toISOString()
    };
    localStorage.setItem(OBS_CONFIG_KEY, JSON.stringify(cfg));
}

async function loadEmbeddingConfig(){
    try{
        var r = await api('GET', '/user/settings');
        if(r.data.success && r.data.data){
            var ec = r.data.data.embeddingConfig;
            if(ec){
                var html = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">' +
                    _embCard('Provider', ec.provider || '--') +
                    _embCard('模型', ec.model || '--') +
                    _embCard('维度', ec.dimensions || '--') +
                    _embCard('API URL', (ec.apiUrl || '--').replace(/https?:\/\//, '').substring(0, 30)) +
                    _embCard('状态', ec.enabled !== false ? '✅ 已启用' : '❌ 已禁用') +
                    '</div>';
                $('embeddingViewer').innerHTML = html;
                log('info', 'Embedding配置已加载: ' + (ec.provider || '?') + ' / ' + (ec.model || '?'));
            }else{
                $('embeddingViewer').innerHTML = '<div class="empty-state">未配置 Embedding</div>';
            }
        }else{
            $('embeddingViewer').innerHTML = '<div class="empty-state">加载失败: ' + (r.data.message || '未知错误') + '</div>';
        }
    }catch(e){
        $('embeddingViewer').innerHTML = '<div class="empty-state">加载失败: ' + e.message + '</div>';
        log('warn', 'Embedding配置加载失败: ' + e.message);
    }
}

function _embCard(label, value){
    return '<div style="background:rgba(255,255,255,0.03);border-radius:8px;padding:12px;">' +
        '<div style="font-size:10px;color:#888;margin-bottom:4px;">' + label + '</div>' +
        '<div style="font-size:13px;color:#d4a574;font-weight:600;">' + escapeHtml(value) + '</div>' +
    '</div>';
}

async function loadAIPresets(){
    var rawPresets = [];
    var source = '';

    // 1. 优先从后端加载预设
    try{
        var r = await api('GET', '/user/ai-config/presets');
        if(r.data.success && Array.isArray(r.data.data) && r.data.data.length > 0){
            rawPresets = r.data.data;
            source = '后端';
            // 同步一份到 localStorage，保证其他只读 localStorage 的模块也能使用
            try{ localStorage.setItem('galgame_ai_presets', JSON.stringify(rawPresets)); }catch(e){}
        }else{
            log('info', '后端无AI预设，尝试回退到本地预设');
        }
    }catch(e){
        log('warn', '从后端加载AI预设失败，回退到本地: ' + e.message);
    }

    // 2. 后端为空/失败时，回退到 localStorage
    if(rawPresets.length === 0){
        try{
            var localRaw = localStorage.getItem('galgame_ai_presets');
            if(localRaw){
                var parsed = JSON.parse(localRaw);
                if(Array.isArray(parsed) && parsed.length > 0){
                    rawPresets = parsed;
                    source = '本地';
                }
            }
        }catch(e){
            log('warn', '读取本地AI预设失败: ' + e.message);
        }
    }

    // 3. 统一格式
    _aiPresets = rawPresets.map(normalizePreset).filter(function(p){ return p !== null; });

    // 4. 渲染下拉框
    var sel = $('aiPreset');
    // 保留前两个选项（占位和自定义）
    while(sel.options.length > 2){ sel.remove(2); }
    _aiPresets.forEach(function(p, i){
        var opt = document.createElement('option');
        opt.value = i;
        opt.textContent = p.name || ('预设 ' + (i + 1));
        opt.dataset.presetId = p.id || '';
        sel.appendChild(opt);
    });

    if(_aiPresets.length === 0){
        log('info', '无可用AI预设，请先在「设置-AI配置」中添加预设，或选择「自定义」手动输入');
        return;
    }

    log('success', '已从' + source + '加载 ' + _aiPresets.length + ' 个AI预设');

    // 5. 默认选择：优先 localStorage 中保存的 ai_selected_preset，否则选第一个
    var selectedId = localStorage.getItem('ai_selected_preset') || '';
    var selectedIndex = 0;
    if(selectedId){
        var idx = _aiPresets.findIndex(function(p){ return p.id === selectedId; });
        if(idx >= 0) selectedIndex = idx;
    }
    sel.value = String(selectedIndex);
    onAiPresetChange();

    // 强制回退：如果隐藏字段 apiKey 仍为空，说明 preset 数据有问题或字段未填充，重新强制写入
    setTimeout(function(){
        var key = G('aiApiKey');
        if((!key || key.trim() === '') && _aiPresets[selectedIndex]){
            var p = _aiPresets[selectedIndex];
            $('aiApiKey').value = p.apiKey || '';
            $('aiApiUrl').value = p.apiUrl || '';
            $('aiModel').value = p.modelName || '';
            log('info', '强制填充预设到隐藏字段: ' + (p.name || '预设'));
        }
    }, 100);
}

function onAiPresetChange(){
    var sel = $('aiPreset');
    var val = sel.value;
    if(val === '__custom__'){
        // 自定义模式：显示手动输入框
        $('aiApiKey').value = localStorage.getItem('galgame_ai_key') || '';
        $('aiApiUrl').value = '';
        $('aiModel').value = '';
        log('info', '已切换到自定义AI配置');
    }else if(val !== '' && _aiPresets[parseInt(val)]){
        var p = _aiPresets[parseInt(val)];
        $('aiApiKey').value = p.apiKey || '';
        $('aiApiUrl').value = p.apiUrl || '';
        $('aiModel').value = p.modelName || '';
        // 同步写入 ai_selected_preset，保证跨页面一致性
        if(p.id){
            try{ localStorage.setItem('ai_selected_preset', p.id); }catch(e){}
        }
        log('info', '已选择AI预设: ' + (p.name || '预设'));
    }else{
        $('aiApiKey').value = '';
        $('aiApiUrl').value = '';
        $('aiModel').value = '';
    }
}

async function testConnection(){
    try{
        var r = await fetch(G('apiBase').replace('/api','') + '/health');
        var d = await r.json();
        var ok = d.success !== false;
        $('connStatus').className = 'status-dot ' + (ok ? 'status-online' : 'status-offline');
        $('connText').textContent = ok ? '已连接' : '连接失败';
        log(ok ? 'success' : 'error', '连接测试: ' + (ok ? '通过' : '失败'));
    }catch(e){
        $('connStatus').className = 'status-dot status-offline';
        $('connText').textContent = '未连接';
        log('error', e.message);
    }
}

async function loadSaveInfo(){
    var sid = G('saveId');
    if(!sid){ log('warn', '请先填写存档ID'); return; }

    log('info', '查询存档信息: ' + sid);
    try{
        var r = await api('GET', '/user/saves/' + sid);
        if(r.data.success && r.data.data){
            var save = r.data.data;
            var gameId = save.gameId || '';
            if(gameId){
                $('gameId').value = gameId;
                log('success', '已自动填充游戏ID: ' + gameId);
                // 自动加载场景列表（传入当前场景用于自动选中）
                var currentScene = save.data?.currentScene || save.currentScene || '';
                await loadScenes(gameId, currentScene);
            }else{
                log('warn', '存档无关联游戏ID');
            }
            // === Task-4.2-C: 填充存档信息卡片 ===
            fillSaveInfoCard(save);
            
            // 同时显示存档基本信息
            var name = save.name || '未命名';
            var ws = save.data?.worldState || save.worldState || {};
            var gt = ws.gameTime || {};
            log('info', '存档: ' + name + ' | 时间: ' + (gt.year||1)+'年'+(gt.month||1)+'月'+(gt.day||1)+'日 '+ (gt.hourName||'') );
        }else{
            log('error', '存档不存在或查询失败: ' + (r.data.message || '未知错误'));
        }
    }catch(e){
        log('error', '查询存档失败: ' + e.message);
    }
}

async function loadSaveList(){
    log('info', '加载存档列表...');
    try{
        var r = await api('GET', '/user/saves?limit=100');
        if(r.data.success && r.data.data){
            var saves = r.data.data.saves || r.data.data || [];
            var sel = $('saveId');
            var currentVal = sel.value;
            sel.innerHTML = '<option value="">-- 选择存档 --</option>';
            saves.forEach(function(s){
                var opt = document.createElement('option');
                opt.value = s._id || s.id;
                opt.textContent = (s.name || '未命名') + ' [' + (s._id || s.id).slice(-8) + ']';
                sel.appendChild(opt);
            });
            // 恢复之前的选择
            if(currentVal){
                sel.value = currentVal;
            }
            log('success', '已加载 ' + saves.length + ' 个存档');
        }else{
            log('warn', '无存档或加载失败: ' + (r.data.message || ''));
        }
    }catch(e){
        log('error', '加载存档列表失败: ' + e.message);
    }
}

async function loadNewSaveCharacterOptions(){
    // ★TD-20261228-UC-ISO-P0：观测台新建存档显式加载玩家自定义角色下拉（不预选全局 isActive 角色）
    var sel = $('newSaveCharacterId');
    if(!sel) return;
    sel.innerHTML = '<option value="">-- 请选择扮演角色 --</option>';
    try{
        var r = await api('GET', '/user-characters');
        var list = (r && r.data && r.data.success && Array.isArray(r.data.data)) ? r.data.data : [];
        list.forEach(function(c){
            if(!c || !c._id) return;
            var opt = document.createElement('option');
            opt.value = String(c._id);
            opt.textContent = (c.name || '未命名') + (c.title ? '（' + c.title + '）' : '');
            sel.appendChild(opt);
        });
        sel.value = '';   // 保持显式未选占位，须由用户亲手选择
    }catch(e){
        log('error', '加载玩家自定义角色列表失败: ' + e.message);
    }
}

function showNewSaveModal(){
    $('newSaveModal').style.display = 'flex';
    $('newSaveName').value = '';
    $('newSaveDesc').value = '';
    $('newSaveGameId').value = $('gameId').value || '';
    var sel = $('newSaveCharacterId');
    if(sel) sel.innerHTML = '<option value="">-- 请选择扮演角色 --</option>';
    loadNewSaveCharacterOptions();
    $('newSaveName').focus();
}

async function confirmNewSave(){
    var name = $('newSaveName').value.trim();
    if(!name){ log('warn', '请输入存档名称'); return; }
    var selChar = $('newSaveCharacterId');
    var cid = selChar && selChar.value ? String(selChar.value).trim() : '';
    if(!cid){
        log('warn', '请先选择扮演角色（不再默认使用全局激活角色）');
        return;
    }

    var body = {
        name: name,
        description: $('newSaveDesc').value.trim(),
        gameId: $('newSaveGameId').value.trim() || null,
        characterId: cid
    };
    
    log('info', '创建存档: ' + name);
    try{
        var r = await api('POST', '/user/saves', body);
        if(r.data.success && r.data.data){
            var newSave = r.data.data;
            log('success', '存档创建成功: ' + newSave._id);
            hideModal('newSaveModal');
            // 刷新列表并自动选中新存档
            await loadSaveList();
            $('saveId').value = newSave._id;
            await onSaveSelect();
        }else{
            log('error', '创建失败: ' + (r.data.message || '未知错误'));
        }
    }catch(e){
        log('error', '创建存档失败: ' + e.message);
    }
}

async function deleteCurrentSave(){
    var sid = G('saveId');
    if(!sid){ log('warn', '请先选择要删除的存档'); return; }
    
    var sel = $('saveId');
    var saveName = sel.options[sel.selectedIndex]?.textContent || sid;
    
    if(!confirm('确认删除存档「' + saveName + '」？\n此操作不可恢复，该存档下的所有珠子将被孤立（物理保留但无法通过存档查询）。')){
        return;
    }
    
    log('info', '删除存档: ' + sid);
    try{
        var r = await api('DELETE', '/user/saves/' + sid);
        if(r.data.success){
            log('success', '存档已删除');
            // 清空当前选择
            $('saveId').value = '';
            $('gameId').value = '';
            await resetAllState();
            await loadSaveList();
        }else{
            log('error', '删除失败: ' + (r.data.message || '未知错误'));
        }
    }catch(e){
        log('error', '删除存档失败: ' + e.message);
    }
}

async function duplicateCurrentSave(){
    var sid = G('saveId');
    if(!sid){ log('warn', '请先选择要复制的存档'); return; }
    
    log('info', '复制存档: ' + sid);
    try{
        var r = await api('POST', '/user/saves/' + sid + '/duplicate');
        if(r.data.success && r.data.data){
            var dup = r.data.data;
            log('success', '存档复制成功: ' + dup._id);
            await loadSaveList();
            // 自动选中新复制的存档
            $('saveId').value = dup._id;
            await onSaveSelect();
        }else{
            log('error', '复制失败: ' + (r.data.message || '未知错误'));
        }
    }catch(e){
        log('error', '复制存档失败: ' + e.message);
    }
}

function hideModal(id){
    $(id).style.display = 'none';
}

function fillSaveInfoCard(save){
    var card = $('saveInfoCard');
    if(!card) return;
    
    card.style.display = 'block';
    
    // 基础信息
    $('siName').textContent = save.name || '未命名';
    $('siId').textContent = (save._id || save.id || '').slice(-12);
    $('siDesc').textContent = save.description || '无描述';
    
    // 当前场景
    var scene = save.data?.currentScene || save.currentScene || '未知';
    $('siScene').textContent = scene;
    
    // 世界时间
    var ws = save.data?.worldState || save.worldState || {};
    var gt = ws.gameTime || {};
    $('siTime').textContent = (gt.year||1)+'年'+(gt.month||1)+'月'+(gt.day||1)+'日 '+(gt.hourName||'');
    
    // 珠子数量 —— 异步查询
    queryBeadCount(save._id || save.id);
    
    // 游玩时长
    var pt = save.stats?.playTime || 0;
    $('siPlayTime').textContent = formatPlayTime(pt);
    
    // 最后更新
    var ua = save.updatedAt || save.stats?.updatedAt;
    $('siUpdated').textContent = ua ? new Date(ua).toLocaleString('zh-CN') : '-';
}

async function queryBeadCount(saveId){
    try{
        var gameId = G('gameId');
        if(!gameId){ $('siBeadCount').textContent = '-'; return; }
        
        var r = await api('GET', '/games/' + gameId + '/chronicle/v2/timeline?saveId=' + saveId + '&limit=1');
        var count = r.data.data?.pagination?.total || r.data.data?.length || '-';
        $('siBeadCount').textContent = count;
    }catch(e){
        $('siBeadCount').textContent = '?';
    }
}

function formatPlayTime(seconds){
    if(!seconds) return '0分钟';
    var h = Math.floor(seconds / 3600);
    var m = Math.floor((seconds % 3600) / 60);
    if(h > 0) return h + '小时' + m + '分';
    return m + '分钟';
}

function toggleSaveInfoCard(){
    var body = $('saveInfoBody');
    var toggle = $('saveInfoToggle');
    if(body.style.display === 'none'){
        body.style.display = 'block';
        toggle.textContent = '▼';
    }else{
        body.style.display = 'none';
        toggle.textContent = '▶';
    }
}

function getCurrentSaveId(){
    var sid = G('saveId');
    if(!sid){
        log('warn', '未选择存档，无法执行需要存档隔离的操作');
        return null;
    }
    return sid;
}

async function onSaveSelect(){
    saveObservatoryConfig();
    var sid = G('saveId');
    if(!sid){
        // 选择"-- 选择存档 --"时，也执行清空
        await resetAllState();
        return;
    }
    
    // 第一步：清空旧世界状态
    await resetAllState();
    
    // 第二步：加载新世界数据
    await loadSaveInfo();
    await loadCharacterList();
    // 加载玩家自身卦象（与是否选择 NPC 角色无关）——2026-08-25 改：refreshYaoPanel 刷新当前页签（历史链等页签随存档切换同步）
    if(typeof refreshYaoPanel === 'function'){
        refreshYaoPanel();
    } else if(typeof refreshYao === 'function'){
        await refreshYao();
    }

    // 第三步：恢复过滤器子选择器（Task-2）
    var p = $('perspective').value;
    if(p === 'character'){
        await loadPerspectiveCharacters();
        if(window._pendingPerspectiveCharacterId){
            $('perspectiveCharacterId').value = window._pendingPerspectiveCharacterId;
            document.querySelectorAll('#charBtnGroup .filter-btn').forEach(function(btn){
                btn.classList.toggle('active', btn.dataset.id === window._pendingPerspectiveCharacterId);
            });
            delete window._pendingPerspectiveCharacterId;
        }
    } else if(p === 'object'){
        await loadPerspectiveObjects();
        if(window._pendingPerspectiveObjectId){
            $('perspectiveObjectId').value = window._pendingPerspectiveObjectId;
            document.querySelectorAll('#objectBtnGroup .filter-btn').forEach(function(btn){
                btn.classList.toggle('active', btn.dataset.id === window._pendingPerspectiveObjectId);
            });
            delete window._pendingPerspectiveObjectId;
        }
    } else if(p === 'scene'){
        await loadPerspectiveScenes();
        if(window._pendingPerspectiveSceneId){
            $('perspectiveSceneId').value = window._pendingPerspectiveSceneId;
            document.querySelectorAll('#scenePerspectiveBtnGroup .filter-btn').forEach(function(btn){
                btn.classList.toggle('active', btn.dataset.id === window._pendingPerspectiveSceneId);
            });
            delete window._pendingPerspectiveSceneId;
        }
    }

    log('success', '已切换到存档: ' + sid);
    
    // 自动加载珠子（修复：选择存档后前端不自动刷新珠串的问题）
    await refreshBeads();

    // 加载对话历史（修复：观测台聊天面板存档切换后空白的问题）
    if(typeof loadChatHistory === 'function'){
        await loadChatHistory();
    }

    // 自动预加载时间轴、角色群像、Prompt 预览（OBS-03）
    Promise.allSettled([
        loadTimeline(),
        loadCharacterRoster(),
        loadPromptPreview()
    ]).catch(function(){});
}

async function resetAllState(){
    // 1. 清空珠子数据与选中
    clearBeads();
    selectedBead = null;
    
    // 2. 清空右侧详情面板（安全方式：保留子元素结构，只清空内容）
    var jv = $('jsonViewer');
    if(jv) jv.textContent = '点击珠串中的任意珠子，查看完整 JSON 数据';
    var aa = $('auraAnalysis');
    if(aa) aa.innerHTML = '<div class="empty-state">选择一颗珠子查看象层分析</div>';
    var pp = $('promptPreview');
    if(pp) pp.textContent = '发送对话后将显示 Prompt 拼接结果';
    var av = $('artifactViewer');
    if(av) av.textContent = '暂无应物触发数据';
    var fv = $('funnelViewer');
    if(fv) fv.textContent = '点击"测试漏斗"按钮查看三层漏斗检索结果';
    // NOTE: embeddingViewer 不重置，Embedding 配置是全局的，与存档无关
    // loadEmbeddingConfig() 在初始化时异步加载一次即可
    var rv = $('rosterViewer');
    if(rv) rv.innerHTML = '<div class="empty-state">点击"👥 刷新角色"按钮加载角色群像</div>';
    var tv = $('timelineViewer');
    if(tv) tv.innerHTML = '<div class="empty-state">点击"📅 刷新时间轴"按钮加载（需先产生足够多的事件）</div>' +
        '<div style="margin-top:10px;"><button class="btn-sm" onclick="loadTimeline()" style="padding:6px 14px;font-size:12px;">📅 刷新时间轴</button></div>';
    var cv = $('condensationTreeViewer');
    if(cv) cv.innerHTML = '<div class="empty-state">选择一颗珠子后，点击此标签查看凝练链路</div>';
    // 重置 Tab 到默认（json）
    switchDetailTab('json');
    
    // 3. 清空对话
    clearChat();
    
    // 4. 清空日志（保留系统提示，清空运行日志）
    // 可选：完全清空或保留
    // clearLogs(); // 如需完全清空则取消注释
    
    // 5. 重置角色/场景/AI预设选择框
    $('characterId').innerHTML = '<option value="">-- 选择角色 --</option>';
    $('sceneId').innerHTML = '<option value="">-- 选择场景 --</option>';
    
    // 6. 重置游戏ID（如果当前无存档）
    var sid = G('saveId');
    if(!sid) $('gameId').value = '';
    
    log('info', '前端状态已重置');
}

async function loadCharacterList(){
    var sid = G('saveId');
    var gid = G('gameId');
    if(!sid && !gid){ log('warn', '请先选择存档'); return; }

    log('info', '加载角色列表...');
    try{
        var params = [];
        if(sid) params.push('saveId=' + sid);
        if(gid) params.push('gameId=' + gid);
        var r = await api('GET', '/characters?' + params.join('&'));
        if(r.data.success && r.data.data){
            var chars = r.data.data.characters || r.data.data || [];
            var sel = $('characterId');
            var currentVal = sel.value;
            sel.innerHTML = '<option value="">-- 选择角色 --</option>';
            chars.forEach(function(c){
                var opt = document.createElement('option');
                opt.value = c._id || c.id || c.characterId;
                opt.textContent = (c.name || '未命名') + ' [' + (opt.value).slice(-8) + ']';
                sel.appendChild(opt);
            });
            // 恢复之前的选择
            if(currentVal){
                sel.value = currentVal;
            }
            log('success', '已加载 ' + chars.length + ' 个角色');
        }else{
            log('warn', '无角色或加载失败: ' + (r.data.message || ''));
        }
    }catch(e){
        log('error', '加载角色列表失败: ' + e.message);
    }
}

async function openCharacterPicker(){
    var sid = G('saveId');
    var gid = G('gameId');
    if(!sid && !gid){ log('warn', '请先选择存档'); return; }

    $('charPickerModal').classList.add('active');
    $('charPickerSearch').value = '';

    // 如果已有角色数据，直接渲染；否则重新加载
    if(PICKER_CHARS.length === 0){
        log('info', '弹窗加载角色...');
        try{
            var params = [];
            if(sid) params.push('saveId=' + sid);
            if(gid) params.push('gameId=' + gid);
            var r = await api('GET', '/characters?' + params.join('&'));
            if(r.data.success && r.data.data){
                PICKER_CHARS = r.data.data.characters || r.data.data || [];
            }
        }catch(e){ log('error', '弹窗加载角色失败: ' + e.message); }
    }
    renderPickerGrid(PICKER_CHARS);
}

function closeCharacterPicker(){
    $('charPickerModal').classList.remove('active');
}

function renderPickerGrid(chars){
    var grid = $('charPickerGrid');
    if(!chars || chars.length === 0){
        grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;">暂无角色数据</div>';
        return;
    }
    grid.innerHTML = chars.map(function(c){
        var cid = c._id || c.id || c.characterId || '';
        var name = c.name || '未命名';
        var avatar = c.visual?.avatar ? '<img src="' + c.visual.avatar + '" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">' : name.charAt(0);
        var hex = (c.acquired && c.acquired.hexagram) ? c.acquired.hexagram.name || c.acquired.hexagram : '';
        return '<div class="picker-card" onclick="selectPickerCharacter(\'' + cid + '\', \'' + name.replace(/'/g, "\\'") + '\')">' +
            '<div class="picker-avatar">' + avatar + '</div>' +
            '<div class="picker-name">' + escapeHtml(name) + '</div>' +
            '<div class="picker-id">' + (hex ? hex + ' | ' : '') + cid.slice(-8) + '</div>' +
        '</div>';
    }).join('');
}

function filterPickerChars(){
    var kw = ($('charPickerSearch').value || '').toLowerCase();
    var filtered = PICKER_CHARS.filter(function(c){
        var name = (c.name || '').toLowerCase();
        var cid = (c._id || c.id || c.characterId || '').toLowerCase();
        return name.indexOf(kw) !== -1 || cid.indexOf(kw) !== -1;
    });
    renderPickerGrid(filtered);
}

function selectPickerCharacter(cid, name){
    var sel = $('characterId');
    // 如果下拉中还没有此选项，先添加
    var exists = Array.from(sel.options).some(function(o){ return o.value === cid; });
    if(!exists){
        var opt = document.createElement('option');
        opt.value = cid;
        opt.textContent = name + ' [' + cid.slice(-8) + ']';
        sel.appendChild(opt);
    }
    sel.value = cid;
    saveObservatoryConfig();
    closeCharacterPicker();
    log('success', '已选择角色: ' + name);
    // 刷新珠串和命盘
    refreshBeads();
    refreshYao();
}

async function loadScenes(gameId, currentScene){
    if(!gameId){ log('warn', '无游戏ID，无法加载场景'); return; }
    try{
        var r = await api('GET', '/games/' + gameId + '/scenes');
        if(r.data.success){
            var scenes = r.data.data || [];
            // 填充场景选择下拉
            var sel = $('sceneId');
            sel.innerHTML = '<option value="">-- 选择场景 --</option>';
            // 填充场景移动下拉
            var moveSel = $('moveTargetScene');
            if(moveSel) moveSel.innerHTML = '<option value="">-- 目标场景 --</option>';

            scenes.forEach(function(s){
                var sceneId = s.sceneId || s._id || '';
                // 优先使用 sceneName（中文名），其次取路径最后一级
                var parts = sceneId.split('/');
                var fallbackName = parts[parts.length - 1] || sceneId;
                var displayName = s.sceneName || s.name || fallbackName;

                var opt = document.createElement('option');
                opt.value = sceneId;
                opt.textContent = displayName + ' (' + sceneId + ')';
                sel.appendChild(opt);
                // 同步添加到移动目标场景
                if(moveSel){
                    var moveOpt = document.createElement('option');
                    moveOpt.value = sceneId;
                    moveOpt.textContent = displayName;
                    moveSel.appendChild(moveOpt);
                }
            });
            if(scenes.length > 0){
                // 如果有存档当前场景，自动选中
                if(currentScene){
                    sel.value = currentScene;
                    log('success', '已加载 ' + scenes.length + ' 个场景，自动选中当前场景');
                }else{
                    log('success', '已加载 ' + scenes.length + ' 个场景');
                }
            }else{
                log('warn', '该游戏暂无场景');
            }
        }else{
            log('warn', '加载场景失败: ' + (r.data.message || '未知错误'));
        }
    }catch(e){
        log('warn', '加载场景失败: ' + e.message);
    }
}

function escapeHtml(text){
    var div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function getAISettings(){
    var key = G('aiApiKey');
    var url = G('aiApiUrl');
    var model = G('aiModel');
    // 如果有选中的预设，使用预设参数
    var sel = $('aiPreset');
    var preset = null;
    if(sel.value !== '' && sel.value !== '__custom__' && _aiPresets[parseInt(sel.value)]){
        preset = _aiPresets[parseInt(sel.value)];
    }
    // 强制回退：如果隐藏字段为空，直接从 preset 对象读取（确保预设数据不被 localStorage 或 config 覆盖丢失）
    if(preset){
        if(!key || key.trim() === ''){ key = preset.apiKey || ''; }
        if(!url || url.trim() === ''){ url = preset.apiUrl || ''; }
        if(!model || model.trim() === ''){ model = preset.modelName || ''; }
    }
    return {
        apiKey: key,
        apiUrl: url || (preset ? preset.apiUrl : ''),
        model: model || (preset ? preset.modelName : ''),
        temperature: preset ? (preset.temperature || 0.7) : 0.7,
        maxTokens: preset ? (preset.maxTokens || 2000) : 2000,
        streaming: preset ? (preset.streaming !== false) : true
    };
}

function syntaxHighlightJson(obj){
    var json = JSON.stringify(obj, null, 2);
    return json
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/(".*?"):/g, '<span class="json-key">$1</span>:')
        .replace(/: (".*?")/g, ': <span class="json-string">$1</span>')
        .replace(/: (\d+\.?\d*)/g, ': <span class="json-number">$1</span>')
        .replace(/: (true|false|null)/g, ': <span class="json-bool">$1</span>');
}


/* ═══════════════════════════════════════════════════════════
   Phase A 新增：调度统计浮窗
   ═══════════════════════════════════════════════════════════ */

var _queueStatsTimer = null;
var _queueStatsCollapsed = false;

function toggleQueueStats() {
    _queueStatsCollapsed = !_queueStatsCollapsed;
    var float = $('queueStatsFloat');
    if (float) {
        float.classList.toggle('collapsed', _queueStatsCollapsed);
    }
    var toggle = document.querySelector('.qs-toggle');
    if (toggle) {
        toggle.textContent = _queueStatsCollapsed ? '▶' : '▼';
    }
}

async function loadQueueStats() {
    try {
        var r = await api('GET', '/stats/queue');
        if (r.data && r.data.success && r.data.data) {
            var d = r.data.data;
            var qs = d.queues || {};
            var stats = d.stats || {};
            $('qsHot').textContent = (qs.hot && qs.hot.length) || 0;
            $('qsWarm').textContent = (qs.warm && qs.warm.length) || 0;
            $('qsCold').textContent = (qs.cold && qs.cold.length) || 0;
            $('qsSkipped').textContent = stats.skippedBySignature || 0;
            var saved = stats.savedTokensEstimate || 0;
            $('qsSaved').textContent = saved > 1000 ? (saved / 1000).toFixed(1) + 'k' : saved;
        }
    } catch (e) {
        // 静默失败，不阻塞观测台
    }
}

function startQueueStatsPolling() {
    if (_queueStatsTimer) clearInterval(_queueStatsTimer);
    loadQueueStats();
    _queueStatsTimer = setInterval(loadQueueStats, 30000); // 30秒轮询
}

function stopQueueStatsPolling() {
    if (_queueStatsTimer) {
        clearInterval(_queueStatsTimer);
        _queueStatsTimer = null;
    }
}

// 页面加载完成后启动轮询
document.addEventListener('DOMContentLoaded', function() {
    startQueueStatsPolling();
});
