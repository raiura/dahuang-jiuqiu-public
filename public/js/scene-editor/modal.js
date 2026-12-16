// =====================================================================
const ModalModule = {
    overlay: null,
    titleEl: null,
    saveBtn: null,
    editingId: null,
    onSaveCallback: null,

    init() {
        this.overlay = document.getElementById('sceneFormModal');
        this.titleEl = document.getElementById('modalTitle');
        this.saveBtn = document.getElementById('modalSaveBtn');
    },

    open(title, values, onSave) {
        if (!values) values = {};
        if (!this.overlay) this.overlay = document.getElementById('sceneFormModal');
        if (!this.titleEl) this.titleEl = document.getElementById('modalTitle');
        // GW-013 工序3：编辑态由 _isEdit 显式标记（不再以「有 sceneId 值」判定——
        // 旧逻辑把创建预填前缀误判为编辑态，导致创建时 sceneId 被禁用，new_scene 占位名由此落库）
        this.editingId = values._isEdit ? (values.sceneId || null) : null;
        this.onSaveCallback = onSave;
        if (this.titleEl) this.titleEl.textContent = title;
        var el;
        el = document.getElementById('fmSceneId'); if (el) { el.value = values.sceneId || ''; el.disabled = !!this.editingId; }
        el = document.getElementById('fmSceneName'); if (el) el.value = values.sceneName || '';
        el = document.getElementById('fmX'); if (el) el.value = values.x ?? 100;
        el = document.getElementById('fmY'); if (el) el.value = values.y ?? 100;
        el = document.getElementById('fmAtmosphere'); if (el) el.value = values.hourlyAtmosphere?.default || '';
        // ★★TD-20261013-SCENEDESC-UI（P-1 补口）：场景**主描述** —— 原先前端**无框**（只有默认氛围/历史气场），
        //   而它**一直在对 AI 说话**（导演侧 `ScriptwriterAgent` 的「场景描述：」段）⇒ 本批补口（负责人批「先做乙」）。
        el = document.getElementById('fmDescription'); if (el) el.value = values.description || '';
        el = document.getElementById('fmHistoricalAura'); if (el) el.value = values.historicalAura?.description || '';
        el = document.getElementById('fmAccess'); if (el) el.value = values.accessMode || 'open';
        el = document.getElementById('fmIsStartScene'); if (el) el.checked = !!values.isStartScene;

        // ★TD-20261018-SCENEBORN：出生时间回填（八维·**游戏内**时间）。创建面 `values` 通常不带
        //   `birthTime` ⇒ 八格保持**全空**（★不默认填 1——`default:null` 是合法终态，填 1 会把"未设"
        //   污染成"元年"）。每次 open 都重填，防上一次弹窗的残留值串到新场景。
        var _bt = values.birthTime || null;
        var _btField = function (key, id) {
            var fEl = document.getElementById(id);
            if (!fEl) return;
            var raw = _bt ? _bt[key] : null;
            if (raw === null || raw === undefined || raw === '') { fEl.value = ''; return; }
            var n = Number(raw);
            fEl.value = Number.isFinite(n) ? String(n) : '';
        };
        _btField('origin', 'fmBirthOrigin');
        _btField('epoch', 'fmBirthEpoch');
        _btField('cycle', 'fmBirthCycle');
        _btField('era', 'fmBirthEra');
        _btField('year', 'fmBirthYear');
        _btField('month', 'fmBirthMonth');
        _btField('day', 'fmBirthDay');
        _btField('hour', 'fmBirthHour');

        // GW-013 工序3 创建质量门：拼音建议按钮（仅创建时可用，编辑态 sceneId 禁用=不可更改）
        var suggestBtn = document.getElementById('fmPinyinSuggestBtn');
        if (suggestBtn) {
            suggestBtn.style.display = this.editingId ? 'none' : '';
            suggestBtn.onclick = () => {
                var nameEl = document.getElementById('fmSceneName');
                var idEl = document.getElementById('fmSceneId');
                var name = (nameEl.value || '').trim();
                if (!name) { Toast.show('请先填写场景名称（中文），再生成拼音建议', 'error'); return; }
                if (!window.PinyinPro || !window.PinyinPro.pinyin) { Toast.show('拼音库未加载', 'error'); return; }
                var segment = window.PinyinPro.pinyin(name, { toneType: 'none', type: 'string', separator: '' })
                    .toLowerCase().replace(/ü/g, 'v').replace(/[^a-z0-9]/g, '');
                if (!segment) { Toast.show('名称无法转换为拼音，请手动填写', 'error'); return; }
                // 保留父级前缀，只替换末段
                var cur = idEl.value.trim();
                var prefix = cur.includes('/') ? cur.slice(0, cur.lastIndexOf('/') + 1) : '';
                idEl.value = prefix + segment;
                Toast.show('拼音建议：' + segment + '（可修改，落库后不可更改）', 'info');
            };
        }
        if (this.overlay) this.overlay.classList.add('active');
    },

    close() {
        if (this.overlay) this.overlay.classList.remove('active');
        this.editingId = null;
        this.onSaveCallback = null;
    },

    onSave() {
        const sceneId = document.getElementById('fmSceneId').value.trim();
        const sceneName = document.getElementById('fmSceneName').value.trim();
        
        if (!sceneId || !sceneName) {
            Toast.show('场景ID和名称为必填项', 'error');
            return;
        }

        // GW-013 工序3 创建质量门：创建时客户端预校验 + immutable 明示确认
        if (!this.editingId) {
            if (!/^[a-z0-9]+(\/[a-z0-9]+)*$/.test(sceneId)) {
                Toast.show('场景 ID 只允许小写字母/数字/斜杠分段（创建后不可更改）', 'error');
                return;
            }
            const lastSeg = sceneId.split('/').pop();
            if (['new_scene', 'untitled', 'scene', 'default'].includes(lastSeg)) {
                Toast.show(`「${lastSeg}」是占位名，禁止落库——请用拼音建议或手动命名`, 'error');
                return;
            }
            if (!confirm(`场景 ID 落库后不可更改（immutable）：\n\n${sceneId}\n\n名称「${sceneName}」日后可随时修改。确认创建？`)) {
                return;
            }
        }

        const data = {
            sceneId: sceneId,
            sceneName: sceneName,
            x: parseInt(document.getElementById('fmX').value) || 0,
            y: parseInt(document.getElementById('fmY').value) || 0,
            hourlyAtmosphere: {
                default: document.getElementById('fmAtmosphere').value.trim()
            },
            // ★TD-20261013-SCENEDESC-UI：主描述随弹窗一并提交（缺框时回退空串 ⇒ 不覆盖既有值由调用方决定）
            description: document.getElementById('fmDescription')?.value?.trim() || '',
            historicalAura: {
                description: document.getElementById('fmHistoricalAura').value.trim()
            },
            accessMode: document.getElementById('fmAccess').value || 'open',
            isStartScene: document.getElementById('fmIsStartScene')?.checked || false
        };

        // ★TD-20261018-SCENEBORN：出生时间（创建面·八维游戏内时间）——★**允许不填**：
        //   全空 / 未填全 ⇒ **不把 `birthTime` 放进 payload**（后端模型 default:null ⇒ 等价 null），
        //   ★绝不造 `{year:1}` 这类半成品（后端 Joi 八键全 required ⇒ 400）。
        //   ★取舍：创建面**做了**八格（未采用"只在编辑面提供"的降级方案）——模态框内容区本身可滚动
        //   （`.modal-box` max-height:85vh + overflow-y:auto·scene-editor.css:522-530；`.modal-body`
        //   另有 max-height + overflow-y:auto·settings.css:1204-1210），八格三行不会挤爆；
        //   创建时漏填的，保存后可在属性面板「☯ 出生时间」补填（本令编辑面是主体）。
        var _birthTime = SceneOps._collectBirthTime('fmBirth');
        if (_birthTime) {
            data.birthTime = _birthTime;
        } else {
            // 半成品（填了 1~7 格）不提交，但要让作者知道"没进去"——否则会以为已保存（空=未设不提示）。
            var _btState = SceneOps._readBirthTimeFields('fmBirth');
            if (_btState.present && _btState.filled > 0) {
                Toast.show('出生时间八格未填全，本次未提交该字段——创建后可在属性面板补填', 'info');
            }
        }

        if (this.onSaveCallback) {
            this.onSaveCallback(data, this.editingId);
        }
    }
};

// 暴露到 window，供 Playwright 测试与浏览器调试访问
window.ModalModule = ModalModule;

