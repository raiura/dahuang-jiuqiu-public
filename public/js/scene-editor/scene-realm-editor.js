// P2.5A/P2.6/P2.7A · Scene.realmDesign 独立编辑器；只编辑设计投影，不创建档内游境。
const SceneRealmEditor = {
    _states: {},
    _dimensions: ['地底', '地表', '人境', '天际', '灵脉', '虚空'],
    _suffixes: ['回音', '旧痕', '余光', '沉响'],
    _atmospheres: ['寒', '幽', '静', '明', '空'],
    _entitySuffixes: ['守剑人', '掌门人', '宗主', '长老', '真人', '道人', '剑仙', '仙人', '师尊', '师父',
        '修士', '剑客', '弟子', '老人', '老者', '少女', '少年', '男子', '女子', '妇人', '孩童',
        '剑宗', '剑派', '宗', '派', '村', '镇', '城', '庐', '阁', '楼', '宫', '殿', '寺', '庙',
        '宅', '院', '铺', '坊', '舍', '居', '斋', '苑', '祠', '堡', '寨', '府', '塔', '亭',
        '池', '潭', '谷', '山', '河', '江', '湖', '海', '崖', '桥', '洞', '窟', '穴', '原', '林', '岛', '泉', '涧', '泽'],
    _humanActionPattern: /([\u3400-\u9fff]{2,12}?)(?:仍在|正在|在|忽然|突然|便|又|再|仍|正)?(?:说|道|问|答|笑|点头|摇头|伸手|走来|站着|坐着|守着|等待|拭剑|抚剑|拔剑|收剑|挥剑|吟唱|低语|呼喊|招手|转身|凝视|沉思|行礼|跪拜)/g,
    _meetingPattern: /(?:遇见|见到|看到|看见|听到|听见|拜见|拜访|寻找|找寻|呼唤|叫来|请来|询问)([\u3400-\u9fff]{2,6})/g,
    _companionPattern: /(?:与|和|跟|同)([\u3400-\u9fff]{2,6}?)(?=同行|同往|一起)/g,
    _compoundPlacePattern: /([\u3400-\u9fff]{0,8}(?:潭底|池底|湖底|河底|海底))/g,
    _compoundPlaceWords: new Set(['潭底', '池底', '湖底', '河底', '海底']),
    _genericRealmTerms: ['秘密洞穴', '秘密洞窟', '隐秘洞穴', '隐秘洞窟', '洞穴', '洞窟', '石窟', '密室',
        '暗道', '裂隙', '深处', '空间', '秘境', '游境', '回音', '旧痕', '余光', '沉响'],
    _entityPrefixes: ['循着', '沿着', '顺着', '寻找', '寻到', '发现', '走进', '走入', '前往', '穿过', '来到',
        '此处', '似有', '似乎', '隐约', '可见', '藏着', '循', '沿', '顺', '找', '寻', '看', '见', '闻', '听',
        '探', '入', '到', '去', '来', '在', '于', '向', '的', '了', '着', '与', '和', '或', '并', '且', '是', '有',
        '上', '下', '中', '前', '后', '左', '右', '内', '外'],
    _entityBoundaries: [...new Set(['循着', '沿着', '顺着', '寻找', '寻到', '发现', '走进', '走入', '前往', '穿过', '来到',
        '此处', '似有', '似乎', '隐约', '可见', '藏着', '循', '沿', '顺', '找', '寻', '看', '见', '闻', '听',
        '探', '入', '到', '去', '来', '在', '于', '向', '的', '了', '着', '与', '和', '或', '并', '且', '是', '有',
        '上', '下', '中', '前', '后', '左', '右', '内', '外', '自', '从', '以', '指向', '同行', '同往', '一起', '说', '道', '问', '答',
        '旁', '旁侧', '旁边', '附近', '之中', '中的', '里', '底'])].sort((a, b) => b.length - a.length),
    _modeLabels: { off: '关闭', assist: '档内辅助', save_auto: '档内自动' },
    _interactionLabels: { terminal: '终态陈列', explore: '可探索' },
    _interactionHelp: {
        terminal: '进入即生成固定终章；自由输入只回固定旧痕提示。',
        explore: '真实 AI 开场并自由续写；离开保留探索，只有主动“珍藏此境”才封存。'
    },
    _discoveryLabels: { open: '直接可见', observe: '观后可见', explore: '探寻发现' },
    _discoveryHelp: {
        open: '入口会直接出现在玩家左轨；玩家仍需显式探入。',
        observe: '入口先隐藏；玩家读过对应观签后才显现。',
        explore: '入口先隐藏；玩家在该观显式探寻后才显现。'
    },
    _tagRules: {
        clues: { label: '互动线索', inputId: 'realmClues', limit: 8, itemLength: 12, placeholder: '如：断剑；回车或顿号添加' },
        motifs: { label: '主要意象', inputId: 'realmMotifs', limit: 6, itemLength: 12, placeholder: '如：断剑、剑气；至少一项' },
        allowedThemes: { label: '可用主题', inputId: 'realmAllowedThemes', limit: 16, itemLength: 40, placeholder: '输入主题后回车添加', ai: true },
        allowedMotifs: { label: '可用意象', inputId: 'realmAllowedMotifs', limit: 32, itemLength: 12, placeholder: '输入意象后回车添加', ai: true }
    },

    _esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    },

    _clone(value) {
        return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    },

    _defaultDesign() {
        return {
            authorBlueprints: [],
            aiPolicy: {
                mode: 'off', allowedDimensions: [], allowedThemes: [], allowedMotifs: [],
                maxPassagesPerSave: 1, terminal: true
            }
        };
    },

    _sceneSnapshot(scene) {
        const stateChildren = (window.__sceneEditorState?.scenes || [])
            .filter(child => child?.parentRef === scene?.sceneId && !child?.deprecated)
            .map(child => ({ sceneId: child.sceneId || '', sceneName: child.sceneName || '' }));
        return this._clone({
            sceneId: scene?.sceneId || '',
            sceneName: scene?.sceneName || '',
            description: scene?.description || '',
            sixViews: Array.isArray(scene?.sixViews) ? scene.sixViews : [],
            historicalAura: scene?.historicalAura || {},
            children: Array.isArray(scene?.children) ? scene.children : stateChildren
        });
    },

    _evidenceOptions(scene) {
        const options = [];
        if (String(scene?.description || '').trim()) {
            options.push({ ref: 'description', label: '场景描述', text: scene.description });
        }
        for (const view of Array.isArray(scene?.sixViews) ? scene.sixViews : []) {
            if (this._dimensions.includes(view?.dimension) && String(view?.description || '').trim()) {
                options.push({ ref: `sixViews.${view.dimension}`, label: `${view.dimension}描述`, text: view.description });
            }
        }
        if (String(scene?.historicalAura?.description || '').trim()) {
            options.push({ ref: 'historicalAura.description', label: '历史渊源', text: scene.historicalAura.description });
        }
        if (Array.isArray(scene?.children) && scene.children.length) {
            options.push({
                ref: 'children', label: '子场景',
                text: scene.children.map(child => `${child?.sceneName || ''} ${child?.sceneId || ''}`).join('\n')
            });
        }
        return options;
    },

    _defaultBlueprint(sceneId) {
        const scene = typeof sceneId === 'object' && sceneId ? sceneId : {};
        const evidenceRefs = this._evidenceOptions(scene).map(item => item.ref).slice(0, 8);
        const firstPublicView = (Array.isArray(scene.sixViews) ? scene.sixViews : [])
            .find(view => this._dimensions.includes(view?.dimension) && String(view?.description || '').trim());
        return {
            passageKey: this._newPassageKey(), displayName: '', discoveryMode: 'open', entryPrompt: '', clues: [],
            interactionMode: 'terminal',
            enabled: true, dimension: firstPublicView?.dimension || '地底', theme: '', titleSuffix: '回音',
            motifs: [], atmosphere: '寒', evidenceRefs,
            scope: 'save', terminal: true
        };
    },

    _newPassageKey() {
        try {
            const bytes = new Uint8Array(8);
            globalThis.crypto.getRandomValues(bytes);
            return `realm-${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
        } catch (_) {
            return `realm-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 24);
        }
    },

    _normalizeDesign(value, scene) {
        if (value === null || value === undefined) return this._defaultDesign();
        const fallback = this._defaultDesign();
        const source = value && typeof value === 'object' ? value : {};
        const blueprints = Array.isArray(source.authorBlueprints) ? source.authorBlueprints : [];
        return {
            ...fallback,
            ...this._clone(source),
            authorBlueprints: blueprints.map(item => ({
                ...this._clone(item),
                passageKey: String(item?.passageKey || this._newPassageKey()),
                displayName: String(item?.displayName || ''),
                discoveryMode: this._discoveryLabels[item?.discoveryMode] ? item.discoveryMode : 'open',
                entryPrompt: String(item?.entryPrompt || ''),
                interactionMode: this._interactionLabels[item?.interactionMode] ? item.interactionMode : 'terminal',
                clues: Array.isArray(item?.clues) ? this._clone(item.clues) : [],
                enabled: item?.enabled !== false,
                dimension: this._dimensions.includes(item?.dimension) ? item.dimension : '地底',
                theme: String(item?.theme || ''),
                titleSuffix: this._suffixes.includes(item?.titleSuffix) ? item.titleSuffix : '回音',
                motifs: Array.isArray(item?.motifs) ? this._clone(item.motifs) : [],
                atmosphere: this._atmospheres.includes(item?.atmosphere) ? item.atmosphere : '寒',
                evidenceRefs: Array.isArray(item?.evidenceRefs)
                    ? this._clone(item.evidenceRefs)
                    : this._evidenceOptions(scene).map(option => option.ref).slice(0, 8),
                scope: 'save',
                terminal: true
            })),
            aiPolicy: {
                ...fallback.aiPolicy,
                ...this._clone(source.aiPolicy || {}),
                mode: this._modeLabels[source.aiPolicy?.mode] ? source.aiPolicy.mode : 'off',
                allowedDimensions: Array.isArray(source.aiPolicy?.allowedDimensions)
                    ? this._clone(source.aiPolicy.allowedDimensions) : [],
                allowedThemes: Array.isArray(source.aiPolicy?.allowedThemes)
                    ? this._clone(source.aiPolicy.allowedThemes) : [],
                allowedMotifs: Array.isArray(source.aiPolicy?.allowedMotifs)
                    ? this._clone(source.aiPolicy.allowedMotifs) : [],
                maxPassagesPerSave: Number(source.aiPolicy?.maxPassagesPerSave || 1),
                terminal: true
            }
        };
    },

    _title(blueprint) {
        return String(blueprint?.displayName || '').trim()
            || `${blueprint?.theme || '游境'}·${blueprint?.titleSuffix || '回音'}`;
    },

    renderHTML(scene) {
        const incoming = this._clone(scene.realmDesign ?? null);
        const fingerprint = JSON.stringify(incoming);
        let current = this._states[scene.sceneId];
        if (!current) {
            const design = this._normalizeDesign(incoming, scene);
            current = this._states[scene.sceneId] = {
                sceneId: scene._id || scene.sceneId,
                parentSceneId: scene.sceneId,
                scene: this._sceneSnapshot(scene),
                configured: incoming !== null,
                clearRequested: false,
                design,
                originalDesign: this._clone(design),
                selectedKey: design.authorBlueprints[0]?.passageKey || null,
                view: 'cards',
                step: 1,
                candidate: null,
                assistVariant: 0,
                assistLoading: false,
                undoStack: [],
                redoStack: [],
                dirty: false,
                committedFingerprint: fingerprint,
                aiOpen: false,
                advancedOpen: false,
                advancedOverride: false,
                advancedDraft: null,
                message: null
            };
        } else {
            current.scene = this._sceneSnapshot(scene);
            current.sceneId = scene._id || scene.sceneId;
            if (!current.dirty && current.committedFingerprint !== fingerprint) {
                current.design = this._normalizeDesign(incoming, scene);
                current.originalDesign = this._clone(current.design);
                current.configured = incoming !== null;
                current.clearRequested = false;
                current.undoStack = [];
                current.redoStack = [];
                current.candidate = null;
                current.advancedDraft = null;
                current.advancedOverride = false;
                current.committedFingerprint = fingerprint;
                if (!current.design.authorBlueprints.some(item => item.passageKey === current.selectedKey)) {
                    current.selectedKey = current.design.authorBlueprints[0]?.passageKey || null;
                    current.view = 'cards';
                }
            }
        }
        return `<div id="realmDesignEditor" data-scene-id="${this._esc(scene.sceneId)}" tabindex="-1"
            onclick="SceneRealmEditor.handleClick(event)"
            onchange="SceneRealmEditor.handleChange(event)"
            oninput="SceneRealmEditor.handleInput(event)"
            onkeydown="SceneRealmEditor.handleKeydown(event)">${this._renderBody(current)}</div>`;
    },

    _renderBody(current) {
        const design = current.design || this._defaultDesign();
        const ai = design.aiPolicy || this._defaultDesign().aiPolicy;
        const count = Array.isArray(design.authorBlueprints) ? design.authorBlueprints.length : 0;
        const summary = current.configured
            ? `作者游境 ${count} 份 · 游玩AI ${this._modeLabels[ai.mode] || '关闭'} · 每档 AI 上限 ${ai.maxPassagesPerSave}`
            : '未配置 · 保存其它属性不会创建游境设计';
        const history = (current.undoStack.length || current.redoStack.length) ? `
            <div class="realm-history" aria-label="游境编辑历史">
                <button type="button" class="btn btn-sm btn-secondary" id="realmUndo" data-realm-command="undo"
                    ${current.undoStack.length ? '' : 'disabled'} title="撤销上一项游境编辑 (Ctrl+Z)">↩ 撤销</button>
                <button type="button" class="btn btn-sm btn-secondary" id="realmRedo" data-realm-command="redo"
                    ${current.redoStack.length ? '' : 'disabled'} title="重做下一项游境编辑 (Ctrl+Y)">↪ 重做</button>
                <span>只撤销本地设计；页面顶部撤销仍用于已保存场景。</span>
            </div>` : '';
        const status = current.message || {};
        return `
            <div class="realm-design-summary" id="realmDesignSummary">${this._esc(summary)}</div>
            ${history}
            ${!current.configured ? `
                <div class="realm-empty" id="realmDesignEmpty">
                    <p>尚无游境设计。可生成作者草稿，也可手写作者图纸；游玩 AI 规则另行配置。</p>
                    <div class="realm-design-toolbar">
                        <button type="button" class="btn btn-sm btn-primary" id="realmDesignEnable" data-realm-command="new">新建作者游境</button>
                        <button type="button" class="btn btn-sm btn-secondary" id="realmAssistPreview" data-realm-command="assist-preview">生成作者草稿</button>
                        <button type="button" class="btn btn-sm btn-secondary" id="realmDesignEnableAi" data-realm-command="enable-ai">配置游玩AI规则</button>
                    </div>
                </div>
                ${this._renderAssistCandidate(current)}` : `
                <div id="realmDesignFields">
                    <div class="realm-design-toolbar">
                        <button type="button" class="btn btn-sm btn-primary" id="realmDesignNew" data-realm-command="new">＋ 新建作者游境</button>
                        <button type="button" class="btn btn-sm btn-secondary" id="realmDesignShowAi" data-realm-command="show-ai">游玩 AI 规则</button>
                        <button type="button" class="btn btn-sm btn-danger" id="realmDesignClear" data-realm-command="clear">清空游境设计</button>
                    </div>
                    ${current.view === 'editor' && this._selectedBlueprint(current)
                        ? this._renderEditor(current)
                        : this._renderCards(current)}
                    ${this._renderAssistCandidate(current)}
                    ${this._renderAiRules(current)}
                    ${this._renderAdvanced(current)}
                </div>`}
            <div id="realmDesignStatus" class="realm-design-status" data-error="${status.isError ? 'true' : 'false'}" aria-live="polite">
                <span>${this._esc(status.text || '')}</span>${status.code ? ` <code>${this._esc(status.code)}</code>` : ''}
            </div>
            <div id="realmValidationIssues" class="realm-validation-issues" aria-live="polite"></div>`;
    },

    _renderCards(current) {
        const blueprints = current.design.authorBlueprints || [];
        return `<section class="realm-card-list" id="realmBlueprintCards" aria-label="作者游境卡片列表">
            <div class="realm-section-heading"><strong>作者游境</strong><span>每张卡片都可独立编辑、复制、停用与预览。</span>
                <button type="button" class="btn btn-sm btn-secondary" id="realmAssistPreview" data-realm-command="assist-preview">生成作者草稿</button>
            </div>
            ${blueprints.length ? blueprints.map((blueprint, index) => this._renderCard(current, blueprint, index)).join('') : `
                <div class="realm-empty-inline">尚未建立作者游境；AI 规则可独立保存。</div>`}
        </section>`;
    },

    _renderCard(current, blueprint, index) {
        const key = blueprint.passageKey;
        const selected = current.selectedKey === key;
        const total = current.design.authorBlueprints.length;
        return `<article class="realm-blueprint-card${selected ? ' is-selected' : ''}${blueprint.enabled ? '' : ' is-disabled'}"
            data-passage-key="${this._esc(key)}" aria-label="作者游境 ${this._esc(this._title(blueprint))}">
            <div class="realm-card-title"><strong>${this._esc(this._title(blueprint))}</strong><span>${blueprint.enabled ? '已启用' : '已停用'}</span></div>
            <div class="realm-card-meta">${this._esc(blueprint.dimension)} · ${this._esc(this._discoveryLabels[blueprint.discoveryMode] || '直接可见')} · ${this._esc(this._interactionLabels[blueprint.interactionMode] || '终态陈列')}</div>
            ${current.pendingDeleteKey === key ? `<div class="realm-delete-confirm" role="group" aria-label="确认删除 ${this._esc(this._title(blueprint))}">
                <span>只删除这张作者图纸；已封存游境不受影响。保存后才生效。</span>
                <button type="button" class="btn btn-sm btn-danger" data-realm-command="confirm-delete" data-passage-key="${this._esc(key)}">确认删除</button>
                <button type="button" class="btn btn-sm btn-secondary" data-realm-command="cancel-delete" data-passage-key="${this._esc(key)}">取消</button>
            </div>` : `
            <div class="realm-card-actions">
                <button type="button" class="btn btn-sm btn-secondary" data-realm-command="edit" data-passage-key="${this._esc(key)}">编辑</button>
                <button type="button" class="btn btn-sm btn-secondary" data-realm-command="duplicate" data-passage-key="${this._esc(key)}">复制</button>
                <button type="button" class="btn btn-sm btn-secondary" data-realm-command="toggle" data-passage-key="${this._esc(key)}">${blueprint.enabled ? '停用' : '启用'}</button>
                <button type="button" class="btn btn-sm" data-realm-command="preview" data-passage-key="${this._esc(key)}">预览</button>
                <button type="button" class="btn btn-sm btn-danger" data-realm-command="delete" data-passage-key="${this._esc(key)}">删除</button>
                <button type="button" class="btn btn-sm realm-order-button" data-realm-command="move" data-direction="-1" data-passage-key="${this._esc(key)}"
                    ${index === 0 ? 'disabled' : ''} aria-label="上移 ${this._esc(this._title(blueprint))}">↑</button>
                <button type="button" class="btn btn-sm realm-order-button" data-realm-command="move" data-direction="1" data-passage-key="${this._esc(key)}"
                    ${index === total - 1 ? 'disabled' : ''} aria-label="下移 ${this._esc(this._title(blueprint))}">↓</button>
            </div>`}
        </article>`;
    },

    _renderEditor(current) {
        const blueprint = this._selectedBlueprint(current);
        return `<section class="realm-step-editor" id="realmStepEditor" data-step="${current.step}" aria-label="三步游境编辑">
            <div class="realm-editor-heading">
                <button type="button" class="btn btn-sm btn-secondary" id="realmBackToCards" data-realm-command="back">← 返回卡片列表</button>
                <strong>${this._esc(this._title(blueprint))}</strong>
                <button type="button" class="btn btn-sm btn-secondary" id="realmAssistPreview" data-realm-command="assist-preview">生成作者草稿</button>
            </div>
            <div class="realm-step-nav" role="group" aria-label="编辑步骤">
                ${[['1', '基础'], ['2', '发现'], ['3', '预览']].map(([step, label]) => `
                    <button type="button" class="realm-step-button${current.step === Number(step) ? ' is-active' : ''}"
                        id="realmStep${step}" data-realm-command="step" data-step="${step}"
                        aria-current="${current.step === Number(step) ? 'step' : 'false'}">${step}. ${label}</button>`).join('')}
            </div>
            ${current.step === 1 ? this._renderBasicStep(current, blueprint) : ''}
            ${current.step === 2 ? this._renderDiscoveryStep(current, blueprint) : ''}
            ${current.step === 3 ? this._renderPreviewStep(current, blueprint) : ''}
            <div class="realm-step-footer">
                ${current.step > 1 ? '<button type="button" class="btn btn-sm btn-secondary" data-realm-command="step" data-step="' + (current.step - 1) + '">上一步</button>' : ''}
                ${current.step < 3 ? '<button type="button" class="btn btn-sm btn-primary" id="realmNextStep" data-realm-command="step" data-step="' + (current.step + 1) + '">下一步</button>' : ''}
            </div>
        </section>`;
    },

    _renderBasicStep(current, blueprint) {
        const publicDimensions = new Set(this._evidenceOptions(current.scene)
            .filter(item => item.ref.startsWith('sixViews.')).map(item => item.ref.slice('sixViews.'.length)));
        return `<div class="realm-step-panel" data-step-panel="1">
            <label>游境名称<input class="form-input" id="realmDisplayName" data-realm-field="displayName" maxlength="24"
                value="${this._esc(blueprint.displayName || '')}" placeholder="玩家看到的名字；缺省使用机器题名"></label>
            <label>挂在哪一观<select class="form-input" id="realmDimension" data-realm-field="dimension">
                ${this._dimensions.map(item => {
                    const unavailable = !publicDimensions.has(item) && item !== blueprint.dimension;
                    return `<option value="${item}" ${item === blueprint.dimension ? 'selected' : ''} ${unavailable ? 'disabled' : ''}>${item}${unavailable ? '（暂无公开内容）' : ''}</option>`;
                }).join('')}
            </select></label>
            <div class="realm-hint">没有公开描述的六观不可挂接；请先补齐该观内容。</div>
            <label>盒内方式<select class="form-input" id="realmInteractionMode" data-realm-field="interactionMode">
                ${Object.entries(this._interactionLabels).map(([value, label]) => `<option value="${value}" ${value === (blueprint.interactionMode || 'terminal') ? 'selected' : ''}>${label}</option>`).join('')}
            </select></label>
            <div class="realm-discovery-help" id="realmInteractionHelp">${this._esc(this._interactionHelp[blueprint.interactionMode || 'terminal'])}</div>
            <label>入口提示<input class="form-input" id="realmEntryPrompt" data-realm-field="entryPrompt" maxlength="80"
                value="${this._esc(blueprint.entryPrompt || '')}" placeholder="循着潭底剑气下行"></label>
            <label>稳定标识<input class="form-input" id="realmPassageKey" readonly value="${this._esc(blueprint.passageKey)}"
                title="机器生成；改名、编辑与撤销都不会改变"></label>
            <div class="realm-hint">稳定标识由机器生成。改名不换标识；复制件会另得新标识。</div>
            <label class="realm-inline"><input type="checkbox" id="realmAuthorEnabledCheckbox" data-realm-field="enabled"
                ${blueprint.enabled ? 'checked' : ''}> 启用这张作者游境</label>
        </div>`;
    },

    _renderDiscoveryStep(current, blueprint) {
        return `<div class="realm-step-panel" data-step-panel="2">
            <label>发现方式<select class="form-input" id="realmDiscoveryMode" data-realm-field="discoveryMode">
                ${Object.entries(this._discoveryLabels).map(([value, label]) => `<option value="${value}" ${value === blueprint.discoveryMode ? 'selected' : ''}>${label}</option>`).join('')}
            </select></label>
            <div class="realm-discovery-help" id="realmDiscoveryHelp">${this._esc(this._discoveryHelp[blueprint.discoveryMode])}</div>
            <div class="realm-field-label">互动线索 <span>最多 8 项，每项不超过 12 字</span></div>
            ${this._tagEditor('clues', blueprint.clues || [])}
            <div class="realm-field-label">主要意象 <span>1–6 项；必须逐字命中所选证据</span></div>
            ${this._tagEditor('motifs', blueprint.motifs || [])}
            ${this._renderSuggestions('motifs', blueprint.motifs || [], current)}
            <label>氛围<select class="form-input" id="realmAtmosphere" data-realm-field="atmosphere">
                ${this._atmospheres.map(item => `<option value="${item}" ${item === blueprint.atmosphere ? 'selected' : ''}>${item}</option>`).join('')}
            </select></label>
        </div>`;
    },

    _renderPreviewStep(current, blueprint) {
        return `<div class="realm-step-panel" data-step-panel="3">
            <div class="realm-section-heading"><strong>玩家预览</strong><span>纯本地草稿样式；不调用 AI，不创建游境、发现或珠子。</span></div>
            ${this._renderPlayerPreview(current, blueprint)}
            <fieldset class="realm-evidence-picker"><legend>证据来源（已自动预选）</legend>
                ${this._evidenceOptions(current.scene).length ? this._evidenceOptions(current.scene).map((option, index) => `
                    <label for="realmEvidence-${index}"><input type="checkbox" id="realmEvidence-${index}" data-evidence-ref="${this._esc(option.ref)}"
                        ${(blueprint.evidenceRefs || []).includes(option.ref) ? 'checked' : ''}> ${this._esc(option.label)}</label>`).join('')
                    : '<span>当前场景没有可引用材料，请先补场景描述或六观。</span>'}
            </fieldset>
            <input type="hidden" id="realmEvidenceRefs" value="${this._esc((blueprint.evidenceRefs || []).join(','))}">
            <button type="button" class="btn btn-sm btn-secondary" id="realmDesignValidate" data-realm-command="validate">校验证据与设计</button>
            <div class="realm-hint">校验复用现有作者预览 API；只在点击时请求，不保存图纸。</div>
        </div>`;
    },

    _renderPlayerPreview(current, blueprint) {
        const title = this._title(blueprint);
        const view = (current.scene.sixViews || []).find(item => item.dimension === blueprint.dimension);
        const clue = blueprint.entryPrompt || (blueprint.clues || [])[0] || (blueprint.motifs || [])[0] || '此处似乎另有动静';
        const action = blueprint.discoveryMode === 'observe' ? '观察此观' : blueprint.discoveryMode === 'explore' ? '循此探寻' : `探入·${title}`;
        return `<div class="realm-player-preview" id="realmPlayerPreview" data-preview-only="true" data-passage-key="${this._esc(blueprint.passageKey)}">
            <div class="realm-preview-rail" aria-label="玩家左轨预览">
                <span class="realm-preview-caption">六观</span>
                <button type="button" class="realm-preview-sign is-active" data-realm-command="preview-action">${this._esc(blueprint.dimension)}</button>
                ${blueprint.enabled ? `<button type="button" class="realm-preview-entry" data-realm-command="preview-action">
                    <span>◇ ${this._esc(title)}</span><small>${blueprint.discoveryMode === 'open' ? '探入' : '发现后显现'}</small>
                </button>` : '<span class="realm-preview-disabled">停用后，新档不再显示此入口</span>'}
            </div>
            <div class="realm-preview-detail">
                <span class="realm-preview-caption">观签</span>
                <strong>${this._esc(blueprint.dimension)}</strong>
                <p>${this._esc(view?.description || '这一观尚无公开描述。')}</p>
                <button type="button" class="btn btn-sm" data-realm-command="preview-action">${this._esc(action)}</button>
                <div class="realm-preview-hint"><span>轻提示</span><p>你注意到：${this._esc(clue)}</p>
                    <button type="button" class="btn btn-sm btn-secondary" data-realm-command="preview-action">循迹探入</button>
                </div>
            </div>
        </div>`;
    },

    _tagEditor(kind, values) {
        const rule = this._tagRules[kind];
        return `<div class="realm-tag-editor" data-tag-kind="${kind}">
            <div class="realm-tags" id="${rule.inputId}Tags">
                ${values.map(value => `<span class="realm-tag">${this._esc(value)}<button type="button"
                    data-realm-command="remove-tag" data-tag-kind="${kind}" data-value="${this._esc(value)}"
                    aria-label="删除${rule.label} ${this._esc(value)}">×</button></span>`).join('') || '<span class="realm-tags-empty">暂无标签</span>'}
            </div>
            <div class="realm-tag-entry">
                <input class="form-input" id="${rule.inputId}" data-tag-input="${kind}" maxlength="${rule.itemLength + 1}"
                    placeholder="${this._esc(rule.placeholder)}" aria-label="添加${rule.label}">
                <button type="button" class="btn btn-sm btn-secondary" data-realm-command="add-tag" data-tag-kind="${kind}">添加</button>
            </div>
        </div>`;
    },

    _suggestionItems(target, existing = [], current = this._current()) {
        const scene = current?.scene || {};
        const views = (scene.sixViews || []).map(view => String(view?.description || '').trim()).filter(Boolean);
        const texts = views.length ? views : [String(scene.description || '').trim()].filter(Boolean);
        const words = [];
        const push = value => {
            const text = String(value || '').trim().replace(/^[的了与和及或而在有是]+|[的了与和及或而在有是]+$/g, '');
            const length = Array.from(text).length;
            if (length < 2 || length > 12 || /^(此地|这里|场景|描述|似乎|仿佛|一个|一处|可以|已经|没有)$/.test(text)) return;
            if (!words.includes(text)) words.push(text);
        };
        if (target === 'allowedThemes') push(scene.sceneName);
        for (const text of texts) {
            try {
                const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
                const parts = [...segmenter.segment(text)].filter(part => part.isWordLike);
                const singleStops = new Set(['的', '了', '与', '和', '及', '或', '而', '在', '有', '是', '上', '下', '中']);
                for (let index = 0; index < parts.length; index += 1) {
                    const word = parts[index].segment;
                    push(word);
                    const next = parts[index + 1]?.segment || '';
                    if (Array.from(word).length === 1 && Array.from(next).length === 1
                        && !singleStops.has(word) && !singleStops.has(next)) push(`${word}${next}`);
                }
            } catch (_) {
                for (const part of text.split(/[\s，。；！？、：,.!?;:]|[与和及或]/)) {
                    if (Array.from(part).length <= 6) push(part);
                }
            }
        }
        for (const blueprint of current?.design?.authorBlueprints || []) {
            if (target === 'allowedThemes') push(blueprint.theme);
            else for (const motif of blueprint.motifs || []) push(motif);
        }
        return words.filter(word => !existing.includes(word)).slice(0, 10);
    },

    _renderSuggestions(target, existing, current = this._current()) {
        const suggestions = this._suggestionItems(target, existing, current);
        return `<div class="realm-suggestions" data-suggestions-for="${target}"><span>从六观提取建议（点击才加入）：</span>
            ${suggestions.length ? suggestions.map(value => `<button type="button" class="realm-suggestion"
                data-realm-command="add-suggestion" data-tag-kind="${target}" data-value="${this._esc(value)}">＋${this._esc(value)}</button>`).join('')
                : '<em>暂无新建议</em>'}
        </div>`;
    },

    _renderAiRules(current) {
        const ai = current.design.aiPolicy;
        const publicDimensions = new Set(this._evidenceOptions(current.scene)
            .filter(item => item.ref.startsWith('sixViews.')).map(item => item.ref.slice('sixViews.'.length)));
        return `<details class="realm-design-section" id="realmAiDetails" ${current.aiOpen ? 'open' : ''}
            ontoggle="SceneRealmEditor.aiToggled(this)">
            <summary>游玩 AI 规则 <span>${this._esc(this._modeLabels[ai.mode])}</span></summary>
            <div class="realm-ai-body">
                <label>档内生成方式<select class="form-input" id="realmAiMode" data-ai-field="mode">
                    ${Object.entries(this._modeLabels).map(([value, label]) => `<option value="${value}" ${value === ai.mode ? 'selected' : ''}>${label}</option>`).join('')}
                </select></label>
                <div class="realm-field-label">游玩时允许生成的六观 <span>无公开内容的维度不可选</span></div>
                <div class="realm-dimension-chips" id="realmAllowedDimensions" aria-label="允许生成的六观">
                    ${this._dimensions.map(dimension => {
                        const available = publicDimensions.has(dimension);
                        const active = (ai.allowedDimensions || []).includes(dimension);
                        return `<button type="button" class="realm-chip${active ? ' is-active' : ''}" data-realm-command="toggle-ai-dimension"
                            data-value="${dimension}" aria-pressed="${active ? 'true' : 'false'}" ${available ? '' : 'disabled'}
                            title="${available ? `允许或禁止在${dimension}生成` : `${dimension}没有公开描述，请先补齐六观内容`}">${dimension}${available ? '' : '（无内容）'}</button>`;
                    }).join('')}
                </div>
                <div class="realm-field-label">可用主题 <span>仅约束档内游玩 AI，不限制作者草稿</span></div>
                ${this._tagEditor('allowedThemes', ai.allowedThemes || [])}
                ${this._renderSuggestions('allowedThemes', ai.allowedThemes || [], current)}
                <div class="realm-field-label">可用意象 <span>仅约束档内游玩 AI，不限制作者草稿</span></div>
                ${this._tagEditor('allowedMotifs', ai.allowedMotifs || [])}
                ${this._renderSuggestions('allowedMotifs', ai.allowedMotifs || [], current)}
                <label>每档 AI 生成上限 <span class="realm-label-note">不含作者图纸</span>
                    <input type="number" min="1" max="16" class="form-input" id="realmMaxPassages" data-ai-field="maxPassagesPerSave"
                        value="${this._esc(ai.maxPassagesPerSave)}"></label>
                <div class="realm-design-toolbar">
                    <button type="button" class="btn btn-sm btn-secondary" id="realmCompleteAiRules" data-realm-command="complete-ai-rules">补全游玩AI规则</button>
                </div>
                <div class="realm-hint">这里只用于玩家游玩时的档内生成，不限制作者草稿；mode 只管理运行时行为。</div>
            </div>
        </details>`;
    },

    _authorDimensions(current, candidate = current?.candidate) {
        const declared = candidate?.authorTarget?.allowedDimensions;
        if (Array.isArray(declared) && declared.length) return declared;
        const selected = this._selectedBlueprint(current);
        if (selected) return [selected.dimension];
        return this._evidenceOptions(current.scene)
            .filter(item => item.ref.startsWith('sixViews.')).map(item => item.ref.slice('sixViews.'.length));
    },

    _renderAssistCandidate(current) {
        if (!current.candidate) {
            return '<div id="realmAssistCandidate" class="realm-candidate" hidden></div>';
        }
        const candidate = current.candidate;
        const authorDimensions = this._authorDimensions(current, candidate);
        const issueText = (field, value = '') => (candidate.issues || []).find(issue => issue.field === field
            && (!value || issue.value === value));
        const sourcesFor = (kind, value) => {
            const list = kind === 'motifs' ? candidate.motifEvidence : candidate.clueEvidence;
            return (list || []).find(item => item.value === value)?.sources || [];
        };
        const renderItems = kind => {
            const label = kind === 'motifs' ? '意象' : '线索';
            const values = candidate[kind] || [];
            return `<div class="realm-candidate-kind" data-candidate-kind="${kind}">
                <div class="realm-field-label">${label}与逐项证据 <span>无证据项须删除或替换</span></div>
                ${values.length ? values.map((value, index) => {
                    const issue = issueText(kind, value);
                    const sources = sourcesFor(kind, value);
                    return `<div class="realm-candidate-item${issue ? ' has-issue' : ''}" data-candidate-value="${this._esc(value)}">
                        <div class="realm-candidate-item-heading"><strong>${this._esc(value)}</strong>
                            <button type="button" class="btn btn-sm btn-danger" data-realm-command="candidate-remove-tag"
                                data-candidate-kind="${kind}" data-candidate-index="${index}">删除</button></div>
                        ${sources.length ? `<ul class="realm-evidence-excerpts">${sources.map(source => `<li><code>${this._esc(source.ref)}</code><span>“${this._esc(source.excerpt)}”</span></li>`).join('')}</ul>`
                            : '<div class="realm-evidence-missing">无可用原文摘录</div>'}
                        ${issue ? `<div class="realm-candidate-issue"><span>${this._esc(issue.message)}</span> <code>${this._esc(issue.code)}</code>
                            <div class="realm-candidate-replace"><input class="form-input" id="realmCandidateReplace-${kind}-${index}"
                                data-candidate-replace-input="${kind}" data-candidate-index="${index}" maxlength="12" placeholder="替换为证据中的词">
                                <button type="button" class="btn btn-sm btn-secondary" data-realm-command="candidate-replace-tag"
                                    data-candidate-kind="${kind}" data-candidate-index="${index}">替换</button></div></div>` : ''}
                    </div>`;
                }).join('') : `<div class="realm-tags-empty">暂无${label}</div>`}
                <div class="realm-tag-entry"><input class="form-input" id="realmCandidateAdd-${kind}" data-candidate-tag-input="${kind}"
                    maxlength="13" placeholder="添加${label}后回车"><button type="button" class="btn btn-sm btn-secondary"
                        data-realm-command="candidate-add-tag" data-candidate-kind="${kind}">添加${label}</button></div>
            </div>`;
        };
        const promptIssue = issueText('entryPrompt');
        const themeIssue = issueText('theme');
        return `<div id="realmAssistCandidate" class="realm-candidate">
            <div class="realm-section-heading"><strong>${this._esc(this._title(candidate))}</strong><span>AI 作者草稿：只改本预览，不改卡片；采用≠保存。</span></div>
            <label>游境名称<input class="form-input" id="realmCandidateDisplayName" data-candidate-field="displayName" maxlength="24"
                value="${this._esc(candidate.displayName || '')}"></label>
            <div class="realm-grid">
                <label>六观<select class="form-input" id="realmCandidateDimension" data-candidate-field="dimension">
                    ${authorDimensions.map(value => `<option value="${value}" ${value === candidate.dimension ? 'selected' : ''}>${value}</option>`).join('')}
                </select></label>
                <label>发现方式<select class="form-input" id="realmCandidateDiscoveryMode" data-candidate-field="discoveryMode">
                    ${Object.entries(this._discoveryLabels).map(([value, label]) => `<option value="${value}" ${value === candidate.discoveryMode ? 'selected' : ''}>${label}</option>`).join('')}
                </select></label>
            </div>
            <label>入口提示<textarea class="form-textarea" id="realmCandidateEntryPrompt" data-candidate-field="entryPrompt" maxlength="80" rows="2">${this._esc(candidate.entryPrompt || '')}</textarea></label>
            ${promptIssue ? `<div class="realm-candidate-issue"><span>${this._esc(promptIssue.message)}</span> <code>${this._esc(promptIssue.code)}</code></div>` : ''}
            ${renderItems('motifs')}
            ${renderItems('clues')}
            <div class="realm-grid">
                <div><label for="realmCandidateTheme">主题</label><input class="form-input" id="realmCandidateTheme" data-candidate-field="theme" maxlength="40" value="${this._esc(candidate.theme || '')}">
                    ${themeIssue ? `<div class="realm-candidate-issue" id="realmCandidateThemeIssue"><span>${this._esc(themeIssue.message)}</span> <code>${this._esc(themeIssue.code)}</code></div>` : ''}</div>
                <label>题名尾缀<select class="form-input" id="realmCandidateTitleSuffix" data-candidate-field="titleSuffix">
                    ${this._suffixes.map(value => `<option value="${value}" ${value === candidate.titleSuffix ? 'selected' : ''}>${value}</option>`).join('')}
                </select></label>
                <label>氛围<select class="form-input" id="realmCandidateAtmosphere" data-candidate-field="atmosphere">
                    ${this._atmospheres.map(value => `<option value="${value}" ${value === candidate.atmosphere ? 'selected' : ''}>${value}</option>`).join('')}
                </select></label>
            </div>
            <div class="realm-design-toolbar">
                <button type="button" class="btn btn-sm btn-secondary" id="realmAssistRegenerate" data-realm-command="assist-preview">换一稿</button>
                <button type="button" class="btn btn-sm btn-secondary" id="realmAssistDiscard" data-realm-command="assist-discard">放弃</button>
                <button type="button" class="btn btn-sm btn-primary" id="realmAssistApply" data-realm-command="assist-apply" ${candidate.adoptable ? '' : 'disabled'}>采用到当前卡片（仍需保存）</button>
            </div>
            <div class="realm-hint">${candidate.adoptable ? '证据映射完整；采用前还会机器复核。' : `有 ${(candidate.issues || []).length} 项未通过证据校验，清理后才可采用。`}</div>
        </div>`;
    },

    _renderAdvanced(current) {
        const blueprint = this._selectedBlueprint(current);
        const json = current.advancedDraft ?? JSON.stringify(current.design, null, 2);
        return `<details class="realm-design-section" id="realmAdvancedDetails" ${current.advancedOpen ? 'open' : ''}
            ontoggle="SceneRealmEditor.advancedToggled(this)">
            <summary>高级字段与 JSON</summary>
            ${blueprint ? `<div class="realm-grid">
                <label>主题（缺省取游境名称）<input class="form-input" id="realmTheme" data-realm-field="theme"
                    value="${this._esc(blueprint.theme || '')}"></label>
                <label>题名尾缀<select class="form-input" id="realmTitleSuffix" data-realm-field="titleSuffix">
                    ${this._suffixes.map(item => `<option value="${item}" ${item === blueprint.titleSuffix ? 'selected' : ''}>${item}</option>`).join('')}
                </select></label>
            </div>` : '<div class="realm-hint">选中一张作者游境后，可编辑其高级字段。</div>'}
            <div class="realm-hint">所有图纸均在存档内生效；terminal=true 仍表示终态游境，interactionMode 单独选择陈列或可探索。</div>
            <label class="realm-inline"><input type="checkbox" id="realmUseAdvancedJson" data-advanced-override
                ${current.advancedOverride ? 'checked' : ''}> 保存时以高级 JSON 为准</label>
            <textarea class="form-textarea realm-json" id="realmAdvancedJson" rows="10" spellcheck="false"
                aria-label="高级游境 JSON">${this._esc(json)}</textarea>
        </details>`;
    },

    _trimEntityPrefix(value) {
        let result = value;
        let changed = true;
        while (changed) {
            changed = false;
            for (const prefix of this._entityPrefixes) {
                if (result.startsWith(prefix) && result.length > prefix.length) {
                    result = result.slice(prefix.length);
                    changed = true;
                }
            }
        }
        return result;
    },

    _longestReasonableEntity(value, generic, maxLength = 12) {
        let result = String(value || '').replace(/^[\s，。；！？、：,.!?;:]+|[\s，。；！？、：,.!?;:]+$/g, '');
        if (this._compoundPlaceWords.has(result)) return result;
        for (const boundary of this._entityBoundaries) {
            const index = result.lastIndexOf(boundary);
            if (index < 0) continue;
            const next = result.slice(index + boundary.length).replace(/^[\s，。；！？、：,.!?;:]+/, '');
            if (next) result = next;
            if (this._compoundPlaceWords.has(result)) return result;
        }
        result = this._trimEntityPrefix(result).replace(/[的了与和及或而在有是，。；！？、：,.!?;:\s]+$/g, '');
        const length = Array.from(result).length;
        if (length < 2 || length > maxLength || generic.has(result)) return '';
        return result;
    },

    _entryPromptEntities(entryPrompt) {
        let source = String(entryPrompt || '');
        for (const term of this._genericRealmTerms) source = source.split(term).join('　');
        const generic = new Set(['真人', '道人', '仙人', '老人', '老者', '少女', '少年', '男子', '女子', '妇人', '孩童',
            '宗', '派', '村', '镇', '城', '庐', '阁', '楼', '宫', '殿', '寺', '庙', '宅', '院', '铺', '坊', '舍', '居',
            '斋', '苑', '祠', '堡', '寨', '府', '塔', '亭']);
        const entities = new Set();
        const clauses = source.split(/[，。；！？、：,.!?;:\n]+/).map(item => item.trim()).filter(Boolean);
        for (const clause of clauses) {
            for (const match of clause.matchAll(this._compoundPlacePattern)) {
                const candidate = this._longestReasonableEntity(match[1], generic);
                if (candidate) entities.add(candidate);
            }
            for (const suffix of this._entitySuffixes) {
                let from = 0;
                while (from < clause.length) {
                    const found = clause.indexOf(suffix, from);
                    if (found < 0) break;
                    const prefix = clause.slice(Math.max(0, found - 8), found);
                    let specific = '';
                    for (let size = Math.min(8, prefix.length); size >= 0 && !specific; size -= 1) {
                        const candidate = this._longestReasonableEntity(`${prefix.slice(prefix.length - size)}${suffix}`, generic);
                        if (candidate) specific = candidate;
                    }
                    if (specific) entities.add(specific);
                    from = found + suffix.length;
                }
            }
            for (const match of clause.matchAll(this._humanActionPattern)) {
                const candidate = this._longestReasonableEntity(match[1], generic, 6);
                if (candidate) entities.add(candidate);
            }
            for (const match of clause.matchAll(this._meetingPattern)) {
                const candidate = this._longestReasonableEntity(match[1], generic, 6);
                if (candidate) entities.add(candidate);
            }
            for (const match of clause.matchAll(this._companionPattern)) {
                const candidate = this._longestReasonableEntity(match[1], generic, 6);
                if (candidate) entities.add(candidate);
            }
        }
        return [...entities];
    },

    _themeEvidenceTerms(refs, evidence, motifEvidence, clueEvidence) {
        const terms = new Set();
        for (const item of [...motifEvidence, ...clueEvidence]) {
            const length = Array.from(item.value || '').length;
            if (item.sources.length && length >= 2 && length <= 12) terms.add(item.value);
        }
        const compoundWords = new Set(['断剑', '残刃', '石床', '旧灯', '剑气', '薄冰', '寒潭', '人影', '石阶', '浅痕', '旧锋',
            '旧痕', '潭底', '沉响', '回音', '余光', '洗剑池', '青碧石床', '水下旧锋']);
        const stop = new Set(['此地', '这里', '场景', '描述', '似乎', '仿佛', '一个', '一处', '可以', '已经', '没有',
            '穿过', '照着', '往来', '寻找', '循着', '沿着', '下行', '位于', '弥漫', '闪烁', '倒映', '延伸', '回荡',
            '覆盖', '露出', '留下', '形成', '以及', '因为', '所以', '但是', '只是', '仍然', '缓缓', '静静', '悄悄', '沉着', '偶有']);
        for (const ref of refs) {
            const text = evidence.get(ref) || '';
            if (!text) continue;
            for (const word of compoundWords) if (text.includes(word)) terms.add(word);
            try {
                const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
                for (const part of segmenter.segment(text)) {
                    if (!part.isWordLike) continue;
                    const length = Array.from(part.segment).length;
                    if (length >= 2 && length <= 12 && !stop.has(part.segment)) terms.add(part.segment);
                }
            } catch (_) { /* 与后端一致：候选项和受控完整词仍可用。 */ }
        }
        return [...terms].sort((a, b) => Array.from(b).length - Array.from(a).length);
    },

    _completelyCoveredByEvidenceTerms(theme, terms) {
        const chars = Array.from(theme);
        const reachable = Array(chars.length + 1).fill(false);
        reachable[0] = true;
        for (let index = 0; index < chars.length; index += 1) {
            if (!reachable[index]) continue;
            for (const term of terms) {
                const part = Array.from(term);
                if (!part.length || index + part.length > chars.length) continue;
                if (chars.slice(index, index + part.length).join('') === term) reachable[index + part.length] = true;
            }
        }
        return reachable[chars.length];
    },

    _themeHasEvidence(theme, refs, evidence, motifEvidence, clueEvidence) {
        const citedText = refs.map(ref => evidence.get(ref) || '').join('\n');
        if (citedText.includes(theme)) return true;
        return this._completelyCoveredByEvidenceTerms(theme,
            this._themeEvidenceTerms(refs, evidence, motifEvidence, clueEvidence));
    },

    _refreshCandidateReport() {
        const current = this._current();
        const candidate = current?.candidate;
        if (!candidate) return null;
        const options = this._evidenceOptions(current.scene);
        const evidence = new Map(options.map(item => [item.ref, item.text]));
        const refs = Array.isArray(candidate.evidenceRefs) ? candidate.evidenceRefs : [];
        const issues = [];
        for (const ref of refs) {
            if (!String(evidence.get(ref) || '').trim()) issues.push({ field: 'evidenceRefs', value: ref,
                code: 'EVIDENCE_REF_NOT_FOUND', message: `来源 ${ref} 不在当前真实 Scene 证据中，请重新选择。` });
        }
        const citedText = refs.map(ref => evidence.get(ref) || '').join('\n');
        if (!this._authorDimensions(current, candidate).includes(candidate.dimension)) {
            issues.push({ field: 'dimension', value: candidate.dimension, code: 'DIMENSION_NOT_ALLOWED',
                message: `六观「${candidate.dimension}」超出当前卡片或公开六观的作者目标。` });
        }
        const sourcesFor = value => refs.flatMap(ref => {
            if (!value) return [];
            const text = evidence.get(ref) || '';
            const index = text.indexOf(value);
            if (index < 0) return [];
            const start = Math.max(0, index - 28);
            const end = Math.min(text.length, index + value.length + 36);
            return [{ ref, excerpt: `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}` }];
        });
        candidate.motifEvidence = (candidate.motifs || []).map(value => ({ value, sources: sourcesFor(value) }));
        candidate.clueEvidence = (candidate.clues || []).map(value => ({ value, sources: sourcesFor(value) }));
        for (const [kind, values, limit] of [['motifs', candidate.motifs || [], 6], ['clues', candidate.clues || [], 8]]) {
            const invalidIndex = values.findIndex(value => typeof value !== 'string' || !value.trim() || Array.from(value).length > 12);
            const duplicateIndex = values.findIndex((value, index) => values.indexOf(value) !== index);
            const hasInvalid = invalidIndex >= 0 || duplicateIndex >= 0;
            const offending = invalidIndex >= 0 ? values[invalidIndex] : duplicateIndex >= 0 ? values[duplicateIndex] : '';
            if (values.length > limit || hasInvalid) {
                issues.push({ field: kind, value: offending, code: kind === 'clues' ? 'INVALID_CLUES' : 'INVALID_MOTIFS',
                    message: hasInvalid
                        ? `「${offending || '空项'}」超出 12 字、重复或为空；请删除或替换后再采用。`
                        : `${kind === 'clues' ? '互动线索' : '主要意象'}数量或格式不合规，请修改后再采用。` });
            }
        }
        if (!String(candidate.theme || '').trim()) {
            issues.push({ field: 'theme', value: '', code: 'INVALID_THEME', message: '草稿主题不能为空。' });
        } else if (!this._themeHasEvidence(candidate.theme, refs, evidence, candidate.motifEvidence, candidate.clueEvidence)) {
            issues.push({ field: 'theme', value: candidate.theme, code: 'THEME_NOT_IN_EVIDENCE',
                message: `主题「${candidate.theme}」未精确命中或完整组合自所选真实 Scene 证据词；请修改后再采用。` });
        }
        if (!candidate.motifs?.length) issues.push({ field: 'motifs', value: '', code: 'INVALID_MOTIFS', message: '至少保留一项有证据的主要意象。' });
        for (const item of candidate.motifEvidence) {
            if (!item.sources.length) issues.push({ field: 'motifs', value: item.value, code: 'MOTIF_NOT_IN_EVIDENCE',
                message: `意象「${item.value}」未出现在所选真实证据中；请删除或替换后再采用。` });
        }
        for (const item of candidate.clueEvidence) {
            if (!item.sources.length) issues.push({ field: 'clues', value: item.value, code: 'CLUE_NOT_IN_EVIDENCE',
                message: `线索「${item.value}」未出现在所选真实证据中；请删除或替换后再采用。` });
        }
        if (candidate.entryPrompt) {
            for (const entity of this._entryPromptEntities(candidate.entryPrompt)) {
                if (!citedText.includes(entity)) issues.push({ field: 'entryPrompt', value: entity,
                    code: 'ENTRY_PROMPT_ENTITY_NOT_IN_EVIDENCE',
                    message: `入口提示中的「${entity}」像新的地点、建筑或人物，但未出现在所选证据中；请删改后再采用。` });
            }
        }
        candidate.issues = issues;
        candidate.adoptable = issues.length === 0;
        return candidate;
    },

    _syncCandidateFields() {
        const current = this._current();
        if (!current?.candidate) return;
        const root = document.getElementById('realmDesignEditor');
        for (const input of root?.querySelectorAll('[data-candidate-field]') || []) {
            current.candidate[input.dataset.candidateField] = input.value;
        }
        this._refreshCandidateReport();
    },

    _candidateFieldChanged(field, value, focusId = '') {
        const current = this._current();
        if (!current?.candidate) return;
        current.candidate[field] = value;
        this._refreshCandidateReport();
        this._rerender(focusId);
    },

    _candidateAddTag(kind) {
        const current = this._current();
        const input = document.querySelector(`[data-candidate-tag-input="${kind}"]`);
        if (!current?.candidate || !input) return;
        const limit = kind === 'motifs' ? 6 : 8;
        const values = this._parseTags(input.value);
        const target = current.candidate[kind] || [];
        const rejected = values.filter(value => Array.from(value).length > 12);
        for (const value of values.filter(value => Array.from(value).length <= 12)) {
            if (target.length < limit && !target.includes(value)) target.push(value);
        }
        current.candidate[kind] = target;
        this._refreshCandidateReport();
        this._status(rejected.length ? '超过 12 字的项未加入。' : '已加入草稿项，证据映射已重算。', rejected.length > 0,
            rejected.length ? 'TAG_NOT_ADDED' : '');
        this._rerender(`realmCandidateAdd-${kind}`);
    },

    _candidateRemoveTag(kind, index) {
        const current = this._current();
        if (!current?.candidate || !Array.isArray(current.candidate[kind])) return;
        current.candidate[kind].splice(Number(index), 1);
        this._refreshCandidateReport();
        this._status('已删除草稿项；尚未改动当前卡片。');
        this._rerender((current.candidate[kind] || []).length ? `realmCandidateAdd-${kind}` : 'realmAssistApply');
    },

    _candidateReplaceTag(kind, index) {
        const current = this._current();
        const input = document.getElementById(`realmCandidateReplace-${kind}-${index}`);
        const value = String(input?.value || '').trim();
        if (!current?.candidate || !value || Array.from(value).length > 12) {
            this._status('请输入 1–12 字的替换词。', true, 'TAG_NOT_ADDED');
            return;
        }
        if ((current.candidate[kind] || []).includes(value)) {
            this._status('替换词与另一项重复，请换一个。', true, 'TAG_NOT_ADDED');
            return;
        }
        current.candidate[kind][Number(index)] = value;
        this._refreshCandidateReport();
        this._status('已替换草稿项并重新映射证据。');
        this._rerender(`realmCandidateAdd-${kind}`);
    },

    discardCandidate() {
        const current = this._current();
        if (!current) return;
        current.candidate = null;
        this._status('已放弃 AI 草稿；当前卡片与已编辑内容未改变，也未发出保存。');
        this._rerender('realmAssistPreview');
    },

    _ruleEvidenceTerms(current, refs, details = null) {
        const texts = refs.map(ref => this._evidenceOptions(current.scene).find(item => item.ref === ref)?.text || '').filter(Boolean);
        const stop = new Set(['此地', '这里', '场景', '描述', '似乎', '仿佛', '一个', '一处', '可以', '已经', '没有',
            '穿过', '照着', '往来', '寻找', '循着', '沿着', '下行', '位于', '弥漫', '闪烁', '倒映', '延伸', '回荡',
            '覆盖', '露出', '留下', '形成', '以及', '因为', '所以', '但是', '只是', '仍然', '缓缓', '静静', '悄悄']);
        const words = [];
        const push = raw => {
            const value = String(raw || '').trim().replace(/^[的了与和及或而在有是]+|[的了与和及或而在有是]+$/g, '');
            const length = Array.from(value).length;
            if (length < 2 || length > 12 || stop.has(value) || words.includes(value)) return;
            if (texts.some(text => text.includes(value))) words.push(value);
        };
        for (const text of texts) {
            try {
                const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
                const parts = [...segmenter.segment(text)].filter(part => part.isWordLike);
                const singleStops = new Set(['的', '了', '与', '和', '及', '或', '而', '在', '有', '是', '上', '下', '中',
                    '被', '出', '向', '往', '为', '以', '于', '由', '把', '将', '会', '能', '可', '要', '应', '该',
                    '当', '如', '若', '因', '所', '之', '也', '亦', '皆', '仍', '更', '最', '很', '极', '甚', '颇',
                    '不', '无', '未', '没', '莫', '勿', '非', '已', '曾', '方', '正', '刚', '才', '恰', '且', '并',
                    '又', '再', '复', '逐', '渐', '略', '微', '稍', '许', '些', '点', '起', '来', '去', '过', '着',
                    '住', '得', '地', '然', '其', '此', '彼', '何', '谁', '哪', '怎', '岂', '独', '唯', '只', '每',
                    '各', '诸', '众', '多', '少', '全', '半']);
                const compoundWords = new Set(['断剑', '残刃', '石床', '旧灯', '剑气', '薄冰', '寒潭', '人影', '石阶', '浅痕', '旧锋',
                    '旧痕', '潭底', '沉响', '回音', '余光']);
                for (const blueprint of current.design.authorBlueprints || []) {
                    compoundWords.add(blueprint.theme);
                    for (const motif of blueprint.motifs || []) compoundWords.add(motif);
                }
                for (let index = 0; index < parts.length; index += 1) {
                    const word = parts[index].segment;
                    push(word);
                    const next = parts[index + 1]?.segment || '';
                    if (Array.from(word).length === 1 && Array.from(next).length === 1
                        && !singleStops.has(word) && !singleStops.has(next) && compoundWords.has(`${word}${next}`)) {
                        push(`${word}${next}`);
                        index += 1; // 非重叠合成：断+剑/残+刃可以，剑+残不得跨界。
                    }
                }
            } catch (_) {
                for (const part of text.split(/[\s，。；！？、：,.!?;:]/)) if (Array.from(part).length <= 12) push(part);
            }
        }
        const removedExisting = [];
        for (const kind of ['allowedThemes', 'allowedMotifs']) {
            for (const raw of current.design.aiPolicy[kind] || []) {
                const value = String(raw || '').trim().replace(/^[的了与和及或而在有是]+|[的了与和及或而在有是]+$/g, '');
                const length = Array.from(value).length;
                const hasEvidence = !!value && texts.some(text => text.includes(value));
                const accepted = length >= 2 && length <= 12 && !stop.has(value) && hasEvidence && words.includes(value);
                if (!accepted) removedExisting.push({
                    kind, value,
                    reason: !hasEvidence ? '无证据' : (length < 2 || length > 12 || stop.has(value) ? '格式或功能词' : '非完整词')
                });
            }
        }
        if (details) details.removedExisting = removedExisting;
        return words;
    },

    completeAiRules() {
        const current = this._current();
        if (!current) return;
        const publicDimensions = this._evidenceOptions(current.scene)
            .filter(item => item.ref.startsWith('sixViews.')).map(item => item.ref.slice('sixViews.'.length));
        const occupied = new Set((current.design.authorBlueprints || []).map(item => item.dimension));
        const remaining = publicDimensions.filter(dimension => !occupied.has(dimension));
        const filter = { removedExisting: [] };
        const terms = this._ruleEvidenceTerms(current, remaining.map(dimension => `sixViews.${dimension}`), filter);
        const maxPassagesPerSave = Math.max(1, Math.min(4, remaining.length));
        this._mutate(current, design => {
            design.aiPolicy.allowedDimensions = remaining;
            design.aiPolicy.allowedThemes = terms.slice(0, 16);
            design.aiPolicy.allowedMotifs = terms.slice(0, 32);
            design.aiPolicy.maxPassagesPerSave = maxPassagesPerSave;
        });
        current.aiOpen = true;
        const baseMessage = remaining.length
            ? `已按 ${remaining.length} 个未占用六观补全：仅取真实证据词，上限 ${maxPassagesPerSave}；仍未保存。`
            : '没有未被作者图纸占用的公开六观；维度与建议词已清空，上限按最小值 1 保留，仍未保存。';
        const removed = [...new Set(filter.removedExisting.map(item => item.value).filter(Boolean))];
        const removalMessage = removed.length ? `；已移除既有无效项：${removed.join('、')}` : '';
        this._status(`${baseMessage}${removalMessage}`, remaining.length === 0,
            remaining.length === 0 ? 'NO_REMAINING_DIMENSION' : (removed.length ? 'AI_RULES_CLEANED' : 'AI_RULES_COMPLETED'));
        this._rerender('realmCompleteAiRules');
    },

    _current() {
        const root = document.getElementById('realmDesignEditor');
        return root ? this._states[root.dataset.sceneId] : null;
    },

    _selectedBlueprint(current = this._current()) {
        return current?.design?.authorBlueprints?.find(item => item.passageKey === current.selectedKey) || null;
    },

    _status(text, isError = false, code = '') {
        const current = this._current();
        if (current) current.message = { text: String(text || ''), isError: !!isError, code };
        const el = document.getElementById('realmDesignStatus');
        if (el) {
            el.dataset.error = isError ? 'true' : 'false';
            el.innerHTML = `<span>${this._esc(text)}</span>${code ? ` <code>${this._esc(code)}</code>` : ''}`;
        }
    },

    _renderIssues(issues = []) {
        const host = document.getElementById('realmValidationIssues');
        if (!host) return;
        host.innerHTML = issues.length ? `<ul>${issues.map(issue => `<li><span>${this._esc(issue.message)}</span> <code>${this._esc(issue.code)}</code></li>`).join('')}</ul>` : '';
    },

    _captureFocus(root) {
        const active = document.activeElement;
        if (!active || !root.contains(active)) return null;
        const dataKeys = ['realmCommand', 'passageKey', 'value', 'direction', 'step', 'tagKind', 'realmField', 'aiField',
            'evidenceRef', 'candidateField', 'candidateKind', 'candidateIndex', 'candidateTagInput', 'candidateReplaceInput'];
        const data = {};
        for (const key of dataKeys) if (active.dataset?.[key]) data[key] = active.dataset[key];
        const peers = Object.keys(data).length
            ? [...root.querySelectorAll('[data-realm-command], [data-realm-field], [data-ai-field], [data-evidence-ref], [data-candidate-field], [data-candidate-tag-input], [data-candidate-replace-input]')]
                .filter(candidate => Object.entries(data).every(([key, value]) => candidate.dataset?.[key] === value))
            : [];
        const focus = { id: active.id || '', data, occurrence: Math.max(0, peers.indexOf(active)), selection: null };
        try {
            if (typeof active.selectionStart === 'number' && typeof active.selectionEnd === 'number') {
                focus.selection = {
                    start: active.selectionStart,
                    end: active.selectionEnd,
                    direction: active.selectionDirection || 'none'
                };
            }
        } catch (_) { /* 数字等控件不开放文本选择区。 */ }
        return focus;
    },

    _findFocus(root, focus) {
        if (!focus) return null;
        if (focus.id) {
            const byId = document.getElementById(focus.id);
            if (byId && root.contains(byId)) return byId;
        }
        if (!Object.keys(focus.data || {}).length) return null;
        const peers = [...root.querySelectorAll('[data-realm-command], [data-realm-field], [data-ai-field], [data-evidence-ref], [data-candidate-field], [data-candidate-tag-input], [data-candidate-replace-input]')]
            .filter(candidate => Object.entries(focus.data).every(([key, value]) => candidate.dataset?.[key] === value));
        return peers[Math.min(focus.occurrence || 0, Math.max(0, peers.length - 1))] || null;
    },

    _usableFocusTarget(element) {
        return !!element && !element.disabled && !element.hidden && element.getClientRects().length > 0;
    },

    _fallbackFocus(root, target, focus) {
        if (target?.id === 'realmRedo') {
            const undo = document.getElementById('realmUndo');
            if (this._usableFocusTarget(undo)) return undo;
        }
        if (target?.id === 'realmUndo') {
            const redo = document.getElementById('realmRedo');
            if (this._usableFocusTarget(redo)) return redo;
        }
        const passageKey = target?.dataset?.passageKey || focus?.data?.passageKey || '';
        const card = [...root.querySelectorAll('.realm-blueprint-card')]
            .find(element => element.dataset.passageKey === passageKey);
        if (card) {
            const moves = [...card.querySelectorAll('[data-realm-command="move"]')];
            const opposite = moves.find(element => this._usableFocusTarget(element)
                && element.dataset.direction !== (target?.dataset?.direction || focus?.data?.direction));
            if (opposite) return opposite;
            const adjacent = [...card.querySelectorAll('button')].find(element => this._usableFocusTarget(element));
            if (adjacent) return adjacent;
        }
        const preferredIds = ['realmUndo', 'realmRedo', 'realmDisplayName', 'realmMotifs', 'realmCandidateDisplayName',
            'realmCandidateAdd-motifs', 'realmCompleteAiRules', 'realmAssistRegenerate', 'realmAssistDiscard',
            'realmAiMode', 'realmDesignNew', 'realmDesignEnable', 'realmDesignShowAi'];
        for (const id of preferredIds) {
            const candidate = document.getElementById(id);
            if (root.contains(candidate) && this._usableFocusTarget(candidate)) return candidate;
        }
        return null;
    },

    _restoreFocus(root, focusId, captured) {
        if (!focusId && !captured) return;
        let target = focusId ? document.getElementById(focusId) : null;
        if (target && !root.contains(target)) target = null;
        if (!target) target = this._findFocus(root, captured);
        if (!this._usableFocusTarget(target)) target = this._fallbackFocus(root, target, captured);
        if (!target) return;
        target.focus({ preventScroll: true });
        const selection = captured?.selection;
        if (!selection || captured.id !== target.id || typeof target.setSelectionRange !== 'function') return;
        try {
            const length = String(target.value ?? '').length;
            const start = Math.min(selection.start, length);
            const end = Math.min(selection.end, length);
            target.setSelectionRange(start, end, selection.direction);
        } catch (_) { /* 仅文本控件恢复选择区；焦点已恢复即可。 */ }
    },

    _rerender(focusId = '') {
        const root = document.getElementById('realmDesignEditor');
        const current = this._current();
        if (!root || !current) return;
        const captured = this._captureFocus(root);
        root.innerHTML = this._renderBody(current);
        this._restoreFocus(root, focusId, captured);
    },

    _snapshot(current) {
        return this._clone({
            design: current.design,
            configured: current.configured,
            clearRequested: current.clearRequested,
            selectedKey: current.selectedKey,
            view: current.view,
            step: current.step
        });
    },

    _mutate(current, mutator, options = {}) {
        if (!current) return false;
        const before = this._snapshot(current);
        const draft = this._clone(current.design) || this._defaultDesign();
        const replacement = mutator(draft, current);
        const nextDesign = replacement === undefined ? draft : replacement;
        if (!options.force && JSON.stringify(nextDesign) === JSON.stringify(current.design)) return false;
        current.design = nextDesign;
        current.originalDesign = this._clone(current.design);
        current.undoStack.push(before);
        if (current.undoStack.length > 50) current.undoStack.shift();
        current.redoStack = [];
        current.dirty = true;
        if (!options.keepCandidate) current.candidate = null;
        if (!options.advanced) {
            current.advancedOverride = false;
            current.advancedDraft = null;
        }
        return true;
    },

    _restore(current, snapshot) {
        current.design = this._clone(snapshot.design);
        current.originalDesign = this._clone(snapshot.design);
        current.configured = snapshot.configured;
        current.clearRequested = snapshot.clearRequested;
        current.selectedKey = snapshot.selectedKey;
        current.view = snapshot.view;
        current.step = snapshot.step;
        current.dirty = true;
        current.candidate = null;
        current.advancedOverride = false;
        current.advancedDraft = null;
    },

    undo() {
        const current = this._current();
        if (!current?.undoStack.length) return false;
        const snapshot = current.undoStack.pop();
        current.redoStack.push(this._snapshot(current));
        this._restore(current, snapshot);
        this._status('已撤销上一项游境编辑。');
        this._rerender('realmUndo');
        return true;
    },

    redo() {
        const current = this._current();
        if (!current?.redoStack.length) return false;
        const snapshot = current.redoStack.pop();
        current.undoStack.push(this._snapshot(current));
        this._restore(current, snapshot);
        this._status('已重做游境编辑。');
        this._rerender('realmRedo');
        return true;
    },

    handleKeydown(event) {
        const key = String(event.key || '').toLowerCase();
        if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y')) {
            event.stopPropagation();
            const target = event.target;
            const tag = String(target?.tagName || '').toLowerCase();
            const type = String(target?.type || '').toLowerCase();
            const nonTextTypes = ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'hidden'];
            const nativeTextEdit = !target?.readOnly && !target?.disabled && (tag === 'textarea'
                || target?.isContentEditable || (tag === 'input' && !nonTextTypes.includes(type)));
            // 文本尚未失焦时，Undo/Redo 必须留在浏览器文本编辑层；绝不能弹掉整张图纸快照。
            if (nativeTextEdit) return;
            event.preventDefault();
            if (key === 'y' || event.shiftKey) this.redo();
            else this.undo();
            return;
        }
        if (event.key === 'Enter' && event.target?.dataset?.tagInput) {
            event.preventDefault();
            event.stopPropagation();
            this._addTag(event.target.dataset.tagInput);
            return;
        }
        if (event.key === 'Enter' && event.target?.dataset?.candidateTagInput) {
            event.preventDefault();
            event.stopPropagation();
            this._candidateAddTag(event.target.dataset.candidateTagInput);
            return;
        }
        if (event.key === 'Escape' && this._current()?.view === 'editor') {
            event.preventDefault();
            event.stopPropagation();
            this.backToCards();
        }
    },

    enable() {
        this.newBlueprint();
    },

    newBlueprint() {
        const current = this._current();
        if (!current) return;
        if ((current.design.authorBlueprints || []).length >= 16 && current.configured && !current.clearRequested) {
            this._status('作者游境最多 16 份；请先停用或整理既有图纸。', true, 'TOO_MANY_BLUEPRINTS');
            return;
        }
        const blueprint = this._defaultBlueprint(current.scene);
        this._mutate(current, (design, state) => {
            const base = !state.configured || state.clearRequested ? this._defaultDesign() : design;
            base.authorBlueprints.push(blueprint);
            return base;
        });
        current.configured = true;
        current.clearRequested = false;
        current.selectedKey = blueprint.passageKey;
        current.view = 'editor';
        current.step = 1;
        this._status('已新建本地草稿；补全内容并保存后才写入场景。');
        this._rerender('realmDisplayName');
    },

    enableAi() {
        const current = this._current();
        if (!current) return;
        this._mutate(current, (design, state) => {
            const base = !state.configured || state.clearRequested ? this._defaultDesign() : design;
            base.aiPolicy.mode = 'assist';
            return base;
        });
        current.configured = true;
        current.clearRequested = false;
        current.aiOpen = true;
        current.view = 'cards';
        this._status('已配置游玩 AI 的“档内辅助”；此运行时设置不限制生成作者草稿。');
        this._rerender('realmAiMode');
    },

    clear() {
        const current = this._current();
        if (!current) return;
        this._mutate(current, () => current.design, { force: true });
        current.configured = false;
        current.clearRequested = true;
        current.view = 'cards';
        this._status('已标记清空；保存时提交空设计。可撤销恢复。', false, 'REALM_DESIGN_CLEAR_PENDING');
        this._rerender('realmUndo');
    },

    editBlueprint(passageKey) {
        const current = this._current();
        if (!current?.design.authorBlueprints.some(item => item.passageKey === passageKey)) return;
        this._flushPendingTags(current);
        current.selectedKey = passageKey;
        current.view = 'editor';
        current.step = 1;
        this._rerender('realmDisplayName');
    },

    duplicateBlueprint(passageKey) {
        const current = this._current();
        const source = current?.design.authorBlueprints.find(item => item.passageKey === passageKey);
        if (!current || !source) return;
        if (current.design.authorBlueprints.length >= 16) {
            this._status('作者游境最多 16 份，无法继续复制。', true, 'TOO_MANY_BLUEPRINTS');
            return;
        }
        const copy = this._clone(source);
        copy.passageKey = this._newPassageKey();
        copy.displayName = Array.from(`${source.displayName || this._title(source)} 副本`).slice(0, 24).join('');
        this._mutate(current, design => { design.authorBlueprints.push(copy); });
        current.selectedKey = copy.passageKey;
        current.view = 'editor';
        current.step = 1;
        this._status('已复制为新草稿并分配新稳定标识；原图纸不变。');
        this._rerender('realmDisplayName');
    },

    toggleBlueprint(passageKey) {
        const current = this._current();
        if (!current) return;
        let enabled = null;
        this._mutate(current, design => {
            const blueprint = design.authorBlueprints.find(item => item.passageKey === passageKey);
            if (blueprint) {
                blueprint.enabled = !blueprint.enabled;
                enabled = blueprint.enabled;
            }
        });
        if (enabled === null) return;
        this._status(enabled ? '已启用本地图纸；保存后生效。' : '已停用本地图纸；既有封存游境不受影响。');
        this._rerender();
    },

    requestDeleteBlueprint(passageKey) {
        const current = this._current();
        if (!current?.design.authorBlueprints.some(item => item.passageKey === passageKey)) return;
        current.pendingDeleteKey = passageKey;
        this._status('请再次确认删除；此操作只改本地作者图纸，保存后才生效。');
        this._rerender();
        this._focusCommand('confirm-delete', passageKey);
    },

    cancelDeleteBlueprint() {
        const current = this._current();
        if (!current) return;
        const passageKey = current.pendingDeleteKey;
        current.pendingDeleteKey = null;
        this._status('已取消删除，作者图纸未改变。');
        this._rerender();
        this._focusCommand('delete', passageKey);
    },

    _focusCommand(command, passageKey) {
        const root = document.getElementById('realmDesignEditor');
        const target = [...(root?.querySelectorAll(`[data-realm-command="${command}"]`) || [])]
            .find(element => !passageKey || element.dataset.passageKey === passageKey);
        if (this._usableFocusTarget(target)) target.focus({ preventScroll: true });
    },

    confirmDeleteBlueprint(passageKey) {
        const current = this._current();
        if (!current || current.pendingDeleteKey !== passageKey) return;
        const blueprint = current.design.authorBlueprints.find(item => item.passageKey === passageKey);
        if (!blueprint) { current.pendingDeleteKey = null; return this._rerender('realmDesignNew'); }
        const title = this._title(blueprint);
        this._mutate(current, design => {
            design.authorBlueprints = design.authorBlueprints.filter(item => item.passageKey !== passageKey);
        });
        current.pendingDeleteKey = null;
        current.clearRequested = false;
        current.configured = true;
        if (current.selectedKey === passageKey) {
            current.selectedKey = current.design.authorBlueprints[0]?.passageKey || null;
            current.candidate = null;
        }
        current.view = 'cards';
        current.step = 1;
        this._status(`已删除作者游境「${title}」；既有封存游境不受影响，保存后生效，保存前可撤销。`);
        this._rerender('realmDesignNew');
    },

    moveBlueprint(passageKey, direction) {
        const current = this._current();
        if (!current) return;
        let moved = false;
        this._mutate(current, design => {
            const index = design.authorBlueprints.findIndex(item => item.passageKey === passageKey);
            const target = index + Number(direction);
            if (index < 0 || target < 0 || target >= design.authorBlueprints.length) return;
            const [item] = design.authorBlueprints.splice(index, 1);
            design.authorBlueprints.splice(target, 0, item);
            moved = true;
        });
        if (!moved) {
            return;
        }
        current.selectedKey = passageKey;
        this._status('已调整作者游境顺序；保存后生效。');
        this._rerender();
    },

    previewBlueprint(passageKey) {
        const current = this._current();
        if (!current?.design.authorBlueprints.some(item => item.passageKey === passageKey)) return;
        this._flushPendingTags(current);
        current.selectedKey = passageKey;
        current.view = 'editor';
        current.step = 3;
        this._status('正在预览本地草稿；未调用 AI，未创建游境、发现或珠子。');
        this._rerender('realmDesignValidate');
    },

    backToCards() {
        const current = this._current();
        if (!current) return;
        const pending = this._flushPendingTags(current);
        current.view = 'cards';
        this._rerender('realmDesignNew');
        if (pending.rejected.length) this._status('部分标签未加入，请检查数量或长度。', true, 'TAG_NOT_ADDED');
    },

    setStep(step) {
        const current = this._current();
        const next = Math.max(1, Math.min(3, Number(step) || 1));
        if (!current || !this._selectedBlueprint(current)) return;
        const pending = this._flushPendingTags(current);
        current.step = next;
        this._rerender(`realmStep${next}`);
        if (pending.rejected.length) this._status('部分标签未加入，请检查数量或长度。', true, 'TAG_NOT_ADDED');
    },

    handleClick(event) {
        const button = event.target?.closest?.('[data-realm-command]');
        if (!button || button.disabled) return;
        const command = button.dataset.realmCommand;
        const key = button.dataset.passageKey;
        event.preventDefault();
        event.stopPropagation();
        const actions = {
            new: () => this.newBlueprint(),
            'enable-ai': () => this.enableAi(),
            'show-ai': () => {
                const current = this._current();
                if (current) { current.aiOpen = true; this._rerender('realmAiMode'); }
            },
            clear: () => this.clear(),
            undo: () => this.undo(),
            redo: () => this.redo(),
            edit: () => this.editBlueprint(key),
            duplicate: () => this.duplicateBlueprint(key),
            toggle: () => this.toggleBlueprint(key),
            preview: () => this.previewBlueprint(key),
            delete: () => this.requestDeleteBlueprint(key),
            'confirm-delete': () => this.confirmDeleteBlueprint(key),
            'cancel-delete': () => this.cancelDeleteBlueprint(),
            move: () => this.moveBlueprint(key, Number(button.dataset.direction)),
            back: () => this.backToCards(),
            step: () => this.setStep(button.dataset.step),
            validate: () => { void this.validatePreview(); },
            'assist-preview': () => { void this.assistPreview(); },
            'assist-apply': () => { void this.applyCandidate(); },
            'assist-discard': () => this.discardCandidate(),
            'complete-ai-rules': () => this.completeAiRules(),
            'candidate-add-tag': () => this._candidateAddTag(button.dataset.candidateKind),
            'candidate-remove-tag': () => this._candidateRemoveTag(button.dataset.candidateKind, button.dataset.candidateIndex),
            'candidate-replace-tag': () => this._candidateReplaceTag(button.dataset.candidateKind, button.dataset.candidateIndex),
            'add-tag': () => this._addTag(button.dataset.tagKind),
            'remove-tag': () => this._removeTag(button.dataset.tagKind, button.dataset.value),
            'add-suggestion': () => this._addSuggestion(button.dataset.tagKind, button.dataset.value),
            'toggle-ai-dimension': () => this._toggleAiDimension(button.dataset.value),
            'preview-action': () => this._status('这是本地样式预览；不会进入游境，也不会发出任何写入请求。')
        };
        actions[command]?.();
    },

    handleChange(event) {
        const target = event.target;
        if (!target) return;
        if (target.dataset.candidateField) {
            this._candidateFieldChanged(target.dataset.candidateField, target.value, target.id);
            return;
        }
        if (target.dataset.realmField) {
            const value = target.type === 'checkbox' ? target.checked : target.value;
            this.fieldChanged(target.dataset.realmField, value, target.id);
            return;
        }
        if (target.dataset.aiField) {
            this._aiFieldChanged(target.dataset.aiField, target.value, target.id);
            return;
        }
        if (target.dataset.evidenceRef) {
            this._evidenceChanged(target.id);
            return;
        }
        if (target.hasAttribute('data-advanced-override')) {
            const current = this._current();
            if (current) current.advancedOverride = target.checked;
            this._status(target.checked ? '保存将以高级 JSON 为准。' : '保存已切回卡片与三步表单。');
            return;
        }
        if (target.id === 'realmAdvancedJson') this._advancedChanged();
    },

    handleInput(event) {
        if (event.target?.id === 'realmAdvancedJson') {
            const current = this._current();
            if (!current) return;
            current.advancedDraft = event.target.value;
            if (current.advancedOverride) {
                try {
                    JSON.parse(current.advancedDraft || 'null');
                    if (current.message?.code === 'ADVANCED_JSON_INVALID') this._status('高级 JSON 已恢复可解析；保存时才写入场景。');
                } catch (error) {
                    // 输入时即显错，避免失焦新增错误行后在 mouseup 前移走保存按钮。
                    this._status(`高级 JSON 无法解析：${error.message}`, true, 'ADVANCED_JSON_INVALID');
                }
            }
        }
    },

    fieldChanged(field, value, focusId = '') {
        const current = this._current();
        const selectedKey = current?.selectedKey;
        if (!current || !selectedKey) return;
        let changed = false;
        this._mutate(current, design => {
            const blueprint = design.authorBlueprints.find(item => item.passageKey === selectedKey);
            if (!blueprint) return;
            const next = typeof value === 'string' && !['displayName', 'entryPrompt', 'theme'].includes(field) ? value : value;
            if (JSON.stringify(blueprint[field]) !== JSON.stringify(next)) {
                blueprint[field] = next;
                changed = true;
            }
        });
        if (!changed) {
            return;
        }
        if (['displayName', 'entryPrompt', 'theme'].includes(field) && current.step !== 3) {
            const textarea = document.getElementById('realmAdvancedJson');
            if (textarea && !current.advancedOverride) textarea.value = JSON.stringify(current.design, null, 2);
        } else {
            this._rerender(focusId);
        }
    },

    modeChanged() {
        const mode = document.getElementById('realmAiMode')?.value || 'off';
        this._aiFieldChanged('mode', mode, 'realmAiMode');
    },

    _aiFieldChanged(field, value, focusId = '') {
        const current = this._current();
        if (!current) return;
        let next = value;
        if (field === 'maxPassagesPerSave') {
            next = Number(value);
            if (!Number.isInteger(next) || next < 1 || next > 16) {
                this._status('每档 AI 生成上限须为 1–16 的整数。', true, 'INVALID_AI_LIMIT');
                return;
            }
        }
        let changed = false;
        this._mutate(current, design => {
            if (JSON.stringify(design.aiPolicy[field]) !== JSON.stringify(next)) {
                design.aiPolicy[field] = next;
                changed = true;
            }
        });
        if (!changed) return;
        this._rerender(focusId);
    },

    _parseTags(raw) {
        return [...new Set(String(raw || '').split(/[、,，\n]/).map(item => item.trim()).filter(Boolean))];
    },

    _appendTags(design, kind, tags, rejected) {
        const rule = this._tagRules[kind];
        if (!rule) return;
        const owner = rule.ai ? design.aiPolicy : this._selectedBlueprint({ selectedKey: this._current()?.selectedKey, design });
        if (!owner) return;
        const values = Array.isArray(owner[kind]) ? owner[kind] : [];
        owner[kind] = values;
        for (const tag of tags) {
            if (values.includes(tag)) continue;
            if (values.length >= rule.limit || Array.from(tag).length > rule.itemLength) {
                rejected.push(tag);
                continue;
            }
            values.push(tag);
        }
    },

    _flushPendingTags(current = this._current(), onlyKind = '') {
        const root = document.getElementById('realmDesignEditor');
        const rejected = [];
        if (!root || !current) return { changed: false, rejected };
        const inputs = [...root.querySelectorAll('[data-tag-input]')]
            .filter(input => !onlyKind || input.dataset.tagInput === onlyKind);
        const pending = inputs.map(input => ({ input, kind: input.dataset.tagInput, tags: this._parseTags(input.value) }))
            .filter(item => item.tags.length);
        if (!pending.length) return { changed: false, rejected };
        this._mutate(current, design => {
            for (const item of pending) this._appendTags(design, item.kind, item.tags, rejected);
        });
        pending.forEach(item => { item.input.value = ''; });
        return { changed: true, rejected };
    },

    _addTag(kind) {
        const current = this._current();
        const rule = this._tagRules[kind];
        if (!current || !rule) return;
        const result = this._flushPendingTags(current, kind);
        if (!result.changed) return;
        this._status(result.rejected.length ? '部分标签重复、超长或超出数量上限，未加入。' : `已添加${rule.label}标签。`,
            result.rejected.length > 0, result.rejected.length ? 'TAG_NOT_ADDED' : '');
        this._rerender(rule.inputId);
    },

    _removeTag(kind, value) {
        const current = this._current();
        const rule = this._tagRules[kind];
        if (!current || !rule) return;
        this._mutate(current, design => {
            const owner = rule.ai ? design.aiPolicy : design.authorBlueprints.find(item => item.passageKey === current.selectedKey);
            if (owner && Array.isArray(owner[kind])) owner[kind] = owner[kind].filter(item => item !== value);
        });
        this._status(`已移除${rule.label}标签。`);
        this._rerender(rule.inputId);
    },

    _addSuggestion(kind, value) {
        const current = this._current();
        if (!current || !this._tagRules[kind]) return;
        const rejected = [];
        this._mutate(current, design => this._appendTags(design, kind, [value], rejected));
        if (rejected.length) this._status('该建议超出数量或长度限制，未加入。', true, 'TAG_NOT_ADDED');
        else this._status('建议已加入本地草稿；保存后才生效。');
        this._rerender(this._tagRules[kind].inputId);
    },

    _toggleAiDimension(dimension) {
        const current = this._current();
        if (!current || !this._dimensions.includes(dimension)) return;
        const available = this._evidenceOptions(current.scene).some(item => item.ref === `sixViews.${dimension}`);
        if (!available) {
            this._status(`${dimension}没有公开描述，不能作为 AI 生成维度。`, true, 'DIMENSION_WITHOUT_PUBLIC_CONTENT');
            return;
        }
        this._mutate(current, design => {
            const values = design.aiPolicy.allowedDimensions || [];
            design.aiPolicy.allowedDimensions = values.includes(dimension)
                ? values.filter(item => item !== dimension)
                : [...values, dimension];
        });
        this._rerender();
    },

    _evidenceChanged(focusId = '') {
        const current = this._current();
        if (!current) return;
        const refs = [...document.querySelectorAll('#realmDesignEditor [data-evidence-ref]:checked')]
            .map(input => input.dataset.evidenceRef);
        this._mutate(current, design => {
            const blueprint = design.authorBlueprints.find(item => item.passageKey === current.selectedKey);
            if (blueprint) blueprint.evidenceRefs = refs;
        });
        this._rerender(focusId);
    },

    aiToggled(details) {
        const current = this._current();
        if (current) current.aiOpen = !!details.open;
    },

    advancedToggled(details) {
        const current = this._current();
        if (!current) return;
        current.advancedOpen = !!details.open;
        if (details.open && current.advancedDraft === null) {
            const textarea = document.getElementById('realmAdvancedJson');
            if (textarea) textarea.value = JSON.stringify(current.design, null, 2);
        }
    },

    _advancedChanged() {
        const current = this._current();
        if (!current) return;
        current.advancedDraft = document.getElementById('realmAdvancedJson')?.value || '';
        if (!current.advancedOverride) return;
        try {
            const parsed = JSON.parse(current.advancedDraft || 'null');
            this._mutate(current, () => this._normalizeDesign(parsed, current.scene), { advanced: true });
            current.advancedDraft = JSON.stringify(current.design, null, 2);
            this._status('高级 JSON 已应用到本地草稿；保存后才写入场景。');
            this._rerender('realmAdvancedJson');
        } catch (error) {
            this._status(`高级 JSON 无法解析：${error.message}`, true, 'ADVANCED_JSON_INVALID');
        }
    },

    _syncVisibleFields(current) {
        const root = document.getElementById('realmDesignEditor');
        if (!root || !current) return;
        const fields = [...root.querySelectorAll('[data-realm-field]')];
        const aiFields = [...root.querySelectorAll('[data-ai-field]')];
        if (!fields.length && !aiFields.length) return;
        this._mutate(current, design => {
            const blueprint = design.authorBlueprints.find(item => item.passageKey === current.selectedKey);
            for (const input of fields) {
                if (!blueprint) break;
                const value = input.type === 'checkbox' ? input.checked : input.value;
                blueprint[input.dataset.realmField] = value;
            }
            for (const input of aiFields) {
                design.aiPolicy[input.dataset.aiField] = input.dataset.aiField === 'maxPassagesPerSave'
                    ? Number(input.value || 1) : input.value;
            }
        }, { advanced: current.advancedOverride });
    },

    _normalizedForSubmit(current) {
        const design = this._clone(current.design) || this._defaultDesign();
        design.authorBlueprints = (design.authorBlueprints || []).map(blueprint => ({
            ...blueprint,
            theme: String(blueprint.theme || '').trim() || String(blueprint.displayName || '').trim() || '游境',
            displayName: String(blueprint.displayName || '').trim(),
            entryPrompt: String(blueprint.entryPrompt || '').trim(),
            interactionMode: this._interactionLabels[blueprint.interactionMode] ? blueprint.interactionMode : 'terminal',
            scope: 'save',
            terminal: true
        }));
        design.aiPolicy = { ...this._defaultDesign().aiPolicy, ...design.aiPolicy, terminal: true };
        return design;
    },

    collectData() {
        const root = document.getElementById('realmDesignEditor');
        const current = this._current();
        if (!root || !current) return { present: false, submit: false };
        if (current.clearRequested) return { present: true, submit: true, value: null };
        if (!current.configured) return { present: true, submit: false };
        this._syncVisibleFields(current);
        const pending = this._flushPendingTags(current);
        if (pending.rejected.length) {
            return { present: true, submit: false, error: '有标签因超长或超出数量上限而未加入，请修正后再保存。', code: 'TAG_NOT_ADDED' };
        }
        if (current.advancedOverride) {
            try {
                const parsed = JSON.parse(current.advancedDraft ?? document.getElementById('realmAdvancedJson')?.value ?? 'null');
                return { present: true, submit: true, value: parsed };
            } catch (error) {
                return { present: true, submit: false, error: `高级 JSON 无法解析：${error.message}`, code: 'ADVANCED_JSON_INVALID' };
            }
        }
        return { present: true, submit: true, value: this._normalizedForSubmit(current) };
    },

    _localValidation(design, selectedKey = '') {
        const issues = [];
        const add = (message, code) => issues.push({ message, code });
        if (!design || !Array.isArray(design.authorBlueprints) || !design.aiPolicy) {
            add('游境设计形状不完整，请检查高级 JSON。', 'REALM_DESIGN_INVALID');
            return issues;
        }
        if (design.authorBlueprints.length > 16) add('作者游境最多 16 份。', 'TOO_MANY_BLUEPRINTS');
        const keys = new Set();
        const options = this._evidenceOptions(this._current()?.scene || {});
        const evidence = new Map(options.map(item => [item.ref, item.text]));
        const blueprints = [...design.authorBlueprints].sort((a, b) => Number(b.passageKey === selectedKey) - Number(a.passageKey === selectedKey));
        for (const blueprint of blueprints) {
            const title = this._title(blueprint);
            if (!/^[a-z][a-z0-9-]{1,47}$/.test(blueprint.passageKey || '')) add(`「${title}」的稳定标识格式不正确。`, 'INVALID_PASSAGE_KEY');
            if (keys.has(blueprint.passageKey)) add(`「${title}」与其它图纸重复使用了稳定标识；请复制生成新标识。`, 'DUPLICATE_PASSAGE_KEY');
            keys.add(blueprint.passageKey);
            if (Array.from(blueprint.displayName || '').length > 24) add(`「${title}」名称超过 24 字。`, 'DISPLAY_NAME_TOO_LONG');
            if (!this._interactionLabels[blueprint.interactionMode || 'terminal']) add(`「${title}」盒内方式无效。`, 'INVALID_INTERACTION_MODE');
            if (!this._dimensions.includes(blueprint.dimension)) add(`「${title}」未选择有效六观。`, 'INVALID_DIMENSION');
            if (!String(blueprint.theme || '').trim() || Array.from(blueprint.theme || '').length > 40) add(`「${title}」主题须为 1–40 字。`, 'INVALID_THEME');
            if (!Array.isArray(blueprint.motifs) || blueprint.motifs.length < 1 || blueprint.motifs.length > 6
                || new Set(blueprint.motifs).size !== blueprint.motifs.length
                || blueprint.motifs.some(item => !String(item).trim() || Array.from(item).length > 12)) {
                add(`「${title}」主要意象须为 1–6 项，每项 1–12 字且不可重复。`, 'INVALID_MOTIFS');
            }
            if (!Array.isArray(blueprint.clues) || blueprint.clues.length > 8
                || new Set(blueprint.clues).size !== blueprint.clues.length
                || blueprint.clues.some(item => !String(item).trim() || Array.from(item).length > 12)) {
                add(`「${title}」互动线索最多 8 项，每项 1–12 字且不可重复。`, 'INVALID_CLUES');
            }
            if (!Array.isArray(blueprint.evidenceRefs) || blueprint.evidenceRefs.length < 1 || blueprint.evidenceRefs.length > 8
                || new Set(blueprint.evidenceRefs).size !== blueprint.evidenceRefs.length) {
                add(`「${title}」须选择 1–8 项不重复证据。`, 'INVALID_EVIDENCE_REFS');
            }
            const citedText = (blueprint.evidenceRefs || []).map(ref => evidence.get(ref) || '').join('\n');
            for (const ref of blueprint.evidenceRefs || []) {
                if (!evidence.has(ref) || !String(evidence.get(ref)).trim()) add(`「${title}」引用的证据已不存在，请重新选择。`, 'EVIDENCE_REF_NOT_FOUND');
            }
            for (const motif of blueprint.motifs || []) {
                if (motif && citedText && !citedText.includes(motif)) {
                    const dimensionRef = `sixViews.${blueprint.dimension}`;
                    const message = (blueprint.evidenceRefs || []).includes(dimensionRef)
                        ? `「${motif}」未出现在${blueprint.dimension}描述中，也未命中其它已选证据。`
                        : `「${motif}」未出现在已选证据中，请修改意象或补选证据。`;
                    add(message, 'MOTIF_NOT_IN_EVIDENCE');
                }
            }
            for (const clue of blueprint.clues || []) {
                if (clue && !citedText.includes(clue)) {
                    add(`线索「${clue}」未出现在已选证据中，请删除、替换或补选证据。`, 'CLUE_NOT_IN_EVIDENCE');
                }
            }
            if (blueprint.entryPrompt) {
                for (const entity of this._entryPromptEntities(blueprint.entryPrompt)) {
                    if (!citedText.includes(entity)) {
                        add(`入口提示中的「${entity}」未出现在已选证据中；不得新增地点、建筑或人物。`, 'ENTRY_PROMPT_ENTITY_NOT_IN_EVIDENCE');
                    }
                }
            }
        }
        const ai = design.aiPolicy;
        if (!this._modeLabels[ai.mode]) add('请选择有效的 AI 生成方式。', 'INVALID_AI_MODE');
        if (!Number.isInteger(Number(ai.maxPassagesPerSave)) || Number(ai.maxPassagesPerSave) < 1 || Number(ai.maxPassagesPerSave) > 16) {
            add('每档 AI 生成上限须为 1–16 的整数。', 'INVALID_AI_LIMIT');
        }
        return issues;
    },

    _readableServerError(result) {
        const code = result?.errors?.code || result?.code || 'REALM_DESIGN_INVALID';
        const raw = String(result?.message || '');
        if (code !== 'REALM_DESIGN_INVALID') return { message: raw || '操作未完成，请稍后重试。', code };
        let message = '设计未通过同形校验，请检查必填内容、数量与重复项。';
        if (/passageKey.*唯一|invalidPassageKeyUnique/.test(raw)) message = '每份作者游境的稳定标识都必须唯一；请用“复制”生成新标识。';
        else if (/motifs/.test(raw)) message = '主要意象须为 1–6 项，每项 1–12 字且不可重复。';
        else if (/clues/.test(raw)) message = '互动线索最多 8 项，每项不超过 12 字且不可重复。';
        else if (/evidenceRefs/.test(raw)) message = '每份作者游境须选择 1–8 项不重复证据。';
        else if (/maxPassagesPerSave/.test(raw)) message = '每档 AI 生成上限须为 1–16 的整数。';
        else if (/displayName/.test(raw)) message = '游境名称不能超过 24 字。';
        else if (/allowedThemes/.test(raw)) message = 'AI 可用主题存在空项、重复或超长内容。';
        else if (/allowedMotifs/.test(raw)) message = 'AI 可用意象存在空项、重复或超过 12 字的内容。';
        else if (/allowedDimensions/.test(raw)) message = 'AI 可用六观存在重复或无效维度。';
        return { message, code };
    },

    async validatePreview() {
        const collected = this.collectData();
        if (collected.error) {
            this._status(collected.error, true, collected.code || 'REALM_DESIGN_INVALID');
            return { success: false, message: collected.error, code: collected.code };
        }
        if (!collected.submit) return this._status('当前未配置，无需提交。');
        const localIssues = this._localValidation(collected.value, this._current()?.selectedKey || '');
        this._renderIssues(localIssues);
        if (localIssues.length) {
            this._status(localIssues[0].message, true, localIssues[0].code);
            return { success: false, issues: localIssues, code: localIssues[0].code };
        }
        this._status('正在做同形校验；不会保存或创建任何游境。');
        try {
            const result = await EditorAPI.validateRealmDesign(collected.value);
            if (!result.success) {
                const readable = this._readableServerError(result);
                this._renderIssues([readable]);
                this._status(readable.message, true, readable.code);
                return result;
            }
            this._status(`证据与同形校验通过 · 未落库 · 校验指纹 ${result.data.designDigest}`, false, 'DESIGN_VALID');
            return result;
        } catch (error) {
            this._status(`校验请求失败：${error.message || '网络异常'}`, true, 'VALIDATION_REQUEST_FAILED');
            return { success: false, code: 'VALIDATION_REQUEST_FAILED' };
        }
    },

    async assistPreview() {
        const current = this._current();
        if (!current || current.assistLoading) return { success: false, code: 'ASSIST_PREVIEW_BUSY' };
        const collected = this.collectData();
        if (collected.error) return this._status(collected.error, true, collected.code);
        const realmDesign = current.clearRequested
            ? this._defaultDesign()
            : (collected.submit ? collected.value : this._normalizedForSubmit(current));
        const selected = current.clearRequested ? null : this._selectedBlueprint(current);
        const authorTarget = { passageKey: selected?.passageKey || null };
        const variant = (current.assistVariant || 0) + 1;
        current.assistLoading = true;
        this._status('AI 作者草稿生成中；只替换预览，不覆盖当前卡片，不创建图纸记录或正式游境。');
        try {
            const result = await EditorAPI.previewRealmAssist(current.sceneId, realmDesign, variant, authorTarget);
            if (!result.success) {
                const readable = this._readableServerError(result);
                this._status(readable.message || result.message || '辅助预览失败', true, readable.code);
                return result;
            }
            current.assistVariant = variant;
            current.candidate = this._clone({
                ...result.data.candidate,
                authorTarget: result.data.authorTarget || {
                    passageKey: authorTarget.passageKey,
                    allowedDimensions: this._authorDimensions(current, null)
                },
                motifEvidence: result.data.motifEvidence || [],
                clueEvidence: result.data.clueEvidence || [],
                issues: result.data.issues || [],
                adoptable: result.data.adoptable === true
            });
            this._refreshCandidateReport();
            this._status(current.candidate.adoptable
                ? '草稿已生成，仅供预览；采用前再复核，采用后仍需保存。'
                : `草稿已生成，但有 ${current.candidate.issues.length} 项无证据或不合规；请删除、替换或放弃。`,
                !current.candidate.adoptable, current.candidate.adoptable ? 'AUTHOR_DRAFT_READY' : 'AUTHOR_DRAFT_EVIDENCE_REQUIRED');
            this._rerender(current.candidate.adoptable ? 'realmAssistApply' : 'realmAssistRegenerate');
            return result;
        } catch (error) {
            this._status(`辅助预览网络请求失败：${error.message || '请检查连接后重试'}`, true, 'ASSIST_PREVIEW_FAILED');
            return { success: false, code: 'ASSIST_PREVIEW_FAILED' };
        } finally {
            current.assistLoading = false;
        }
    },

    async applyCandidate() {
        const current = this._current();
        if (!current?.candidate) return;
        this._syncCandidateFields();
        const source = this._clone(current.candidate);
        const authorTarget = source.authorTarget || {
            passageKey: current.selectedKey || null,
            allowedDimensions: this._authorDimensions(current, source)
        };
        const candidatePayload = {
            passageKey: source.passageKey,
            theme: source.theme,
            titleSuffix: source.titleSuffix,
            parentSceneId: current.parentSceneId,
            dimension: source.dimension,
            scope: 'save',
            terminal: true,
            evidenceRefs: this._clone(source.evidenceRefs || []),
            motifs: this._clone(source.motifs || []),
            atmosphere: source.atmosphere,
            displayName: source.displayName || '',
            entryPrompt: source.entryPrompt || '',
            clues: this._clone(source.clues || []),
            discoveryMode: source.discoveryMode || 'open'
        };
        this._status('正在采用前机器复核；不会调用 AI，也不会保存。');
        let report;
        try {
            const validation = await EditorAPI.validateRealmAssistCandidate(current.sceneId, this._normalizedForSubmit(current), candidatePayload, authorTarget);
            if (!validation.success) {
                const readable = this._readableServerError(validation);
                this._status(readable.message || '作者草稿复核未通过，请修改后再采用。', true, readable.code);
                return validation;
            }
            report = validation.data;
            current.candidate = this._clone({
                ...report.candidate,
                authorTarget: validation.data.authorTarget || authorTarget,
                motifEvidence: report.motifEvidence || [],
                clueEvidence: report.clueEvidence || [],
                issues: report.issues || [],
                adoptable: report.adoptable === true
            });
        } catch (error) {
            this._status(`采用前复核网络请求失败：${error.message || '请稍后重试'}`, true, 'AUTHOR_DRAFT_VALIDATION_FAILED');
            return { success: false, code: 'AUTHOR_DRAFT_VALIDATION_FAILED' };
        }
        if (!report.adoptable) {
            this._status('仍有未通过证据校验的草稿项，不能采用；请删除或替换。', true, 'AUTHOR_DRAFT_EVIDENCE_REQUIRED');
            this._rerender('realmAssistRegenerate');
            return { success: false, code: 'AUTHOR_DRAFT_EVIDENCE_REQUIRED', issues: report.issues };
        }
        const candidate = this._clone(report.candidate);
        delete candidate.parentSceneId;
        const resetDesign = current.clearRequested || !current.configured;
        let adoptedKey = resetDesign ? null : current.selectedKey;
        this._mutate(current, design => {
            const base = resetDesign ? this._defaultDesign() : design;
            let blueprint = base.authorBlueprints.find(item => item.passageKey === adoptedKey);
            if (!blueprint) {
                blueprint = this._defaultBlueprint(current.scene);
                base.authorBlueprints.push(blueprint);
                adoptedKey = blueprint.passageKey;
            }
            const stableKey = blueprint.passageKey;
            Object.assign(blueprint, candidate, {
                passageKey: stableKey,
                enabled: true,
                scope: 'save',
                terminal: true
            });
            return base;
        });
        current.selectedKey = adoptedKey;
        current.configured = true;
        current.clearRequested = false;
        current.view = 'editor';
        current.step = 1;
        this._status('作者草稿已采用到当前卡片，稳定标识不变；采用不等于保存，请点击页面保存后才归作者。');
        this._rerender('realmDisplayName');
        return { success: true, passageKey: adoptedKey, persisted: false };
    },

    didSave(sceneId, value) {
        const current = this._states[sceneId];
        if (!current) return;
        if (value === null) {
            current.configured = false;
            current.clearRequested = false;
            current.view = 'cards';
        } else {
            current.design = this._normalizeDesign(this._clone(value), current.scene);
            current.originalDesign = this._clone(current.design);
            current.configured = true;
            current.clearRequested = false;
            if (!current.design.authorBlueprints.some(item => item.passageKey === current.selectedKey)) {
                current.selectedKey = current.design.authorBlueprints[0]?.passageKey || null;
                current.view = 'cards';
            }
        }
        current.dirty = false;
        current.candidate = null;
        current.advancedOverride = false;
        current.advancedDraft = null;
        current.committedFingerprint = JSON.stringify(this._clone(value ?? null));
        current.message = {
            text: current.selectedKey ? '游境设计已保存；当前选中图纸保持不变。' : '游境设计已保存。',
            isError: false,
            code: 'REALM_DESIGN_SAVED'
        };
    }
};

window.SceneRealmEditor = SceneRealmEditor;
