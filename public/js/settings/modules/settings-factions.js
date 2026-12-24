/**
 * Settings Factions Module — 势力管理面板（坤·势力）
 * TD-FACTION-P1（2026-08-19，MASTER-20260819-FACTION 总纲雷定音）
 *
 * 哲学锚：水地比·六二 比之自内——玩家在 settings 中自建势力、自选首领，亲附由内起。
 *
 * 铁律（边界暗卫）：
 * - 面板只读写不越权：CRUD 全走 /api/factions（P0 路由）
 * - 首领变更单一入口：PUT /:id/leader（ensureSingleLeader）；禁止在编辑接口带 leaderId
 * - 散修显式：「未入势力=散修」说明常驻；卦象空显「待定」非空串（消费暗卫）
 */
(function (global) {
    'use strict';

    // ========== 工具 ==========
    function _fcGameId() {
        if (global.gameId) return global.gameId;
        const params = new URLSearchParams(global.location.search);
        return params.get('id') || params.get('gameId') || '';
    }
    function _fcEsc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    const FC_TYPES = ['国家', '宗门', '城市', '帮派'];
    const FC_TREND = { rising: '📈 兴', stable: '➖ 稳', declining: '📉 衰' };

    let _fcList = [];        // 势力列表缓存
    let _fcChars = [];       // 角色列表缓存（首领下拉）
    let _fcScenes = [];      // 场景列表缓存（总坛下拉）
    // ★TD-20261212-FRONTEND-ROSTERUI-V2（A1·存档列表缓存·工程既有能力 GET /api/user/saves）
    let _fcSaves = [];           // 存档列表 [{id,name}]（取不到 ⇒ 空 ⇒ 面板降级为只看模板正源）
    let _fcRosterViewSave = '__template__';   // 名册面板当前查看的档（默认模板正源·A1）
    let _fcRosterEditEntryId = null;          // ★名册行修订态：null=记新行；非空=改既有模板行的内容/时间
    let _fcRosterTplRows = [];                // 模板正源行缓存（供 ✎ 修订回填表单）
    let _fcEditing = null;   // 正在编辑的势力 id（null=新建）

    // ========== API（面板只读写不越权） ==========
    const fcApi = {
        list: () => global.API.get('/factions', { gameId: _fcGameId() }),
        create: (data) => global.API.post('/factions', { ...data, gameId: _fcGameId() }),
        update: (id, data) => global.API.put(`/factions/${encodeURIComponent(id)}`, data),
        remove: (id) => global.API.delete(`/factions/${encodeURIComponent(id)}`),
        // ★TD-20261222-ROSTER-LEADER-TIME：可带名册变更时间；省略=后端取主干历起点（不再回退1年）。
        setLeader: (id, characterId, rosterSpacetime) => global.API.put(`/factions/${encodeURIComponent(id)}/leader`,
            rosterSpacetime ? { leaderId: characterId, rosterSpacetime } : { leaderId: characterId }),
        listChars: () => global.API.get('/characters', { gameId: _fcGameId() }),
        listScenes: () => global.API.get(`/games/${encodeURIComponent(_fcGameId())}/scenes`),
        // ★TD-INTELSPREAD-F4（名册面板·雷 2026-11-23 批准乙案）：名册读/写两路（走名册写口·形状内建）
        rosterList: (id, saveId) => global.API.get(`/factions/${encodeURIComponent(id)}/roster`, saveId ? { saveId } : {}),
        rosterRecord: (id, data) => global.API.post(`/factions/${encodeURIComponent(id)}/roster`, data),
        // ★名册专用修订（内容/轻标注/时间；模板原件改后后端按 materializedFrom 同步副本）。
        rosterUpdate: (id, entryId, data) => global.API.put(`/factions/${encodeURIComponent(id)}/roster/${encodeURIComponent(entryId)}`, data),
        // ★作者勘误：删除模板名册行（连同其基线副本；档内分叉保留并解锚）。
        rosterDelete: (id, entryId) => global.API.delete(`/factions/${encodeURIComponent(id)}/roster/${encodeURIComponent(entryId)}`),
        // ★手动「填入」：不带 saveId=全部未软删有效存档；带 saveId=只填所选档（沿用基线守卫，不覆盖档内分叉）。
        rosterSyncTemplate: (id, saveId) => global.API.post(`/factions/${encodeURIComponent(id)}/roster/sync`, saveId ? { saveId } : {}),
        listPlayerChars: () => global.API.get('/user-characters'),
        // ★TD-20261212-FRONTEND-ROSTERUI-V2（A1）：存档列表（**既有端点·不新造接口**）——
        //   成法照潜龙编辑器顶部档位选择器（public/js/qianlong-editor/api.js:255 loadSaves）
        listSaves: () => global.API.get('/user/saves', { gameId: _fcGameId(), limit: 100 })
    };

    // ★TD-20261222-ROSTER-LEADER-TIME：面板时间输入唯一归一（年必填才发；全空=让后端取主干历起点）。
    function _fcReadRosterSpacetime(prefix) {
        const yRaw = (document.getElementById(prefix + 'Year')?.value || '').trim();
        const mRaw = (document.getElementById(prefix + 'Month')?.value || '').trim();
        const dRaw = (document.getElementById(prefix + 'Day')?.value || '').trim();
        if (!yRaw) {
            if (mRaw || dRaw) return { ok: false, msg: '填月/日时须同时填年（全空=使用本书主干历起点）' };
            return { ok: true, value: null };
        }
        const y = Number(yRaw);
        if (!Number.isInteger(y) || y <= 0) return { ok: false, msg: '年须为正整数' };
        const sp = { year: y };
        if (mRaw) { const m = Number(mRaw); if (!Number.isInteger(m) || m < 1 || m > 12) return { ok: false, msg: '月须为 1–12' }; sp.month = m; }
        if (dRaw) {
            if (!mRaw) return { ok: false, msg: '填日时须同时填月（大荒历 12 月 × 30 日）' };
            const d = Number(dRaw);
            if (!Number.isInteger(d) || d < 1 || d > 30) return { ok: false, msg: '日须为 1–30' };
            sp.day = d;
        }
        return { ok: true, value: sp };
    }

    // ========== 渲染 ==========
    function _fcRenderList() {
        const box = document.getElementById('factionsPanelContainer');
        if (!box) return;
        if (!_fcList.length) {
            box.innerHTML = '<div class="empty-state" style="padding:40px;text-align:center;"><div style="font-size:48px;">☷</div><p>暂无势力——点击「+ 新建势力」立宗，未入势力的角色为散修。</p></div>';
            return;
        }
        const rows = _fcList.map(f => `
            <tr>
                <td><strong>${_fcEsc(f.name)}</strong></td>
                <td>${_fcEsc(f.factionType || '—')}</td>
                <td>${f.leaderName ? _fcEsc(f.leaderName) : '<span style="color:#888;">（待定）</span>'}</td>
                <td>${f.memberCount}</td>
                <td>${f.hexagram ? _fcEsc(f.hexagram) : '<span style="color:#888;">待定</span>'}</td>
                <td>${FC_TREND[f.dynamics?.trend] || '➖ 稳'}</td>
                <td>${_fcTerritoryCell(f)}</td>
                <td>
                    <button class="btn btn-sm btn-secondary" data-action="fcEdit" data-fid="${_fcEsc(f._id)}">✏️ 编辑</button>
                    <button class="btn btn-sm btn-secondary" data-action="fcLeader" data-fid="${_fcEsc(f._id)}">👑 首领</button>
                    <button class="btn btn-sm btn-danger" data-action="fcDelete" data-fid="${_fcEsc(f._id)}" data-name="${_fcEsc(f.name)}">🗑️ 解散</button>
                    ${f.isRogueCollective ? '' : `<button class="btn btn-sm btn-secondary" data-action="fcQianlong" data-fid="${_fcEsc(f._id)}" title="潜龙珠：当前存档的势力珠串（档内可编；各档数据按 saveId 隔离）">🐉 潜龙珠·当前档</button>`}
                    ${f.isRogueCollective ? '' : `<button class="btn btn-sm btn-secondary" data-action="fcQianlongTpl" data-fid="${_fcEsc(f._id)}" title="正源：书级模板正源 __template__（跨档共享的骨架与过去史；写这里不等于改某个具体档）">📜 正源·模板</button>`}
                    ${f.isRogueCollective ? '' : `<button class="btn btn-sm btn-secondary" data-action="fcRoster" data-fid="${_fcEsc(f._id)}" data-name="${_fcEsc(f.name)}" title="名册（TD-INTELSPREAD-F4）——势力的在册案卷：谁带来的/来自哪里/职位或大变更（入册→变更→离册·名册成时间线）">📋 名册</button>`}
                </td>
            </tr>`).join('');
        box.innerHTML = `
            <div class="card"><div class="card-body">
            <table class="table" style="width:100%;">
                <thead><tr><th>名称</th><th>类型</th><th>首领</th><th>成员数</th><th>卦象</th><th>态势</th><th>辖境</th><th>操作</th></tr></thead>
                <tbody>${rows}</tbody>
            </table></div></div>
            <div id="fcFormHost"></div>`;
    }

    function _fcCharOptions(selectedId) {
        const opts = ['<option value="">（暂不指定 / 待定）</option>'];
        for (const c of _fcChars) {
            const sel = String(selectedId || '') === String(c._id) ? ' selected' : '';
            opts.push(`<option value="${_fcEsc(c._id)}"${sel}>${_fcEsc(c.name)}</option>`);
        }
        return opts.join('');
    }

    function _fcSceneOptions(selectedId) {
        const opts = ['<option value="">（未指定）</option>'];
        for (const s of _fcScenes) {
            const sid = s.sceneId || s._id;
            const sel = String(selectedId || '') === String(sid) ? ' selected' : '';
            opts.push(`<option value="${_fcEsc(sid)}"${sel}>${_fcEsc(s.name || sid)}</option>`);
        }
        return opts.join('');
    }

    // W-B-1 U5：辖境只读回显（U6 纪律：只展示不编辑，不开第二写口）
    // 数据源：fcApi.list() 响应自带 f.territory（factions.js:44）；场景名本地映射 _fcScenes（:86 同源取 s.sceneId || s._id）
    function _fcSceneNameOf(sceneId) {
        const s = _fcScenes.find(x => (x.sceneId || x._id) === sceneId);
        return s ? (s.name || s.sceneId || sceneId) : sceneId;
    }
    function _fcTerritoryCell(f) {
        const nodes = (f.territory && f.territory.nodes) || [];
        const count = nodes.length;
        if (!count) return '<span style="color:#888;">无</span>';
        const names = nodes.map(n => _fcEsc(_fcSceneNameOf(n.sceneId))).join('、');
        const root = (f.territory && f.territory.root) || '';
        const rootTip = root ? `<div style="font-size:11px;color:#888;">☀ 总部：${_fcEsc(_fcSceneNameOf(root))}</div>` : '';
        return `<span title="${names}">${count} 处</span><div style="font-size:11px;color:var(--text-secondary);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${names}</div>${rootTip}`;
    }

    function _fcRenderForm(f) {
        const host = document.getElementById('fcFormHost');
        if (!host) return;
        _fcEditing = f ? f._id : null;
        host.innerHTML = `
            <div class="card" style="margin-top:12px;"><div class="card-body">
                <h3 class="card-title">${f ? '编辑势力' : '新建势力'}</h3>
                <div class="form-group"><label class="form-label">名称 *</label>
                    <input type="text" class="form-input" id="fcName" value="${_fcEsc(f?.name || '')}"></div>
                <div class="form-group"><label class="form-label">类型</label>
                    <select class="form-input" id="fcType">
                        <option value="">（未指定）</option>
                        ${FC_TYPES.map(t => `<option${f?.factionType === t ? ' selected' : ''}>${t}</option>`).join('')}
                    </select></div>
                <div class="form-group"><label class="form-label">描述</label>
                    <textarea class="form-input" id="fcDesc" rows="2">${_fcEsc(f?.desc || '')}</textarea></div>
                <div class="form-group"><label class="form-label">势力色（地图边框自定义色）</label>
                    <div style="display:flex;align-items:center;gap:10px;">
                        <input type="color" id="fcColor" value="${/^#[0-9a-fA-F]{6}$/.test(f?.color || '') ? f.color : '#26de81'}" style="width:48px;height:32px;padding:2px;border-radius:6px;cursor:pointer;">
                        <label style="display:flex;align-items:center;gap:4px;font-size:12px;color:var(--text-secondary);cursor:pointer;">
                            <input type="checkbox" id="fcColorOn" ${f?.color ? 'checked' : ''}> 使用自定义色（取消勾选=清除·地图回散列自动色）
                        </label>
                    </div></div>
                <div class="form-group"><label class="form-label">总坛（场景，可空）</label>
                    <select class="form-input" id="fcHeadquarters">${_fcSceneOptions(f?.headquarters || '')}</select></div>
                <div class="form-group"><label class="form-label">立宗时刻（大荒历——势力潜龙珠框架起点·可空）</label>
                    <div style="display:flex;gap:6px;align-items:center;">
                        <input type="number" class="form-input" id="fcFoundingYear" placeholder="绝对年·如 1269800" style="width:150px;" value="${f?.foundingTime?.year ?? ''}">
                        <span style="font-size:12px;color:var(--text-secondary);">年</span>
                        <input type="number" class="form-input" id="fcFoundingMonth" min="1" max="12" placeholder="月" style="width:64px;" value="${f?.foundingTime?.month ?? ''}">
                        <input type="number" class="form-input" id="fcFoundingDay" min="1" max="30" placeholder="日" style="width:64px;" value="${f?.foundingTime?.day ?? ''}">
                    </div>
                    <p class="form-hint" style="font-size:11px;color:#888;margin-top:4px;">留空=暂无立宗锚（潜龙珠框架零产·合法终态）——有了定位，才知道这个势力在游戏历法时空中的位置</p></div>
                <div class="form-group"><label class="form-label">势力关系（relationalFlags·开放多维标签·从经历凝练/可编辑）</label>
                    <div id="fcRelations">${_fcRelRows(f?.relationalFlags || [])}</div>
                    <button type="button" class="btn btn-secondary btn-sm" onclick="_fcRelAdd()" style="margin-top:6px;">＋ 添加关系</button>
                    <p class="form-hint" style="font-size:11px;color:#888;margin-top:4px;">如：支配/归属/庇护→大荒神朝│敌对(约束碍于大荒神朝)│职能[收税,法律]…（relationalFlags·用名非ID）</p></div>
                <div class="form-group"><label class="form-label">势力谱系·称号（memberRoles·身份层·宗主/长老/内门/外门弟子）</label>
                    <div id="fcRoles">${_fcRoleRows(f?.memberRoles || [])}</div>
                    <button type="button" class="btn btn-secondary btn-sm" onclick="_fcRoleAdd()" style="margin-top:6px;">＋ 添加称号</button>
                    <p class="form-hint" style="font-size:11px;color:#888;margin-top:4px;">称号=势力作用域谱系节点（与潜龙珠关系互补·身份层组织坐标·用名非ID）·rank 对齐角色晋升链(leader/elder/core_disciple/member)·同级内地位差写角色描述</p></div>
                ${!f ? `<div class="form-group"><label class="form-label">首领（可空，创建后再设）</label>
                    <select class="form-input" id="fcLeader">${_fcCharOptions('')}</select></div>` : ''}
                <div style="margin-top:10px;display:flex;gap:8px;">
                    <button class="btn btn-success" data-action="fcSave">💾 保存</button>
                    <button class="btn btn-secondary" data-action="fcCancel">取消</button>
                </div>
                <p class="form-hint" id="fcFormMsg" style="color:#e07070;"></p>
            </div></div>`;
        _fcRoleRenumber();   // TD-FACTIONREL-RANK：谱系序展示（1..n·上行最尊）
    }

    function _fcRenderLeaderPicker(f) {
        const host = document.getElementById('fcFormHost');
        if (!host) return;
        _fcEditing = f._id;
        host.innerHTML = `
            <div class="card" style="margin-top:12px;"><div class="card-body">
                <h3 class="card-title">👑 设置首领 —— ${_fcEsc(f.name)}</h3>
                <p class="form-hint">当前首领：${f.leaderName ? _fcEsc(f.leaderName) : '（待定）'} ｜ 势力卦象：${f.hexagram ? _fcEsc(f.hexagram) : '待定'}（=首领本命卦，首领变更后自动重算）</p>
                <div class="form-group"><label class="form-label">新首领</label>
                    <select class="form-input" id="fcLeaderPick">${_fcCharOptions(f.leaderId)}</select></div>
                <div class="form-group"><label class="form-label">名册变更时间（可选；留空=本书主干历起点，不再落1年1月1日）</label>
                    <div style="display:flex;gap:8px;align-items:center;">
                        <input class="form-input" id="fcLeaderRosterYear" type="number" min="1" step="1" placeholder="年（留空=历法起点）" style="width:180px;">
                        <input class="form-input" id="fcLeaderRosterMonth" type="number" min="1" max="12" step="1" placeholder="月(可空)" style="width:110px;">
                        <input class="form-input" id="fcLeaderRosterDay" type="number" min="1" max="30" step="1" placeholder="日(可空)" style="width:110px;">
                    </div>
                    <p class="form-hint" style="font-size:11px;color:#8a94a8;">首领变更会自动记一条名册档案到模板正源；填了年才用你给的时间，层标「第N世」由后端按势力立宗年重算。</p>
                </div>
                <div style="margin-top:10px;display:flex;gap:8px;">
                    <button class="btn btn-success" data-action="fcLeaderSave" data-fid="${_fcEsc(f._id)}">💾 确认变更</button>
                    <button class="btn btn-secondary" data-action="fcCancel">取消</button>
                </div>
                <p class="form-hint" id="fcFormMsg" style="color:#e07070;"></p>
            </div></div>`;
    }

    function _fcMsg(text) {
        const el = document.getElementById('fcFormMsg');
        if (el) el.textContent = text || '';
    }

    // ========== 势力关系（relationalFlags）编辑 ==========
    // TD-20260908-FACTIONREL（S3·开放多维标签·用名非ID·只增不删）
    function _fcRelRow(rel) {
        rel = rel || {};   // 修复：参数 rel 与 const rel 重复声明（SyntaxError·曾致整个面板解析失败）
        const tname = _fcNameOf(rel.targetFactionId);
        return `<div class="fc-rel-row" style="display:flex;align-items:center;gap:6px;margin:3px 0;flex-wrap:wrap;">
            <select class="form-input" style="width:150px;" data-fc-rel="target"><option value="">（目标势力）</option>${(_fcList||[]).map(f=>`<option value="${_fcEsc(f._id)}" ${f._id===rel.targetFactionId?'selected':''}>${_fcEsc(f.name)}</option>`).join('')}</select>
            <input class="form-input" style="width:180px;" data-fc-rel="type" placeholder="关系类型(支配/敌对/职能[收税,法律]…)" value="${_fcEsc(rel.relationType||'')}">
            <input class="form-input" style="width:70px;" data-fc-rel="strength" type="number" min="0" max="1" step="0.1" placeholder="强度" value="${rel.strength!=null?rel.strength:''}">
            <input class="form-input" style="width:180px;" data-fc-rel="constraints" placeholder="制约(如 碍于[大荒神朝])" value="${_fcEsc((rel.constraints||[]).join(',') )}">
            <button type="button" class="btn btn-danger btn-sm" onclick="this.parentNode.remove()">✕</button>
        </div>`;
    }
    function _fcRelRows(rels) {
        return (rels || []).map(r => _fcRelRow(r)).join('') || '<div style="color:#888;font-size:12px;">（暂无势力关系·点「添加关系」）</div>';
    }
    function _fcRelAdd() {
        const host = document.getElementById('fcRelations');
        if (host) host.insertAdjacentHTML('beforeend', _fcRelRow({}));
    }
    function _fcRelCollect() {
        const host = document.getElementById('fcRelations');
        if (!host) return [];
        const rows = Array.from(host.querySelectorAll('.fc-rel-row'));
        return rows.map(row => {
            const get = k => row.querySelector(`[data-fc-rel="${k}"]`)?.value?.trim() || '';
            const tf = get('target');
            const type = get('type');
            if (!tf || !type) return null;
            const constraints = get('constraints').split(/[,，、]/).map(s=>s.trim()).filter(Boolean);
            return { targetFactionId: tf, relationType: type, strength: parseFloat(get('strength')||'0')||0, constraints, origin: 'manual' };
        }).filter(Boolean);
    }
    function _fcNameOf(id) {
        const f = (_fcList||[]).find(x=>x._id===id);
        return f ? f.name : (id ? String(id).slice(-6) : '');
    }

    // ========== 势力谱系·称号（memberRoles·TD-FACTIONREL-RANK） ==========
    // ★尊卑序 = 数组顺序（上行最尊·下行最卑）——零固定 enum（雷 2026-09-10 修正）
    function _fcRoleRow(r) {
        r = r || {};
        return `<div class="fc-role-row" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:6px;">
            <span class="fc-role-seq" style="min-width:22px;font-size:11px;color:#888;text-align:right;">·</span>
            <input class="form-input" style="width:110px;" data-fc-role="name" placeholder="称号名(宗主/内门弟子)" value="${_fcEsc(r.name||'')}">
            <input class="form-input" style="width:230px;" data-fc-role="meaning" placeholder="特殊意义(太上长老=隐居但威信大)" value="${_fcEsc(r.meaning||'')}">
            <input class="form-input" style="width:80px;" data-fc-role="ordinal" placeholder="任次" value="${_fcEsc(r.ordinal||'')}">
            <button type="button" class="btn btn-sm btn-secondary" title="上移(更尊)" onclick="_fcRoleMove(this,-1)">↑</button>
            <button type="button" class="btn btn-sm btn-secondary" title="下移(更卑)" onclick="_fcRoleMove(this,1)">↓</button>
            <button type="button" class="btn btn-sm btn-danger" onclick="this.closest('.fc-role-row').remove();_fcRoleRenumber()">✕</button>
        </div>`;
    }
    function _fcRoleRows(roles) {
        const html = (roles||[]).map(r => _fcRoleRow(r)).join('');
        if (!html) return '<div style="color:#888;font-size:12px;">（暂无谱系称号·点「添加称号」·**上行最尊·下行最卑**）</div>';
        return html;
    }
    function _fcRoleAdd() {
        const host = document.getElementById('fcRoles');
        if (host) {
            // 空态提示行先清掉
            const tip = host.querySelector('div[style*="暂无谱系称号"]');
            if (tip) tip.remove();
            host.insertAdjacentHTML('beforeend', _fcRoleRow({}));
            _fcRoleRenumber();
        }
    }
    /** 上移/下移（尊卑序 = 数组顺序） */
    function _fcRoleMove(btn, dir) {
        const row = btn.closest('.fc-role-row');
        if (!row) return;
        const sib = dir < 0 ? row.previousElementSibling : row.nextElementSibling;
        if (sib && sib.classList.contains('fc-role-row')) {
            if (dir < 0) row.parentNode.insertBefore(row, sib);
            else row.parentNode.insertBefore(sib, row);
            _fcRoleRenumber();
        }
    }
    /** 重编序（展示 1..n·最尊在上） */
    function _fcRoleRenumber() {
        const host = document.getElementById('fcRoles');
        if (!host) return;
        const rows = Array.from(host.querySelectorAll('.fc-role-row'));
        rows.forEach((row, i) => {
            const seq = row.querySelector('.fc-role-seq');
            if (seq) seq.textContent = (i + 1) + '.';
        });
    }
    function _fcRoleCollect() {
        const host = document.getElementById('fcRoles');
        if (!host) return [];
        const rows = Array.from(host.querySelectorAll('.fc-role-row'));
        // 数组顺序即尊卑序（不存 rank——AI 看称号名即懂）
        return rows.map(row => {
            const get = k => row.querySelector(`[data-fc-role="${k}"]`)?.value?.trim() || '';
            const name = get('name');
            if (!name) return null;
            return { name, meaning: get('meaning'), ordinal: get('ordinal'), scopeNote: '' };
        }).filter(Boolean);
    }

    // ========== 数据流 ==========
    async function fcReload() {
        const box = document.getElementById('factionsPanelContainer');
        if (!box) return;
        try {
            const [fr, cr, sr] = await Promise.all([
                fcApi.list(),
                _fcChars.length ? Promise.resolve(null) : fcApi.listChars(),
                _fcScenes.length ? Promise.resolve(null) : fcApi.listScenes()
            ]);
            _fcList = (fr && (fr.data || fr)) || [];
            if (cr) _fcChars = (cr && (cr.data || cr)) || [];
            if (sr) _fcScenes = (sr && (sr.data || sr)) || [];
        } catch (e) {
            box.innerHTML = `<div class="empty-state" style="padding:40px;text-align:center;"><p style="color:#e07070;">势力列表加载失败：${_fcEsc(e.message)}</p></div>`;
            return;
        }
        _fcRenderList();
    }

    async function fcSave() {
        const name = document.getElementById('fcName')?.value.trim();
        if (!name) { _fcMsg('名称必填'); return; }
        const payload = {
            name,
            factionType: document.getElementById('fcType')?.value || '',
            desc: document.getElementById('fcDesc')?.value || '',
            headquarters: document.getElementById('fcHeadquarters')?.value || ''
        };
        // HJVP2.1 X2（W-C-1.5）：势力自定义色——勾选才写 hex6（色值校验），未勾选/脏值传 ''（后端语义=清除回散列）
        const fcColorOn = document.getElementById('fcColorOn')?.checked;
        const fcColorVal = (document.getElementById('fcColor')?.value || '').trim();
        payload.color = (fcColorOn && /^#[0-9a-fA-F]{6}$/.test(fcColorVal)) ? fcColorVal : '';
        // TD-20260908-FACTIONREL（势力关系）：收集 relationalFlags·用名非ID·open标签·PUT 提交
        try {
            const rels = _fcRelCollect();
            if (Array.isArray(rels)) payload.relationalFlags = rels;
        } catch (_) { /* 关系收集失败降级（不影响主保存） */ }
        // TD-FACTIONREL-TL1（势力潜龙珠·立宗时刻）：年为必填项（填了才成锚）；空=清除（null）
        const fYear = (document.getElementById('fcFoundingYear')?.value || '').trim();
        if (fYear) {
            const y = Number(fYear);
            if (!Number.isFinite(y) || y <= 0) { _fcMsg('立宗之年须为正数（大荒历绝对年）'); return; }
            const m = Number(document.getElementById('fcFoundingMonth')?.value) || 1;
            const d = Number(document.getElementById('fcFoundingDay')?.value) || 1;
            payload.foundingTime = { year: y, month: m, day: d, hour: 0 };
        } else {
            payload.foundingTime = null;   // 空=清除（后端 null 语义）
        }
        // TD-FACTIONREL-RANK（势力谱系·称号）：收集 memberRoles·身份层·用名非ID·PUT 提交
        try {
            const roles = _fcRoleCollect();
            if (Array.isArray(roles)) payload.memberRoles = roles;
        } catch (_) { /* 谱系收集失败降级（不影响主保存） */ }
        try {
            let touchedLeader = false;
            if (_fcEditing) {
                await fcApi.update(_fcEditing, payload);
            } else {
                const leaderId = document.getElementById('fcLeader')?.value || null;
                if (leaderId) { payload.leaderId = leaderId; touchedLeader = true; }
                await fcApi.create(payload);
            }
            _fcEditing = null;
            await fcReload();
            if (touchedLeader) await _fcSyncCharacterCache();   // 新建带首领 → 角色徽标同步
        } catch (e) {
            _fcMsg(e.message || '保存失败');
        }
    }

    /**
     * 势力操作后同步角色缓存（雷实测发现的盲区：势力面板改首领 → 后端角色 factionRole 已变，
     * 但角色卡读 window.characters 旧快照，👑 徽标不刷新）
     * 覆盖通路：首领变更（角色 factionRole 双向）/ 解散（成员转散修）/ 新建带首领
     */
    async function _fcSyncCharacterCache() {
        try {
            const r = await fcApi.listChars();
            const chars = (r && (r.data || r)) || [];
            global.characters = chars;
            try {
                const gid = _fcGameId();
                const key = global.STORAGE_KEYS?.CHARACTERS ? global.STORAGE_KEYS.CHARACTERS(gid) : `galgame_characters_${gid}`;
                localStorage.setItem(key, JSON.stringify(chars));
            } catch (_) { /* localStorage 失败静默 */ }
            if (typeof global.renderCharacterList === 'function') global.renderCharacterList();
        } catch (e) {
            console.warn('[Factions] 角色缓存同步失败（不影响势力操作本身）:', e.message);
        }
    }

    async function fcLeaderSave(fid) {
        const leaderId = document.getElementById('fcLeaderPick')?.value || null;
        const timeRead = _fcReadRosterSpacetime('fcLeaderRoster');
        if (!timeRead.ok) { _fcMsg(timeRead.msg); return; }
        try {
            await fcApi.setLeader(fid, leaderId, timeRead.value);
            _fcEditing = null;
            await fcReload();
            await _fcSyncCharacterCache();   // 角色卡 👑 徽标同步
        } catch (e) {
            _fcMsg(e.message || '首领设定失败');
        }
    }

    async function fcDelete(fid, name) {
        if (!global.confirm(`确定解散势力「${name}」？\n成员将全部转为散修。此操作不可撤销。`)) return;
        try {
            await fcApi.remove(fid);
            await fcReload();
            await _fcSyncCharacterCache();   // 成员转散修徽标同步
        } catch (e) {
            global.alert(e.message || '解散失败');
        }
    }

    // ========== TD-FACTIONREL-TL3：势力潜龙珠编辑面入口（观外·档内可编） ==========
    // ★TD-FACTIONREL-TL3（2026-09-18·令 §三 TL-3b-11）：势力潜龙珠编辑面入口——档内态（带当前档）。
    //   散修（isRogueCollective）不渲染该钮（定音 #5·观众席无潜龙珠）；
    //   无当前档 ⇒ **点击时响亮提示先开档**（不打开空编辑器）；
    //   ★2026-09-24：模板层已于 TL-6 落地 ⇒ 同排增「📜 正源」钮（模板态·不需档）。
    function fcQianlong(fid) {
        const curSave = localStorage.getItem('galgame_current_save_id') || '';
        if (!curSave) {
            global.alert('势力潜龙珠档内编辑需带存档——请先在游戏内开档（或点「📜 正源」写模板层）');
            return;
        }
        global.open('qianlong-editor.html?factionId=' + encodeURIComponent(fid)
            + '&ownerType=faction&game=' + encodeURIComponent(_fcGameId())
            + '&save=' + encodeURIComponent(curSave)
            + '&saveName=' + encodeURIComponent(''),   // 档名在 settings 域不可得 ⇒ 空串（编辑器徽记回落尾 8 位）
            '_blank', 'width=1440,height=900');
    }

    // ★2026-09-24（雷实测「看不到模板」·天下侧同族收口）：势力**正源（模板层）**入口——
    //   模板态 = 不带 save 参数（编辑器 main.js 缺省 template 态·TL-6 W6 已对 faction 放行模板态）。
    //   正源写一次 ⇒ 开档物化 / 编辑器模板态「⤴ 同步到当前档」显式下发（E2/T3）。
    function fcQianlongTpl(fid) {
        global.open('qianlong-editor.html?factionId=' + encodeURIComponent(fid)
            + '&ownerType=faction&game=' + encodeURIComponent(_fcGameId()),
            '_blank', 'width=1440,height=900');
    }

    // ========== TD-INTELSPREAD-F4：名册面板（势力的在册案卷·雷 2026-11-23 批准乙案） ==========
    //   名册只记关键骨架（谁带来的/来自哪里/职位或大变更）·入册→变更→离册（名册成时间线·不物理删）。
    //   ★形状纪律不暴露给作者手填：表单只有四语义字段（人/来自哪里/谁带来的/职位变更）——
    //     layer/source/flesh 等 12 键由名册写口机器补齐（MASTER §4.8）；档 = 模板正源（过去史）/当前档（这档的事）。
    async function _fcRosterChars() {
        let players = [];
        try { const r = await fcApi.listPlayerChars(); players = (r && (r.data || r)) || []; } catch (_) { /* 玩家列表失败降级空组 */ }
        return { npcs: _fcChars, players };
    }

    function _fcRosterKindBadge(kind) {
        return kind === 'leave' ? '<span style="color:#c66;">离册</span>'
            : kind === 'change' ? '<span style="color:#c90;">变更</span>'
            : '<span style="color:#6a6;">入册</span>';
    }

    // ★名册面板·千目凝珠的思路（雷 2026-11-23 定音「子架构都站在千目凝珠的骨架上」）：
    //   列表=**时间线事件流**（每行=一颗名册珠的叙事（层标·时间·一句档案）·不分栏）；
    //   记名册=**写一句事件**（叙事为主体（作者的原文就是珠的话）·指称锚/kind/谁带来的为轻标注）——
    //   名册珠本来就是事件叙事（像写一颗珠），不是分栏的登记表。
    // ★名册时间=层标权威（雷 2026-11-23 二连定音「入册时间一律按层标权威·不用精确到月和日」+「不要写 0 年·拍脑袋也写一个」）——
    //   显示=层标（ageTag·第2世/第9运）为主·日历年为辅·推算年（yearApprox）显示「大荒历约 N 年」（年必填·不编 null·拍脑袋给一个推算年+约标注）。
    function _fcRosterTime(r) {
        const sp = r.spacetime || {};
        const y = Number(sp.year);
        if (!Number.isFinite(y)) return '日历年不详';
        return `大荒历${r.yearApprox ? '约' : ''}${y}年${sp.month ? sp.month + '月' : ''}${sp.day ? sp.day + '日' : ''}`;
    }

    // ★TD-20261212-FRONTEND-ROSTERUI-V2（A1·存档列表）：既有端点 GET /api/user/saves（成法照潜龙编辑器顶部档位选择器）
    //   ★取不到（未登录 / 端点失败）⇒ 空数组 ⇒ 面板降级为只看模板正源（不阻塞）。
    let _fcRosterFid = null;   // 当前名册面板所属势力（档选择器换档时用它重新取数）
    async function _fcLoadSaves(force) {
        if (_fcSaves.length && !force) return _fcSaves;
        try {
            const r = await fcApi.listSaves();
            const raw = (r && r.data && Array.isArray(r.data.saves)) ? r.data.saves
                : (Array.isArray(r && r.data) ? r.data : (Array.isArray(r) ? r : []));
            _fcSaves = raw.map(s => ({ id: String(s._id || s.id || ''), name: String(s.name || '') }))
                .filter(s => s.id && s.id !== '__template__');
        } catch (_) { _fcSaves = []; }
        return _fcSaves;
    }

    // ★TD-20261212-FRONTEND-ROSTERUI-V2 · 视图区渲染件（模块级）
    //   ★P3 反核中危#1 修复的前置：把「行 / 空态 / 差异明细 / 差异摘要 / 档区」的 HTML 生成提到模块级，
    //   好让**换档只重渲染「档区 + 差异区」**而**不动表单 DOM**（作者已填的摘要与人选不再被静默清空）。
    const _FC_KIND_COLOR = { join: '#6a6', change: '#c90', leave: '#c66' };
    const _FC_KIND_NAME = { join: '入册', change: '变更', leave: '离册' };

    // ★A4·行信息排清（人 · 世标 · 时间 · 类型 · 摘要 五列）：每列 white-space:nowrap
    //   ⇒ 修上一版「徽标在窄行里竖排换行」；摘要过长省略 + title 给全文。
    //   ★所选存档**只读** ⇒ 行内不出现写按钮（canLeave 只在模板正源视图为真）。
    function _fcRowHtml(f, list, canLeave) {
        return list.map(r => `
            <div class="qe-bead-line fc-roster-row" style="display:flex;gap:10px;align-items:baseline;flex-wrap:nowrap;padding:7px 10px;border-bottom:1px solid rgba(255,255,255,.05);">
                <span class="fc-roster-name" title="${_fcEsc(r.personName || '')}" style="flex:0 0 96px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:#e6ecf7;font-weight:600;">${_fcEsc(r.personName || '佚名')}</span>
                <span class="fc-roster-age" style="flex:0 0 76px;white-space:nowrap;font-size:12px;color:#8ab;">${_fcEsc(r.ageTag || '')}</span>
                <span class="fc-roster-time" style="flex:0 0 136px;white-space:nowrap;font-size:12px;color:#8ab;">${_fcEsc(_fcRosterTime(r))}</span>
                <span class="fc-roster-kind" style="flex:0 0 44px;white-space:nowrap;font-size:12px;color:${_FC_KIND_COLOR[r.kind] || '#8ab'};font-weight:600;">${_FC_KIND_NAME[r.kind] || r.kind}</span>
                <span class="fc-roster-sum" title="${_fcEsc(r.summary || '')}" style="flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:#dfe6f2;">${_fcEsc(r.summary || '')}</span>
                <span style="flex:0 0 auto;display:flex;gap:5px;">${canLeave ? `<button class="btn btn-sm btn-secondary" data-action="fcRosterEdit" data-fid="${_fcEsc(f._id)}" data-eid="${_fcEsc(r.entryId)}" title="在下文名册表单中修订内容/时间">✎ 修订</button>` : ''}${(r.kind !== 'leave' && canLeave) ? `<button class="btn btn-sm btn-secondary" data-action="fcRosterLeave" data-fid="${_fcEsc(f._id)}" data-pid="${_fcEsc(r.personId)}" data-pt="${_fcEsc(r.personType)}" title="先按主干历起点记离册；生成后可用✎修订改到有据时间">记离册</button>` : ''}${canLeave ? `<button class="btn btn-sm btn-danger" data-action="fcRosterDelete" data-fid="${_fcEsc(f._id)}" data-eid="${_fcEsc(r.entryId)}" title="删除这条模板名册行及其基线副本；档内分叉副本保留">🗑️ 删除</button>` : ''}</span>
            </div>`).join('');
    }

    function _fcEmptyHtml(txt) {
        return `<div class="fc-roster-empty" style="color:#888;text-align:center;padding:14px;">${_fcEsc(txt)}</div>`;
    }

    // ★A3·差异明细（P3 反核低危#3 已修）：<li> 补 title=全文 + 允许换行（不再 nowrap 裁切）
    function _fcDiffList(rows) {
        if (!rows.length) return '<div style="font-size:11px;color:#8a94a8;">（无）</div>';
        return '<ul style="margin:4px 0 0;padding-left:18px;font-size:11px;color:#cfd8e8;">' + rows.map(r => {
            const txt = `${r.personName || '佚名'} · ${_FC_KIND_NAME[r.kind] || r.kind} · ${_fcRosterTime(r)} · ${r.summary || ''}`;
            return `<li title="${_fcEsc(txt)}" style="white-space:normal;overflow-wrap:anywhere;line-height:1.5;">${_fcEsc(txt)}</li>`;
        }).join('') + '</ul>';
    }

    // ★A1/A3·取数与差异计算（只读·不写任何数据）
    //   ★比对口径：**人 + 类型 + 时间 + 摘要**（personId|kind|spacetime.year|summary）。
    async function _fcRosterState(f) {
        const saves = await _fcLoadSaves();
        const viewSave = _fcRosterViewSave || '__template__';
        const isTplView = viewSave === '__template__';
        const viewHit = saves.find(s => s.id === viewSave);
        const viewLabel = viewHit ? viewHit.name : '';
        let tplRows = [], viewRows = [];
        // ★GET 带 saveId（按档过滤——2026-11-23 雷实抓「重复 3 次」：初版 GET 没传 saveId ⇒ listRoster 缺省全档 ⇒ 跨档重复）。
        try { const r = await fcApi.rosterList(f._id, '__template__'); tplRows = (r && r.data && r.data.rows) || []; } catch (_) { /* 失败按空渲染 */ }
        if (!isTplView) { try { const r = await fcApi.rosterList(f._id, viewSave); viewRows = (r && r.data && r.data.rows) || []; } catch (_) { /* 同上 */ } }
        if (isTplView) viewRows = tplRows;   // 看模板时列表=模板行本身
        const key = (r) => [r.personId || '', r.kind || '', (r.spacetime && r.spacetime.year) || '', String(r.summary || '')].join('|');
        const tplKeys = new Set(tplRows.map(key));
        const viewKeys = new Set(viewRows.map(key));
        const missing = tplRows.filter(r => !viewKeys.has(key(r)));   // 模板有·该档无
        const extra = viewRows.filter(r => !tplKeys.has(key(r)));       // 该档有·模板无
        return { saves, viewSave, isTplView, viewLabel, tplRows, viewRows, missing, extra, nTpl: tplRows.length, nView: viewRows.length };
    }

    // ★A3·差异摘要（模板几行 / 该档几行 / 缺哪些 / 多哪些）——本批重点·只算给人看
    function _fcDiffHtml(st) {
        if (st.isTplView) {
            return `<div class="fc-roster-diff" data-view="__template__" data-tpl-rows="${st.nTpl}" data-view-rows="${st.nView}" data-missing="0" data-extra="0" style="margin:10px 0;padding:10px 12px;border-radius:6px;border:1px solid rgba(138,170,221,.35);background:rgba(138,170,221,.07);">
                   <div style="font-size:13px;font-weight:700;color:#8ab;">📊 当前查看的就是模板正源本身（写入目标）· ${st.nTpl} 行</div>
                   <div style="font-size:11px;color:var(--text-secondary);margin-top:3px;">要看某个存档「已有什么 / 与模板差在哪」，请在上面的选择器里切到该存档。</div>
               </div>`;
        }
        return `<div class="fc-roster-diff" data-view="${_fcEsc(st.viewSave)}" data-tpl-rows="${st.nTpl}" data-view-rows="${st.nView}" data-missing="${st.missing.length}" data-extra="${st.extra.length}" style="margin:10px 0;padding:10px 12px;border-radius:6px;border:1px solid rgba(220,170,80,.45);background:rgba(255,255,255,.05);">
                   <div style="font-size:13px;font-weight:700;color:#e8b96a;">📊 与模板正源的差异 · 模板 ${st.nTpl} 行 · 该档 ${st.nView} 行</div>
                   <div style="font-size:11px;color:var(--text-secondary);margin-top:3px;">该档<strong style="color:#e8b96a;">缺 ${st.missing.length}</strong> 行（模板有·该档无）· 该档<strong style="color:#9c9;">多 ${st.extra.length}</strong> 行（该档有·模板无）</div>
                   <div style="margin-top:6px;font-size:11px;color:#cfd8e8;">▸ 该档缺（模板有·该档无）：</div>
                   ${_fcDiffList(st.missing)}
                   <div style="margin-top:6px;font-size:11px;color:#cfd8e8;">▸ 该档多出（该档有·模板无）：</div>
                   ${_fcDiffList(st.extra)}
                   <div style="margin-top:6px;font-size:11px;color:#8a94a8;">★比对口径：人 + 类型 + 时间 + 摘要。★本批**只读对照**——模板 → 该档的注入属另批（口径未定·不写库）。</div>
               </div>`;
    }

    // ★A5·单区（所选档）——上一版的「模板区/当前档区并排 + 逐行来源徽标」已拆
    function _fcViewSectionHtml(f, st) {
        const viewName = st.isTplView ? '模板正源（__template__）' : (st.viewLabel || st.viewSave);
        return `
            <div class="fc-roster-sec" data-src="${st.isTplView ? 'template' : 'save'}" data-view="${_fcEsc(st.viewSave)}" style="margin-top:10px;">
                <div class="fc-roster-sec-title" style="font-size:12px;font-weight:700;color:${st.isTplView ? '#8ab' : '#9c9'};padding:4px 2px;">${st.isTplView ? '📜' : '📄'} ${_fcEsc(viewName)} · ${st.nView} 行${st.isTplView ? '' : '（查看）'}</div>
                <div class="qe-bead-list" style="border:1px solid rgba(255,255,255,.08);border-radius:6px;">${_fcRowHtml(f, st.viewRows, st.isTplView) || _fcEmptyHtml(st.isTplView ? '（模板正源尚无记录）' : '（该档尚无记录）')}</div>
            </div>`;
    }

    // ★P3 反核中危#1 修复：换档**只重渲染「差异区 + 档区」**，**不动表单 DOM**
    //   ⇒ 换档不再静默清空作者已填的摘要与人选择（表单的写入目标恒为 __template__·本就不随档变）。
    async function _fcRosterRefreshView() {
        const f = _fcList.find(x => String(x._id) === String(_fcRosterFid));
        if (!f) return;
        const host = document.getElementById('fcFormHost');
        if (!host) return;
        const st = await _fcRosterState(f);
        const diffEl = host.querySelector('.fc-roster-diff');
        if (diffEl) diffEl.outerHTML = _fcDiffHtml(st);
        const secEl = host.querySelector('.fc-roster-sec');
        if (secEl) secEl.outerHTML = _fcViewSectionHtml(f, st);
        // ★换档时必须同步「填入所选存档」按钮的禁用态：初始模板视图是禁用的，选了档才放开。
        const syncSelBtn = host.querySelector('[data-action="fcRosterSyncSelected"]');
        if (syncSelBtn) {
            syncSelBtn.disabled = st.isTplView || !st.saves.length;
            syncSelBtn.title = st.isTplView
                ? '请先在上方「看哪个档」选择一个存档'
                : '把模板正源名册填入当前所选存档：补缺、对齐同基线副本；档内分叉保留';
        }
    }

    async function fcRoster(f) {
        const host = document.getElementById('fcFormHost');
        if (!host) return;
        // ★TD-20261212-FRONTEND-ROSTERUI-V2（A1/A3·查看对照）＋ 手动填充（2026-12-22）：
        //   模板正源（__template__）与所选档分开取；记名册/记离册写模板；「📥 填入」按钮把模板基线手动填入选定或全部有效档。
        //   直接编辑行仍只对模板开放（所选存档行只读）。
        _fcRosterFid = f._id;
        const st = await _fcRosterState(f);
        _fcRosterEditEntryId = null;
        _fcRosterTplRows = st.tplRows || [];
        const { npcs, players } = await _fcRosterChars();
        const npcOpts = npcs.map(c => `<option value="${_fcEsc(c._id)}" data-pt="character">${_fcEsc(c.name)}</option>`).join('');
        const playerOpts = players.map(c => `<option value="${_fcEsc(c._id || c.characterId)}" data-pt="playerCharacter">${_fcEsc(c.name)}（玩家）</option>`).join('');
        // ★A1·档选择器（默认模板正源；选档可查看，也可手动把模板名册填入该档）
        const pickerOpts = ['<option value="__template__"' + (st.isTplView ? ' selected' : '') + '>📜 模板正源（__template__）</option>']
            .concat(st.saves.map(s => '<option value="' + _fcEsc(s.id) + '"' + (s.id === st.viewSave ? ' selected' : '') + '>📄 ' + _fcEsc(s.name || ('…' + s.id.slice(-8))) + '（…' + _fcEsc(s.id.slice(-8)) + '）</option>')).join('');
        const viewPickerHtml = `
            <div class="fc-roster-picker" style="margin:10px 0 4px;display:flex;gap:10px;align-items:center;flex-wrap:nowrap;">
                <label class="form-label" for="fcRosterViewSave" style="flex:0 0 auto;white-space:nowrap;">看哪个档</label>
                <select id="fcRosterViewSave" style="flex:1 1 auto;min-width:0;">${pickerOpts}</select>
                <span style="flex:0 0 auto;font-size:11px;color:#8a94a8;white-space:nowrap;">（查看对照）</span>
            </div>`
            + (st.saves.length ? '' : '<div style="font-size:11px;color:#e0a060;margin-bottom:4px;">★存档列表取不到（未登录或端点失败）——暂时只能看模板正源。</div>');
        // ★手动填入：以前这处只有“只读查看”，现在给出清楚的「所选档 / 全部有效档」按钮。
        const syncBarHtml = `
            <div class="fc-roster-syncbar" style="margin:6px 0 8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <button class="btn btn-sm btn-primary" data-action="fcRosterSyncSelected" data-fid="${_fcEsc(f._id)}" ${(st.isTplView || !st.saves.length) ? 'disabled' : ''} title="${st.isTplView ? '请先在上方「看哪个档」选择一个存档' : '把模板正源名册填入当前所选存档：补缺、对齐同基线副本；档内分叉保留'}">📥 填入所选存档</button>
                <button class="btn btn-sm btn-primary" data-action="fcRosterSyncAll" data-fid="${_fcEsc(f._id)}" ${st.saves.length ? '' : 'disabled'} title="把模板正源名册填入全部未删除的有效存档：补缺、对齐同基线副本；档内分叉保留">📥 一键填入全部存档</button>
                <span id="fcRosterSyncMsg" style="font-size:11px;color:#9fb1cc;">只填模板基线条目：不删档内名册、不覆盖档内分叉、不改模板。</span>
            </div>`;
        // ★A2·写入目标**固定模板正源**——面板上写明（写口调用方式不变·只改 saveId 取法）
        //   ★P3 反核低危#2 已修：本条**只出现一次**（原写法上方 + 表单上方各渲染一遍·易被读成两个写入目标）。
        const writeTargetHtml = `
            <div class="fc-roster-writetarget" data-write-save="__template__" style="margin:8px 0;padding:8px 12px;border-radius:6px;border:1px solid rgba(138,170,221,.45);background:rgba(138,170,221,.08);font-size:12px;">
                ✍️ 写入目标：<code style="color:#cfe0ff;">__template__（模板正源 · 过去史 · 全体档共享）</code>
                <span style="color:#9aa6bd;">——记名册与记离册**都写这里**；上方「📥 填入」可手动把模板名册基线补进所选/全部存档。</span>
            </div>`;
        host.innerHTML = `
        <div class="card"><div class="card-body">
            <style>
                /* ★名册面板可读性（雷 2026-11-23 实抓「字体颜色很淡看不清」）——表单控件与标签提亮（暗底高对比） */
                #fcFormHost .fc-roster-form label.form-label,
                #fcFormHost .fc-roster-picker label.form-label { color: #c9d4ea; font-weight: 600; }
                #fcFormHost .fc-roster-form select,
                #fcFormHost .fc-roster-form input,
                #fcFormHost .fc-roster-form textarea,
                /* ★TD-20261212-FRONTEND-ROSTERUI-V2：档选择器在 .fc-roster-picker 内·不在 .fc-roster-form 内 ⇒ 必须同吃暗色规则，
                   否则落到全局 select 白底 + 近白字（★独立反核真机截图抓出·已修：白底近白字不可读） */
                #fcFormHost .fc-roster-picker select { color: #eef2fa; background: rgba(255,255,255,.07); border: 1px solid rgba(255,255,255,.22); border-radius: 4px; }
                #fcFormHost .fc-roster-form select option,
                #fcFormHost .fc-roster-picker select option { color: #111; background: #fff; }
                #fcFormHost .fc-roster-form textarea::placeholder,
                #fcFormHost .fc-roster-form input::placeholder { color: #8a94a8; }
            </style>
            <h3>📋 名册 · ${_fcEsc(f.name)}（势力的在册案卷）</h3>
            <p class="form-hint">名册只记关键骨架——写一句像档案的事件（谁带来的/来自哪里/职位或大变更·**融在句子里**）。入册→变更→离册（名册成时间线·不物理删）。</p>
            ${viewPickerHtml}
            ${syncBarHtml}
            ${writeTargetHtml}
            ${_fcDiffHtml(st)}
            ${_fcViewSectionHtml(f, st)}
            <p class="form-hint" style="font-size:11px;color:#888;margin-top:8px;">★模板正源 = 势力正源（过去史·写一次·各档共享）——**记名册与记离册都写这里**。★保存模板修订会自动同步到所有有效存档；也可用上方「📥 填入所选存档 / 一键填入全部存档」手动补齐（只动模板基线副本，不删档内名册、不覆盖与上次同步基线不同的档内分叉）。</p>
            <hr/>
            <h4 id="fcRosterFormTitle">记名册行（写一句像档案的事件）</h4>
            <div id="fcRosterFormHint" style="font-size:11px;color:#8a94a8;margin:0 0 6px;">↑ 这一条记入 <code style="color:#cfe0ff;">__template__</code> 模板正源——写入目标固定不变，与上面「看哪个档」无关。</div>
            <div class="fc-roster-form">
            <div style="margin-bottom:8px;">
                <textarea id="fcRosterSummary" rows="2" style="width:100%;resize:vertical;" placeholder="如：林婉，东海散仙丘人氏，家族获罪收录入宗。初列为侍，后归长公主轩辕霓裳近身，为贴身侍女。"></textarea>
            </div>
            <div class="form-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:8px;">
                <div><label class="form-label">事件年（留空=本书主干历起点）</label><input class="form-input" id="fcRosterYear" type="number" min="1" step="1" placeholder="年（正整数）"></div>
                <div><label class="form-label">月（可空）</label><input class="form-input" id="fcRosterMonth" type="number" min="1" max="12" step="1" placeholder="1–12"></div>
                <div><label class="form-label">日（可空；填日须填月）</label><input class="form-input" id="fcRosterDay" type="number" min="1" max="30" step="1" placeholder="1–30"></div>
            </div>
            <div class="form-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
                <div><label class="form-label">人（指称锚·必填·${npcs.length} 人）</label>
                    <select id="fcRosterPerson"><optgroup label="角色">${npcOpts}</optgroup><optgroup label="玩家角色">${playerOpts}</optgroup></select></div>
                <div><label class="form-label">变更类型</label>
                    <select id="fcRosterKind"><option value="join">入册</option><option value="change">变更</option><option value="leave">离册</option></select></div>
                <div><label class="form-label">谁带来的（可选·软标注）</label><input id="fcRosterBy" placeholder="如：轩辕霓裳（融在句子里·此格只作标注）"></div>
            </div>
            </div>
            <div style="margin-top:8px;">
                <button class="btn btn-success" id="fcRosterSaveBtn" data-action="fcRosterSave" data-fid="${_fcEsc(f._id)}">💾 记名册</button>
                <button class="btn btn-secondary" id="fcRosterCancelEdit" data-action="fcRosterCancelEdit" data-fid="${_fcEsc(f._id)}" style="display:none;">取消修订</button>
                <button class="btn btn-secondary" data-action="fcCancel">关闭</button>
            </div>
            <div id="fcRosterMsg" class="form-hint" style="margin-top:6px;"></div>
        </div></div>`;
        host.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    async function fcRosterSave(fid) {
        const personSel = document.getElementById('fcRosterPerson');
        const msg = document.getElementById('fcRosterMsg');
        const personId = personSel?.value || '';
        const personType = personSel?.selectedOptions?.[0]?.dataset?.pt || 'character';
        const summary = document.getElementById('fcRosterSummary')?.value?.trim() || '';
        const editingId = _fcRosterEditEntryId;
        if (!editingId && !personId) { if (msg) msg.textContent = '请先选在册人'; return; }
        if (!summary) { if (msg) msg.textContent = '请写一句像档案的事件（叙事是主体·作者的原文就是珠的话）'; return; }
        const timeRead = _fcReadRosterSpacetime('fcRoster');
        if (!timeRead.ok) { if (msg) msg.textContent = timeRead.msg; return; }
        const kind = document.getElementById('fcRosterKind')?.value || 'join';
        const broughtBy = document.getElementById('fcRosterBy')?.value || '';
        // ★TD-20261212-FRONTEND-ROSTERUI-V2（A2·写入目标**固定模板正源**）：
        //   改前取 localStorage 当前档（有当前档时写进档内）⇒ 改后**恒写 __template__**（写口调用方式不变·只改 saveId 取法）。
        const saveId = '__template__';
        try {
            let tip;
            if (editingId) {
                // ★名册专用修订：内容/轻标注/时间一起提交；只改模板原件，副本由后端按 materializedFrom 同步。
                const r = await fcApi.rosterUpdate(fid, editingId, {
                    summary, kind, broughtBy,
                    ...(timeRead.value ? { spacetime: timeRead.value } : {})
                });
                const syncWarn = r?.syncedCopies && r.syncedCopies.ok === false;
                tip = syncWarn
                    ? `模板已保存（${r.ageTag || '层标未变'}），但同步到存档失败（${r.syncedCopies.reason || 'sync_error'}）——请稍后再点「保存修订」重试（不会丢本次模板修订）`
                    : `已保存修订 · ${r.ageTag || '层标未变'}${r.updatedCopies ? ' · 同步档内副本 ' + r.updatedCopies + ' 条' : ''}${r.syncedCopies?.preserved ? ' · 保留档内分叉 ' + r.syncedCopies.preserved + ' 条' : ''}`;
                _fcRosterEditEntryId = null;
            } else {
                const r = await fcApi.rosterRecord(fid, {
                    personId, personType, summary, broughtBy, kind, saveId,
                    ...(timeRead.value ? { spacetime: timeRead.value } : {})
                });
                tip = r?.duplicate ? '已记（幂等·同日同事不重复）' : `已记名册（${r?.entryId || ''}）`;
                if (r?.synced && r.synced.ok === false) tip += ` —— 但同步到存档失败（${r.synced.reason || 'sync_error'}），请稍后重新提交同名册行重试`;
            }
            const f = _fcList.find(x => String(x._id) === String(fid));
            if (f) await fcRoster(f);   // ★面板重绘（新行入列）
            // ★面板重绘会把提示消息一起冲掉 ⇒ 补写回**新的**消息位（否则「点了像没反应」）
            const msg2 = document.getElementById('fcRosterMsg');
            if (msg2) msg2.textContent = tip;
        } catch (e) { if (msg) msg.textContent = e.message || (editingId ? '保存修订失败' : '记名册失败'); }
    }

    async function fcRosterLeave(fid, pid, pt) {
        // ★TD-20261212-FRONTEND-ROSTERUI-V2（A2·写入目标固定模板正源）
        const saveId = '__template__';
        try {
            await fcApi.rosterRecord(fid, { personId: pid, personType: pt || 'character', kind: 'leave', saveId });
            const f = _fcList.find(x => String(x._id) === String(fid));
            if (f) await fcRoster(f);
            const msg2 = document.getElementById('fcRosterMsg');
            if (msg2) msg2.textContent = '已记离册（默认记在主干历起点；可点行内「✎ 修订」改成有据时间）';
        } catch (e) { global.alert(e.message || '记离册失败'); }
    }

    // ★名册行内修订：不弹浏览器 prompt——复用下方「记名册」同款表单回填（叙事/类型/时间/谁带来），
    //   点击行内「✎ 修订」进入编辑态，保存走 PUT /roster/:entryId（内容+时间一并）；人锚不在此改。
    function fcRosterEdit(fid, entryId) {
        const row = _fcRosterTplRows.find(x => String(x.entryId) === String(entryId));
        if (!row) return;
        _fcRosterEditEntryId = String(entryId);
        const setV = (id, v) => { const el = document.getElementById(id); if (el) el.value = v == null ? '' : String(v); };
        setV('fcRosterSummary', row.summary || '');
        setV('fcRosterBy', row.broughtBy || '');
        setV('fcRosterKind', row.kind || 'join');
        const sp = row.spacetime || {};
        setV('fcRosterYear', sp.year != null ? sp.year : '');
        setV('fcRosterMonth', sp.month != null ? sp.month : '');
        setV('fcRosterDay', sp.day != null ? sp.day : '');
        const p = document.getElementById('fcRosterPerson');
        if (p) { p.value = row.personId || ''; p.disabled = true; }
        const title = document.getElementById('fcRosterFormTitle');
        if (title) title.textContent = '✎ 修订名册行（内容 / 类型 / 时间）';
        const hint = document.getElementById('fcRosterFormHint');
        if (hint) hint.textContent = '正在修订既有名册档案：人锚固定；保存后写入模板正源并按 materializedFrom 同步副本；时间留空=保持原时间，填了则后端重算层标。';
        const btn = document.getElementById('fcRosterSaveBtn');
        if (btn) btn.textContent = '💾 保存修订';
        const cancel = document.getElementById('fcRosterCancelEdit');
        if (cancel) cancel.style.display = '';
        const msg = document.getElementById('fcRosterMsg');
        if (msg) msg.textContent = '';
        const form = document.querySelector('.fc-roster-form');
        if (form && form.scrollIntoView) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    async function fcRosterCancelEdit(fid) {
        _fcRosterEditEntryId = null;
        const f = _fcList.find(x => String(x._id) === String(fid));
        if (f) await fcRoster(f);
    }

    // ★作者勘误：删除模板名册行（模板原件 + 未分叉基线副本）；档内分叉副本保留并解除物化锚。
    async function fcRosterDelete(fid, entryId) {
        const row = _fcRosterTplRows.find(x => String(x.entryId) === String(entryId));
        if (!row) return;
        const sample = String(row.summary || '').slice(0, 80);
        if (!global.confirm(`确定删除这条名册行？\n${row.personName || '佚名'}：${sample}\n\n会同时删除模板原件与同基线的档内副本；档内已分叉副本会保留。删除后不可在界面撤销。`)) return;
        try {
            const r = await fcApi.rosterDelete(fid, entryId);
            const f = _fcList.find(x => String(x._id) === String(fid));
            if (f) await fcRoster(f);
            const msg2 = document.getElementById('fcRosterMsg');
            if (msg2) msg2.textContent = `已删除名册行；删除档内基线副本 ${r.deletedCopies || 0} 条${r.keptForks ? '；保留档内分叉 ' + r.keptForks + ' 条' : ''}`;
        } catch (e) { global.alert(e.message || '删除名册行失败'); }
    }

    // ★手动「填入」：所选档 或 全部未软删有效存档。只写模板基线副本（补缺/对齐），档内分叉 localFork/baselineHash 保留。
    async function fcRosterSyncTemplate(fid, mode) {
        const msg = document.getElementById('fcRosterSyncMsg');
        const f = _fcList.find(x => String(x._id) === String(fid));
        if (!f) return;
        const viewSave = _fcRosterViewSave || '__template__';
        if (mode === 'selected' && viewSave === '__template__') {
            if (msg) msg.textContent = '请先在「看哪个档」选择一个存档，再点「填入所选存档」。';
            return;
        }
        const selLabel = document.getElementById('fcRosterViewSave')?.selectedOptions?.[0]?.textContent?.trim() || '所选存档';
        if (msg) msg.textContent = '正在填入…';
        try {
            const r = await fcApi.rosterSyncTemplate(fid, mode === 'selected' ? viewSave : null);
            if (!r || r.ok === false) throw new Error(r?.reason === 'sync_error' ? '部分模板根同步失败，请再试一次' : '名册填入失败');
            await _fcRosterRefreshView();
            const msg2 = document.getElementById('fcRosterSyncMsg');
            const scope = mode === 'selected' ? `「${selLabel}」` : `全部有效存档（${r.saves} 档）`;
            const text = `已填入${scope}：模板 ${r.roots} 根；新增 ${r.added}、更新 ${r.updated}、认亲 ${r.adopted}、保留档内分叉 ${r.preserved}。`;
            if (msg2) msg2.textContent = text;
            else global.alert(text);
        } catch (e) {
            if (msg) msg.textContent = e.message || '名册填入失败';
        }
    }

    // ========== 事件绑定（全局委托，对齐 settings-objects 模式） ==========
    function _fcBind() {
        document.body.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const action = btn.dataset.action;
            if (action === 'fcCreateNew') _fcRenderForm(null);
            else if (action === 'fcEdit') { const f = _fcList.find(x => String(x._id) === btn.dataset.fid); if (f) _fcRenderForm(f); }
            else if (action === 'fcLeader') { const f = _fcList.find(x => String(x._id) === btn.dataset.fid); if (f) _fcRenderLeaderPicker(f); }
            else if (action === 'fcSave') fcSave();
            else if (action === 'fcLeaderSave') fcLeaderSave(btn.dataset.fid);
            else if (action === 'fcDelete') fcDelete(btn.dataset.fid, btn.dataset.name);
            else if (action === 'fcQianlong') fcQianlong(btn.dataset.fid);   // ★TL-3：势力潜龙珠编辑面入口
            else if (action === 'fcQianlongTpl') fcQianlongTpl(btn.dataset.fid);   // ★2026-09-24：势力正源（模板层）入口
            else if (action === 'fcRoster') { const f = _fcList.find(x => String(x._id) === btn.dataset.fid); if (f) fcRoster(f); }   // ★TD-INTELSPREAD-F4：名册面板
            else if (action === 'fcRosterSave') fcRosterSave(btn.dataset.fid);   // ★F4：记名册行
            else if (action === 'fcRosterLeave') fcRosterLeave(btn.dataset.fid, btn.dataset.pid, btn.dataset.pt);   // ★F4：记离册
            else if (action === 'fcRosterEdit') fcRosterEdit(btn.dataset.fid, btn.dataset.eid);
            else if (action === 'fcRosterCancelEdit') fcRosterCancelEdit(btn.dataset.fid);
            else if (action === 'fcRosterDelete') fcRosterDelete(btn.dataset.fid, btn.dataset.eid);
            else if (action === 'fcRosterSyncSelected') fcRosterSyncTemplate(btn.dataset.fid, 'selected');
            else if (action === 'fcRosterSyncAll') fcRosterSyncTemplate(btn.dataset.fid, 'all');
            else if (action === 'fcCancel') { _fcEditing = null; const h = document.getElementById('fcFormHost'); if (h) h.innerHTML = ''; }
        });
        // ★TD-20261212-FRONTEND-ROSTERUI-V2（A1·档选择器切换 → 只读刷新名册与差异摘要·不写库）
        document.body.addEventListener('change', (e) => {
            const sel = e.target;
            if (!sel || sel.id !== 'fcRosterViewSave') return;
            _fcRosterViewSave = sel.value || '__template__';
            // ★P3 反核中危#1 修复：只重渲染「差异区 + 档区」，**不动表单 DOM** ⇒ 已填的摘要/人选不丢
            _fcRosterRefreshView();
        });
    }

    // 域切换时加载（SettingsDomainManager 派发 settings:domainChanged）
    global.addEventListener('settings:domainChanged', (ev) => {
        if (ev.detail && ev.detail.domain === 'faction') fcReload();
    });

    _fcBind();
    // 直链进入（URL 锚定 faction 域）时兜底加载一次
    if (document.getElementById('page-factions')?.classList.contains('active')) fcReload();

    global.SettingsFactions = { reload: fcReload };
    // TD-20260908-FACTIONREL：势力关系/谱系编辑块的行内 onclick 调用的函数须暴露到 global（IIFE 作用域不外泄）
    global._fcRelAdd = _fcRelAdd;
    global._fcRelCollect = _fcRelCollect;
    global._fcRoleAdd = _fcRoleAdd;   // TD-FACTIONREL-RANK：谱系·添加称号
    global._fcRoleCollect = _fcRoleCollect;
    global._fcRoleMove = _fcRoleMove;         // 谱系·上移/下移（尊卑序=数组顺序）
    global._fcRoleRenumber = _fcRoleRenumber; // 谱系·重编序
    // TD-FACTION-P2：角色编辑器/角色卡共享的势力解析器（entity 名称 + 缓存失效）
    global.FactionUI = {
        async ensureLoaded() {
            if (!_fcList.length) {
                try { const fr = await fcApi.list(); _fcList = (fr && (fr.data || fr)) || []; }
                catch (e) { console.warn('[FactionUI] 势力列表加载失败:', e.message); }
            }
            return _fcList;
        },
        list() { return _fcList; },
        nameOf(id) {
            if (!id) return '';
            const f = _fcList.find(x => String(x._id) === String(id));
            return f ? f.name : '';
        },
        // TD-FACTIONREL-RANK：谱系称号列表（势力作用域·memberRoles[].name）
        titlesOf(id) {
            if (!id) return [];
            const f = _fcList.find(x => String(x._id) === String(id));
            return (f && Array.isArray(f.memberRoles)) ? f.memberRoles : [];
        },
        invalidate() { _fcList = []; },
        async quickCreate(name, factionType) {  // P2 自定义入口（编辑器「+ 新建势力…」）
            const r = await fcApi.create({ name, factionType: factionType || '' });
            this.invalidate();
            return r && (r.data || r);
        }
    };
})(window);
