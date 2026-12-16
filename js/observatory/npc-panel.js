/**
 * NPC 位置/关系面板 — 观测台「🧝 NPC 位置/关系」页签交互逻辑
 *
 * 文件定位：js/observatory/npc-panel.js
 * 由 beads-yao.js 的 refreshYaoPanel() 在切换至 npc 页签时调用。
 *
 * 主要功能：
 *   1. 加载并渲染世界 NPC 分布（按场景分组）；
 *   2. 渲染「谁在等我」（玩家当前场景内的 NPC）；
 *   3. 点击场景卡片 → 查询该场景在场角色列表；
 *   4. 点击 NPC → 查询关系侧写卡 + 最近移动轨迹。
 *
 * 依赖：
 *   - core.js 提供 $(id), G(id), api(method, endpoint, body), getCurrentSaveId(), log(), escapeHtml()
 *   - beads-yao.js 提供 switchYaoTab/refreshYaoPanel 的页签框架
 */

/**
 * 面板内部状态
 * @property {string|null} selectedSceneId - 当前选中的场景 ID
 * @property {string|null} selectedCharacterId - 当前选中的角色 ID
 * @property {Object|null} distributionCache - 世界分布缓存
 * @property {string|null} saveId - 当前存档 ID 缓存
 */
window._npcPanelState = {
  selectedSceneId: null,
  selectedCharacterId: null,
  distributionCache: null,
  saveId: null
};

/**
 * 页签切换后由 beads-yao.js 调用，负责刷新 NPC 面板全部内容。
 */
async function refreshNpcPanel(){
  const sid = getCurrentSaveId();
  window._npcPanelState.saveId = sid;

  await Promise.all([
    loadNpcDistribution(),
    window._npcPanelState.selectedCharacterId
      ? loadRelationshipProfile(window._npcPanelState.selectedCharacterId)
      : Promise.resolve()
  ]);
}

/**
 * 从 /user/saves/:id 响应中统一提取 worldState。
 * 后端 UserSave 可能把 worldState 放在顶层，也可能嵌在 data 字段里。
 *
 * @param {Object} saveData - API 返回的存档对象
 * @returns {Object} worldState 对象，至少包含 { gameTime, currentLocation }
 */
function _extractWorldState(saveData){
  if(!saveData) return {};
  return saveData.worldState || (saveData.data && saveData.data.worldState) || {};
}

/**
 * 加载世界 NPC 分布并渲染：
 *   - 调用 GET /api/games/:gameId/world/locations
 *   - 渲染分布卡片
 *   - 渲染「谁在等我」
 */
async function loadNpcDistribution(){
  const sid = getCurrentSaveId();
  const gid = G('gameId');

  if(!sid || !gid){
    const container = $('npcDistributionList');
    if(container) container.innerHTML = '<div class="empty-state">请先选择存档</div>';
    return;
  }

  try{
    // 1. 先拿存档，获取当前游戏时间与玩家位置
    const saveR = await api('GET', '/user/saves/' + sid);
    const saveData = (saveR.data && saveR.data.success) ? saveR.data.data : {};
    const ws = _extractWorldState(saveData);
    const gt = ws.gameTime || { year: 1, month: 1, day: 1, hour: 0 };

    // 2. 请求世界分布
    const r = await api('GET', '/games/' + gid + '/world/locations?saveId=' + encodeURIComponent(sid)
      + '&year=' + (gt.year || 1)
      + '&month=' + (gt.month || 1)
      + '&day=' + (gt.day || 1)
      + '&hour=' + (gt.hour || 0));

    if(!r.data || !r.data.success){
      throw new Error((r.data && r.data.message) || '接口返回异常');
    }

    const { distribution } = r.data.data || {};
    window._npcPanelState.distributionCache = distribution || {};

    renderNpcDistribution(window._npcPanelState.distributionCache);
    renderWhoIsWaiting(window._npcPanelState.distributionCache, ws.currentLocation || '');
  }catch(e){
    log('error', '加载 NPC 分布失败: ' + e.message);
    const container = $('npcDistributionList');
    if(container) container.innerHTML = '<div class="empty-state">加载失败: ' + escapeHtml(e.message) + '</div>';
  }
}

/**
 * ★★T1 变卦层标注（2026-09-24 · `TD-20260924-T1`）：把「**她已转正**」这件事**看得见**。
 *
 * ── 是什么 ───────────────────────────────────────────────────────────────────
 *   日程读侧现在有**五层**（`会典86 §4.0`），其中 `source === 'current_hexagram'` 表示
 *   ★**当前本卦**（＝`元册33`「之卦转正，成为新的本卦」·「**变卦为迁**」）在生效 ——
 *   亦即"她**变成了什么样的人**这件事，已经落到她的日程上"，而不是"她今辰临时换个行动"。
 *   ⇒ 观测台此前只把 `source` 当**一个灰色小字**显示（`unknown`/`base`/`special`…）——
 *     而"迁"与"临时"在**观感上是同一行灰字**，看的人分不出差别。
 *
 * ── 三条纪律（★与 F3「未覆盖」标注同族）───────────────────────────────────────
 *   ① ★**只加标注，不改判定**：本函数**不参与**任何在场/位置/层序判定，只决定"要不要印一个徽记"；
 *   ② ★**只认一个值**：`current_hexagram`（别的 source 一律不印 ⇒ 不顺手给既有层加视觉语义）；
 *   ③ ★**注释写明"为什么"**（雷定音：注释必须写为什么，不能让人找不到原因）。
 *
 * @param {Object} c - 分布/在场条目 `{ source, ... }`
 * @returns {String} HTML 片段（无标注时为空串）
 */
function npcTransformBadge(c){
  if(!c || c.source !== 'current_hexagram') return '';
  return '<span class="npc-transform-badge" title="已转正：当前本卦在效（元册33『变卦为迁』）· source=current_hexagram">迁</span>';
}

/**
 * 渲染世界分布卡片网格
 *
 * @param {Object} distribution - { [sceneId]: { sceneName, characters: [...] } }
 */
function renderNpcDistribution(distribution){
  const container = $('npcDistributionList');
  if(!container) return;

  let html = '';
  let total = 0;
  const keys = Object.keys(distribution || {});

  keys.forEach(function(sceneId){
    const scene = distribution[sceneId];
    if(!scene || !Array.isArray(scene.characters)) return;
    total += scene.characters.length;

    const isActive = sceneId === window._npcPanelState.selectedSceneId;
    const maxConfidence = scene.characters.length > 0
      ? Math.max.apply(null, scene.characters.map(function(c){ return c.confidence || 0; }))
      : 0;

    html += '<div class="npc-scene-card ' + (isActive ? 'active' : '') + '" data-scene-id="' + escapeHtml(sceneId) + '" onclick="selectNpcScene(\'' + escapeHtml(sceneId).replace(/'/g, "\\'") + '\')">' +
      '<div class="npc-scene-name">' + escapeHtml(scene.sceneName || sceneId) + '</div>' +
      '<div class="npc-scene-chars">' + scene.characters.map(function(c){
        return '<span class="npc-char-pill" title="来源: ' + escapeHtml(c.source || 'unknown') + '">' + escapeHtml(c.name || '未命名') + '</span>' + npcTransformBadge(c);
      }).join('') + '</div>' +
      '<div class="npc-scene-meta">' + scene.characters.length + ' 人 · 最高置信 ' + maxConfidence.toFixed(1) + '</div>' +
    '</div>';
  });

  const countSpan = $('npcDistributionCount');
  if(countSpan) countSpan.textContent = '(' + total + ')';
  container.innerHTML = html || '<div class="empty-state">暂无 NPC 位置数据</div>';
}

/**
 * 渲染「谁在等我」：列出玩家当前场景内的 NPC。
 * MVP 仅做空间近似，未来可结合 relationshipModifiers / 「有约」标记增强。
 *
 * @param {Object} distribution - 世界分布
 * @param {string} playerLocation - 玩家当前场景 ID
 */
function renderWhoIsWaiting(distribution, playerLocation){
  const container = $('npcWhoIsWaiting');
  if(!container) return;

  if(!playerLocation || !distribution || !distribution[playerLocation]){
    container.innerHTML = '<div class="empty-state">当前位置无「等你」之人</div>';
    return;
  }

  const here = distribution[playerLocation].characters || [];
  if(here.length === 0){
    container.innerHTML = '<div class="empty-state">当前位置无 NPC</div>';
    return;
  }

  container.innerHTML = here.map(function(c){
    return '<div class="npc-waiting-item" onclick="selectNpcCharacter(\'' + escapeHtml(c.characterId || '').replace(/'/g, "\\'") + '\')">' +
      '<span class="npc-waiting-dot">🟢</span>' +
      '<span class="npc-waiting-name">' + escapeHtml(c.name || '未命名') + '</span>' + npcTransformBadge(c) +
      '<span class="npc-waiting-source">' + escapeHtml(c.source || 'unknown') + '</span>' +
    '</div>';
  }).join('');
}

/**
 * 点击场景卡片后调用：
 *   - 高亮当前场景
 *   - 调用 GET /api/scenes/:sceneId/characters 渲染在场角色
 *
 * @param {string} sceneId - 场景 ID
 */
async function selectNpcScene(sceneId){
  window._npcPanelState.selectedSceneId = sceneId;
  renderNpcDistribution(window._npcPanelState.distributionCache || {});

  const detailSection = $('npcSceneDetailSection');
  const detailContainer = $('npcSceneDetail');
  if(detailSection) detailSection.style.display = 'block';
  if(!detailContainer) return;

  const sid = getCurrentSaveId();
  const gid = G('gameId');
  if(!sid || !gid){
    detailContainer.innerHTML = '<div class="empty-state">请先选择存档</div>';
    return;
  }

  try{
    const saveR = await api('GET', '/user/saves/' + sid);
    const saveData = (saveR.data && saveR.data.success) ? saveR.data.data : {};
    const ws = _extractWorldState(saveData);
    const gt = ws.gameTime || { year: 1, month: 1, day: 1, hour: 0 };

    const r = await api('GET', '/scenes/' + encodeURIComponent(sceneId)
      + '/characters?gameId=' + encodeURIComponent(gid)
      + '&saveId=' + encodeURIComponent(sid)
      + '&year=' + (gt.year || 1)
      + '&month=' + (gt.month || 1)
      + '&day=' + (gt.day || 1)
      + '&hour=' + (gt.hour || 0));

    if(!r.data || !r.data.success){
      throw new Error((r.data && r.data.message) || '接口返回异常');
    }

    const chars = (r.data.data && r.data.data.characters) || [];
    detailContainer.innerHTML = chars.map(function(c){
      return '<div class="npc-scene-char" onclick="selectNpcCharacter(\'' + escapeHtml(c.characterId || '').replace(/'/g, "\\'") + '\')">' +
        '<span class="npc-scene-char-name">' + escapeHtml(c.characterName || c.name || '未命名') + '</span>' + npcTransformBadge(c) +
        '<span class="npc-scene-char-activity">' + escapeHtml(c.activity || '无活动') + '</span>' +
        '<span class="npc-scene-char-source">' + (c.interactable ? '可交互' : '不可交互') + ' · ' + escapeHtml(c.source || 'unknown') + '</span>' +
      '</div>';
    }).join('') || '<div class="empty-state">该场景当前无角色</div>';
  }catch(e){
    detailContainer.innerHTML = '<div class="empty-state">加载场景角色失败: ' + escapeHtml(e.message) + '</div>';
  }
}

/**
 * 点击 NPC 后调用：
 *   - 显示关系侧写卡与移动轨迹区
 *   - 并行请求关系侧写 + 移动轨迹
 *
 * @param {string} characterId - 角色 ID
 */
async function selectNpcCharacter(characterId){
  window._npcPanelState.selectedCharacterId = characterId;

  const relSection = $('npcRelationshipCardSection');
  const trailSection = $('npcTrailSection');
  if(relSection) relSection.style.display = 'block';
  if(trailSection) trailSection.style.display = 'block';

  await Promise.all([
    loadRelationshipProfile(characterId),
    loadNpcMovementTrail(characterId)
  ]);
}

/**
 * 请求并渲染单个 NPC 的关系侧写卡
 *
 * @param {string} characterId - 角色 ID
 */
async function loadRelationshipProfile(characterId){
  const container = $('npcRelationshipCard');
  if(!container) return;

  const sid = getCurrentSaveId();
  if(!sid){
    container.innerHTML = '<div class="empty-state">请先选择存档</div>';
    return;
  }

  try{
    const r = await api('GET', '/characters/' + encodeURIComponent(characterId)
      + '/relationship-profile?saveId=' + encodeURIComponent(sid));

    if(!r.data || !r.data.success){
      throw new Error((r.data && r.data.message) || '接口返回异常');
    }

    renderRelationshipCard(r.data.data);
  }catch(e){
    container.innerHTML = '<div class="empty-state">加载关系侧写失败: ' + escapeHtml(e.message) + '</div>';
  }
}

/**
 * 渲染关系侧写卡
 *
 * @param {Object} data - /relationship-profile 返回的数据
 */
function renderRelationshipCard(data){
  const container = $('npcRelationshipCard');
  if(!container || !data) return;

  const proximity = data.proximity || { value: 'distant', label: '相隔甚远', icon: '⚪' };
  const resonance = data.resonance || null;
  const flags = Array.isArray(data.relationshipFlags) ? data.relationshipFlags : [];
  const beads = Array.isArray(data.recentSharedBeads) ? data.recentSharedBeads : [];

  let html = '<div class="npc-relationship-card">';

  // 头部：名字 + 势力
  html += '<div class="npc-relationship-header">' +
    '<div class="npc-relationship-name">' + escapeHtml(data.name || '未命名') + '</div>' +
    (data.faction ? '<div class="npc-relationship-faction">' + escapeHtml(data.faction) + '</div>' : '') +
  '</div>';

  // 空间共位
  html += '<div class="npc-relationship-row">' +
    '<span class="npc-relationship-label">空间共位</span>' +
    '<span class="npc-proximity proximity-' + escapeHtml(proximity.value) + '">' +
      (proximity.icon || '') + ' ' + escapeHtml(proximity.label) +
    '</span>' +
  '</div>';

  // 缘相
  if(resonance){
    html += '<div class="npc-relationship-row">' +
      '<span class="npc-relationship-label">缘相</span>' +
      '<span class="npc-resonance resonance-' + escapeHtml(resonance.level) + '">' +
        escapeHtml(resonance.hexagramName || '--') + ' · ' + escapeHtml(resonance.level) +
      '</span>' +
    '</div>';
    if(resonance.constraint){
      html += '<div class="npc-relationship-constraint">' + escapeHtml(resonance.constraint) + '</div>';
    }
  }

  // 关系标签云
  html += '<div class="npc-relationship-row" style="align-items:flex-start;">' +
    '<span class="npc-relationship-label">关系标记</span>' +
    '<div class="npc-flag-cloud">' + (flags.length > 0
      ? flags.map(function(f){
          return '<span class="npc-flag-tag" title="' + escapeHtml(f.summary || '') + '">' +
            escapeHtml(f.name || '') + (f.count > 1 ? ' ×' + f.count : '') +
          '</span>';
        }).join('')
      : '<span class="npc-empty-inline">暂无标记</span>') +
    '</div>' +
  '</div>';

  // 最近共历珠子
  html += '<div class="npc-relationship-row" style="align-items:flex-start;margin-top:8px;">' +
    '<span class="npc-relationship-label">最近共历</span>' +
    '<div class="npc-bead-list">' + (beads.length > 0
      ? beads.map(function(b){
          const timeStr = b.createdAt ? new Date(b.createdAt).toLocaleString() : '--';
          return '<div class="npc-bead-item" title="' + escapeHtml(timeStr) + '">' +
            '<span class="npc-bead-type">' + escapeHtml(b.eventType || 'bead') + '</span>' +
            '<span class="npc-bead-summary">' + escapeHtml(b.summary || '无摘要') + '</span>' +
          '</div>';
        }).join('')
      : '<span class="npc-empty-inline">暂无共历珠子</span>') +
    '</div>' +
  '</div>';

  html += '</div>';
  container.innerHTML = html;
}

/**
 * 请求并渲染 NPC 最近移动轨迹
 *
 * @param {string} characterId - 角色 ID
 */
async function loadNpcMovementTrail(characterId){
  const container = $('npcMovementTrail');
  if(!container) return;

  const sid = getCurrentSaveId();
  const gid = G('gameId');
  if(!sid || !gid){
    container.innerHTML = '<div class="empty-state">请先选择存档</div>';
    return;
  }

  try{
    const r = await api('GET', '/games/' + gid + '/chronicle/v2/beads?saveId=' + encodeURIComponent(sid)
      + '&eventType=move&ownerId=' + encodeURIComponent(characterId) + '&limit=5');

    if(!r.data || !r.data.success){
      throw new Error((r.data && r.data.message) || '接口返回异常');
    }

    const beads = (r.data.data && r.data.data.beads) || [];
    if(beads.length === 0){
      container.innerHTML = '<div class="empty-state">暂无移动轨迹</div>';
      return;
    }

    container.innerHTML = beads.map(function(b){
      const fromScene = b.npcMovementMeta?.lastLocation || '未知';
      const toScene = b.spacetime?.sceneId || '未知';
      const timeStr = b.createdAt ? new Date(b.createdAt).toLocaleString() : '--';
      return '<div class="npc-trail-item">' +
        '<div class="npc-trail-time">' + escapeHtml(timeStr) + '</div>' +
        '<div class="npc-trail-route">' + escapeHtml(_shortSceneName(fromScene)) + ' → ' + escapeHtml(_shortSceneName(toScene)) + '</div>' +
        '<div class="npc-trail-reason">原因: ' + escapeHtml(b.npcMovementMeta?.reason || '未知') + '</div>' +
        '<div class="npc-trail-summary">' + escapeHtml(b.summary || '') + '</div>' +
      '</div>';
    }).join('');
  }catch(e){
    container.innerHTML = '<div class="empty-state">加载轨迹失败: ' + escapeHtml(e.message) + '</div>';
  }
}

/**
 * 把场景路径缩短为最后一级，便于展示。
 * 例如 "dahuang/jiuqiu/yunyingcun" → "yunyingcun"
 *
 * @param {string} sceneId
 * @returns {string}
 */
function _shortSceneName(sceneId){
  if(!sceneId) return '未知';
  return String(sceneId).split('/').pop() || sceneId;
}
