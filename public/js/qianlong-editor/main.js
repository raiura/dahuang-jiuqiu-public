/**
 * qianlong-editor/main.js — 装配入口（TD-B V1·B15）
 * URL 参数（?characterId=&save=·window.open 带参先形 game-characters-panel.js:913）→
 * api.loadQianlong → state 灌入 → tree/tags 渲染 → 三栏事件绑定。URL 缺参→提示+localStorage 兜底。
 */
(function () {
  'use strict';

  async function boot() {
    const qs = new URLSearchParams(window.location.search);
    // ★P2-12：玩家"没选档"的提示 —— **唯一一处字面**（与玩家页 `user-character.html` 的
    //   `PLAYER_BEAD_NO_SAVE_HINT` **逐字相同**：两处 fail-loud 不许出现两种说法）。
    const PLAYER_NO_SAVE_TIP = '请选择要编辑的存档（在「🐉 出生档案 · 潜龙珠」面板里选一个存档，玩家珠子按存档隔离）';
    // ★P2-14·D-3（受众错位修正·最小 3 行）：NPC 侧（`ownerType` 缺省 = `character`）拿到的是
    //   **玩家专用**文案（"…出生档案·潜龙珠 面板…玩家珠子按存档隔离"）= 对 NPC 用户说玩家的话。
    //   真机可达：`public/js/game/modules/game-characters-panel.js:921` 无活动档时拼出 `?…&save=null`
    //   ⇒ 本文件 `:29` 落 `saveId='null'` ⇒ `api.js` 缺参守卫抛错 ⇒ 走下方 catch 分支。
    //   ⇒ **ownerType 感知**：NPC 语境给 NPC 的话（指向"游戏内选择存档"），玩家侧**文案一字不动**。
    const NPC_NO_SAVE_TIP = '缺少存档 id——该存档不存在或尚未选择（请先在游戏内选择一个存档，再打开潜龙珠编辑器）';
    const s = QE.state;
    // ★TD-FACTIONREL-TL3（2026-09-18·令 §三 TL-3b-9）：`?factionId=` 灌同一 characterId 槽（与既有参数等价并存·不互斥）
    s.characterId = qs.get('characterId') || qs.get('char') || qs.get('factionId') || '';
    // ★TD-PLAYERGUARD2 P2-8（2026-09-12 小地道·D4）：**owner 参数化**——
    //   `?ownerType=playerCharacter`（玩家自定义角色）⇒ 端点前缀落 `/api/user-characters`。
    //   缺省（不带参）= NPC（`character` + `/api/characters`）⇒ 既有入口行为**逐字不变**。
    const urlOwnerType = qs.get('ownerType') || qs.get('owner') || '';
    if (urlOwnerType) {
      QEApi.setOwner({ ownerType: urlOwnerType, base: qs.get('base') || '' });
    }
    s.ownerType = QEApi.getOwner().ownerType;
    s.ownerBase = QEApi.getOwner().base;
    // TD-B2·B2-15（丙案·E1/E2）：缺省=模板层（角色过去正源·免选档——「没有找到存档」报错根除）；
    // URL 显式带 ?save=<真实档> 才进档内只读对照态（E4 修改权候 TD-B3·首版只读）
    const urlSave = qs.get('save');
    if (urlSave && urlSave !== QE.TEMPLATE_SAVE_ID) {
      s.saveId = urlSave;
      s.mode = 'readonly-save';
    } else {
      s.saveId = QE.TEMPLATE_SAVE_ID;
      s.mode = 'template';
    }
    // ★TD-FACTIONREL-TL3（令 §三 TL-3b-9·定音 #6）：势力 = **档内可编态**（TL-6 前无模板层）。
    //   faction + 真实档 ⇒ `mode='faction-save'`（readonlyMode 判据只认 'readonly-save' ⇒ bead-editor 零闸改即可编）。
    // ★TL-6（W6·雷 2026-09-19 T2 定音）：**无档/哨兵档 ⇒ 放行进模板态**（势力模板层已开通——
    //   徽记「🏛️ 势力正源」·改前此处是「请先开档」响亮提示并 return·现照角色缺省模板态同构）。
    const isFaction = s.ownerType === 'faction';
    if (isFaction && urlSave && urlSave !== QE.TEMPLATE_SAVE_ID) {
      s.saveId = urlSave;
      s.mode = 'faction-save';
    }
    // ★TD-FACTIONREL-TL4（2026-09-18·令 §六 Q-1 A 案/Q-5·P1 §二-21）：天下大势 = **档内可编态**
    //   （world 无模板层·TL-6 是终局·与 faction 同形态并列——**变量上并列·不改名**）。
    //   world + 真实档 ⇒ `mode='world-save'`（可编·readonlyMode 判据只认 'readonly-save' ⇒ 零闸改）。
    // ★TL-6（W6）：**无档/哨兵档 ⇒ 放行进模板态**（天下模板层已开通·徽记「🌐 天下正源」）。
    //   ★入口参数槽（§九.2-③ 定夺）：`characterId=world`（灌同一槽·不引 `?id=` 新参）。
    const isWorld = s.ownerType === 'world';
    if (isWorld && urlSave && urlSave !== QE.TEMPLATE_SAVE_ID) {
      s.saveId = urlSave;
      s.mode = 'world-save';
    }
    s.gameId = qs.get('game') || localStorage.getItem('galgame_current_game_id') || 'dahuang-jiuqiu-v3';
    // ★P2-16·B.7/B.8（雷定音 D7）：三个**只读展示/同步目标**参数（全部来自**玩家页选择器**·缺省空串
    //   ⇒ NPC 侧与旧入口**一字不变**）：
    //     · `saveName`      —— 档内只读徽记里的**档名**（B.8「📄 档内副本 · <档名>（只读对照）」）；
    //     · `syncTarget`    —— **同步目标档 id**（B.7：玩家维度**不得**再读 `galgame_current_save_id`）；
    //     · `syncTargetName`—— 同步按钮文案里的档名（B.7「按钮文案含档名」）。
    s.saveName = qs.get('saveName') || '';
    s.syncTarget = qs.get('syncTarget') || '';
    s.syncTargetName = qs.get('syncTargetName') || '';
    // ★TD-PLAYERGUARD2 P2-12（2026-09-12 小地道·雷实测抓获「gameId 缺失」）：书号**统一下发**——
    //   三个 GET（loadQianlong/loadRelationships/drillPath）与 regenerate **同口径**都带 `gameId`
    //   （判例㉑ 对称化：改前三个 GET 都不带 ⇒ 玩家侧必然取不到书号）。
    QEApi.setGameId(s.gameId);
    // ★P2-14·D-1：`verifySave` **显式标记**（玩家页入口 URL 显式携带 `&verifySave=1`）⇒ 三个 GET 都带它；
    //   ★缺省（NPC 既有入口不带该参）⇒ `false` ⇒ 请求串**逐字不变**（H-1 面零回归·判例㉓ 默认值就是契约）。
    s.verifySave = qs.get('verifySave') === '1' || qs.get('verifySave') === 'true';
    QEApi.setVerifySave(s.verifySave);

    if (!s.characterId) {
      document.getElementById('qeCharMeta').textContent = '缺角色参数——请从角色面板或设置页打开（?characterId=）';
      return;
    }

    // ★P2-16·D5/D7（2026-09-12 雷定音「**自定义角色确实也要模板层**」）：**撤销 P2-12 的
    //   "玩家无真实档就不进编辑器"闸**。改前该闸把"玩家 + 无 `save`（= 模板层）"直接判 fail-loud
    //   ⇒ 玩家**永远进不了可编态**（= 雷实测「没做完，没有完整做完 NPC 那种功能」的根因之一）。
    //   改后：玩家 + 模板层（`save` 缺省 / `save=__template__`）⇒ **合法**（`mode='template'` = 可编·
    //   与 NPC 同姿态·D5）；书号由玩家页入口的 `&game=<书>` 带（D6：模板层**按书**），缺书号时后端按
    //   `template-no-game` **响亮归因**（不再谎称"没选档"·判例㉒）。
    //   ★玩家页对**具体档**仍带 `&save=<档>&verifySave=1` ⇒ 那一路仍落 `readonly-save`（只读对照·D7）。
    //   ★`PLAYER_NO_SAVE_TIP` 保留：`save=null` / `save=undefined` 一类**垃圾值**（`game-characters-panel`
    //     的 `&save=${currentSaveId}` 形态）仍走 `api.js` 缺参守卫 ⇒ 由下方 catch 分受众呈现。

    // TD-B2·B2-15：顶栏模式徽记（两态 CSS 类·qe-badge-mode）
    // ★P2-8：玩家 owner 追加身份标记——避免"打开的是谁"含糊（TP-1 的判据面）
    // ★P2-16·B.8（令文逐字）：玩家模板层 ⇒「👤 玩家角色 · 📜 他的过去正源」；
    //   玩家档内 ⇒「👤 玩家角色 · 📄 档内副本 · <档名>（只读对照）」（档名走 URL `&saveName=`·无名回落尾 8 位）；
    //   ★NPC 两种态**逐字不变**（`ownerNote` 为空 ⇒ 与改前同一串）。
    const badge = document.getElementById('qeModeBadge');
    const isPlayer = s.ownerType === 'playerCharacter';
    const ownerNote = isPlayer ? '👤 玩家角色 · ' : '';
    if (badge) {
      if (isFaction && s.mode === 'template') {
        // ★TL-6（W6·令 §一）：势力**模板态**徽记——「🏛️ 势力正源」（照角色徽记先形·正源金色系·可编）
        badge.textContent = '🏛️ 势力正源';
        badge.className = 'qe-badge-mode template';
      } else if (isWorld && s.mode === 'template') {
        // ★TL-6（W6）：天下**模板态**徽记——「🌐 天下正源」（同上）
        badge.textContent = '🌐 天下正源';
        badge.className = 'qe-badge-mode template';
      } else if (isFaction) {
        // ★TD-FACTIONREL-TL3（令 §三 TL-3b-9③/TL-3c）：势力徽记显式可见档名（档间不同步警示——事件珠档级存储）
        const factionSaveLabel = s.saveName || (s.saveId || '').slice(-8);
        badge.textContent = `🏛️ 势力 · 📄 档内珠串 · ${factionSaveLabel}`;
        badge.className = 'qe-badge-mode readonly';   // 视觉沿用档内徽记色系（但 mode='faction-save' **可编**）
      } else if (isWorld) {
        // ★TD-FACTIONREL-TL4（P1 §二-21③）：天下大势徽记显式可见档名（档间不同步警示同族·TL-4c）
        const worldSaveLabel = s.saveName || (s.saveId || '').slice(-8);
        badge.textContent = `🌐 天下大势 · 📄 档内珠串 · ${worldSaveLabel}`;
        badge.className = 'qe-badge-mode readonly';   // 视觉沿用档内徽记色系（但 mode='world-save' **可编**）
      } else if (s.mode === 'template') {
        badge.textContent = isPlayer
          ? '👤 玩家角色 · 📜 他的过去正源'
          : (ownerNote + '📜 模板层 · 角色过去正源');   // NPC 侧与改前**同一串**（ownerNote 为空）
        badge.className = 'qe-badge-mode template';
      } else {
        const saveLabel = (isPlayer && s.saveName) ? s.saveName : (s.saveId || '').slice(-8);
        badge.textContent = ownerNote + `📄 档内副本 · ${saveLabel}（只读对照）`;
        badge.className = 'qe-badge-mode readonly';
      }
    }

    // ★TL-3 补修（2026-09-18 雷实测抓获「存档被定死了一个，不能选其他的」）：
    //   势力档内可编态（faction-save）⇒ 顶栏**档位选择器**（`#qeSaveSelect`）——
    //   换档 = 整页带参重载（`save`/`saveName` 两参置换·boot 单入口，不造第二套刷新链·判例㉑）。
    //   ★只开势力侧：角色/玩家态的档语义由入口面板定（D7 定音·档内只读对照），不在此扩面。
    //   列表取不到（断网/401 跳登录之外）⇒ 静默兜底——当前档仍可编，选择器不显示。
    const saveSel = document.getElementById('qeSaveSelect');
    // ★TD-FACTIONREL-TL4（P1 §二-21④）：world 档内可编态同开档位选择器（**追加式**·保 TL-3 锚⑫ 子串）
    if (saveSel && ((isFaction && s.mode === 'faction-save') || (isWorld && s.mode === 'world-save'))) {
      try {
        const saves = await QEApi.loadSaves(s.gameId);
        if (saves.length) {
          // DOM API 建树（不用 innerHTML——档名是用户数据，防注入）
          for (const v of saves) {
            const opt = document.createElement('option');
            opt.value = v.id;
            opt.textContent = `📄 ${v.name || ('…' + v.id.slice(-8))}`;
            if (v.id === s.saveId) opt.selected = true;
            saveSel.appendChild(opt);
          }
          // 当前档不在列表里（如已软删/他书档）⇒ 补一项占位，避免选择器显示成别人的档
          if (!saves.some(v => v.id === s.saveId)) {
            const opt = document.createElement('option');
            opt.value = s.saveId;
            opt.textContent = `📄 （当前档·不在列表）…${(s.saveId || '').slice(-8)}`;
            opt.selected = true;
            saveSel.appendChild(opt);
          }
          saveSel.style.display = '';
          saveSel.addEventListener('change', () => {
            const ns = saves.find(v => v.id === saveSel.value);
            const qs2 = new URLSearchParams(window.location.search);
            qs2.set('save', saveSel.value);
            qs2.set('saveName', (ns && ns.name) || '');
            window.location.href = 'qianlong-editor.html?' + qs2.toString();
          });
        }
      } catch (e) { /* 选择器数据源失败不阻塞编辑（当前档仍可编） */ }
    }

    // TD-B2·B2-16：「同步到当前档」按钮（有活动档时可用·模板模式专属——档内对照无需自同步）
    // ★P2-16·B.7（雷定音 D7）：**玩家维度**的同步目标 = **玩家页选择器所选档**（URL `&syncTarget=` 传入）
    //   —— 改前无分支地读 `localStorage.galgame_current_save_id`（= 游戏内最后一次玩的档 =
    //   雷 2026-09-12 点名的"**随机抓**"）。
    //   ★**NPC 侧一字不动**：目标仍取游戏当前档、确认文案与按钮文案逐字不变。
    const syncBtn = document.getElementById('qeSyncBtn');
    // ★TL-6（W5/W6·T2 拆闸后）：faction/world 模板态（mode='template'·上方放行）⇒ 本钮**照角色侧同支显示**
    //   （同步钮文案照角色侧 NPC 文案·目标=localStorage 当前档——E2 显式同步对 faction/world 合法·后端 W5 已拆 world 闸）。
    //   改前 faction/world 的 mode='faction-save'/'world-save' ≠ 'template' ⇒ 走 else 支天然隐藏（TL-3/TL-4 注释存照）。
    const npcCurSave = localStorage.getItem('galgame_current_save_id') || '';
    const curSave = isPlayer ? (s.syncTarget || '') : npcCurSave;
    const curSaveName = isPlayer ? (s.syncTargetName || '') : '';
    const curLabel = curSaveName || (curSave || '').slice(-8);
    if (syncBtn) {
      if (s.mode === 'template' && curSave) {
        syncBtn.style.display = '';
        // ★2026-09-28 雷定音（「同步到当前存档的按钮，做成下拉框会好些」）：
        //   模板正源 = **一次编写·多档下发**，而改前同步目标是**隐式**的
        //   （NPC 侧 `localStorage.galgame_current_save_id`=游戏内最后玩的档·玩家侧 `&syncTarget=`）——
        //   编辑器里**看不见也选不了**。本批把目标显式化：`#qeSyncTarget` 下拉（单选 + 末项「🌐 全部档」逐档下发）。
        //   ★**零回归铁律**：列表取不到 / 控件缺失（老页面缓存、沙箱无 DOM 能力）⇒ **逐字退回改前行为**
        //     （目标=隐式当前档·NPC 侧文案沿用 HTML 默认、玩家侧「⛴ 同步到「档名」」），既有锚零改动。
        const syncSel = document.getElementById('qeSyncTarget');
        let targetSave = curSave;                    // 默认 = 隐式当前档（一键行为不变）
        let targetLabel = curLabel;
        let allTargets = [];                         // 非空 ⇒「全部档」模式
        let selReady = false;                        // 下拉是否真的渲染出来（决定是否覆写按钮文案）
        const paintSyncBtn = () => {
          syncBtn.textContent = allTargets.length
            ? `⤴ 同步到全部 ${allTargets.length} 档`
            : `⤴ 同步到「${targetLabel}」`;
        };
        if (syncSel && typeof document.createElement === 'function') {
          try {
            const saves = await QEApi.loadSaves(s.gameId);
            if (Array.isArray(saves) && saves.length) {
              // ★隐式目标若有**档名**（NPC 侧改前只知道档 ID 尾号）⇒ 用名字（下拉已取到列表·顺手纠正显示）
              const curHit = saves.find(v => v.id === curSave);
              if (curHit && curHit.name) targetLabel = curHit.name;
              const mk = (val, text, selected) => {
                const o = document.createElement('option');   // DOM API 建树（档名是用户数据·防注入）
                o.value = val; o.textContent = text; if (selected) o.selected = true;
                return o;
              };
              // 隐式目标不在列表（已软删/他书档）⇒ 补占位并选中，避免下拉默认跳到别人的档
              if (curSave && !saves.some(v => v.id === curSave)) {
                syncSel.appendChild(mk(curSave, `📄 （当前档·不在列表）…${(curSave || '').slice(-8)}`, true));
              }
              for (const v of saves) {
                syncSel.appendChild(mk(v.id, `📄 ${v.name || ('…' + v.id.slice(-8))}`, v.id === curSave));
              }
              syncSel.appendChild(mk('__ALL__', `🌐 全部档（${saves.length} 个）`, false));
              syncSel.style.display = '';
              selReady = true;
              syncSel.addEventListener('change', () => {
                const val = syncSel.value;
                if (val === '__ALL__') { allTargets = saves.slice(); targetSave = ''; paintSyncBtn(); return; }
                const hit = saves.find(v => v.id === val);
                allTargets = []; targetSave = val;
                targetLabel = (hit && hit.name) || (val || '').slice(-8);
                paintSyncBtn();
              });
            }
          } catch (e) { /* 列表取不到 ⇒ 退回隐式目标（改前行为·不阻塞同步） */ }
        }
        if (selReady || isPlayer) paintSyncBtn();    // NPC 侧仅在下拉真渲染出来时才改写文案（否则一字不动）
        syncBtn.addEventListener('click', async () => {
          const isAll = allTargets.length > 0;
          const okTip = isAll
            ? `把模板层当前版本同步到全部 ${allTargets.length} 个档？\n逐档：补缺+刷 pristine 骨架；玩家填过血肉的珠保留（保血肉）。`
            : (isPlayer
              ? `把模板层当前版本同步到「${targetLabel}」？\n补缺+刷 pristine 骨架；玩家填过血肉的珠保留（保血肉）。`
              : `把模板层当前版本同步到活动档 ${targetLabel}？\n补缺+刷 pristine 骨架；玩家填过血肉的珠保留（保血肉）。`);
          if (!window.confirm(okTip)) return;
          try {
            if (isAll) {
              const rows = [];
              let okN = 0;
              for (const v of allTargets) {                      // 逐档串行（不并发：单档写库量大·失败要可归因）
                const nm = v.name || ('…' + String(v.id).slice(-8));
                try {
                  const r = await QEApi.syncTemplate(s.characterId, v.id);
                  okN += 1;
                  rows.push(`${nm}=补缺 ${r.added}/刷骨架 ${r.refreshed}/保血肉 ${r.preservedFlesh}`);
                } catch (e) { rows.push(`${nm}=❌${e.message}`); }
              }
              QE.result(`✅ 全档同步 ${okN}/${allTargets.length} —— ${rows.join(' ｜ ')}`, okN === allTargets.length);
            } else {
              const r = await QEApi.syncTemplate(s.characterId, targetSave);
              QE.result(`✅ 同步完成：补缺 ${r.added} · 刷骨架 ${r.refreshed} · 保血肉 ${r.preservedFlesh}`, true);
            }
            const d = await QEApi.loadQianlong(s.characterId, s.saveId);
            QE.state.data = d;
            QETree.render();
          } catch (e) { QE.result('❌ 同步失败: ' + e.message, false); }
        });
      } else {
        syncBtn.style.display = 'none';
      }
    }

    // ★TD-FACTIONREL-TL3（令 §三 TL-3b-9⑤）：势力侧重建按钮文案（regenerate 端点内分流
    //   ensureFactionFrameworkBeads·foundingTime 锚）——按 ownerType 覆写 textContent（HTML 缺省文案不动）
    if (isFaction) {
      const regenBtn = document.getElementById('qeRegenBtn');
      if (regenBtn) regenBtn.textContent = '↻ 重建势力框架珠';
      const regenForceBtn = document.getElementById('qeRegenForceBtn');
      if (regenForceBtn) regenForceBtn.textContent = '↻↻ 强制重建势力骨架';
    }
    // ★TD-FACTIONREL-TL4（P1 §二-21⑤）：天下大势侧重建按钮文案（regenerate 端点内分流
    //   ensureWorldFrameworkBeads·世界原点锚恒有）——HTML 缺省文案不动
    if (isWorld) {
      const regenBtn = document.getElementById('qeRegenBtn');
      if (regenBtn) regenBtn.textContent = '↻ 重建天下大势框架珠';
      const regenForceBtn = document.getElementById('qeRegenForceBtn');
      if (regenForceBtn) regenForceBtn.textContent = '↻↻ 强制重建天下大势骨架';
    }
    document.getElementById('qeRegenBtn').addEventListener('click', () => QERegen.run(false));
    document.getElementById('qeRegenForceBtn').addEventListener('click', () => QERegen.run(true));
    // 常驻结果条关闭钮（2026-09-02 雷定音补强）
    const rc = document.getElementById('qeResultClose');
    if (rc) rc.addEventListener('click', () => { document.getElementById('qeResultBar').className = 'qe-resultbar'; });
    // 2026-09-03 雷定音（中栏太宽又空）：select=null=空选 → 中栏渲染全链总览（方案B·编年时间轴模块），
    // 不再空留"从左栏选择一个节点"大段空白。ref：public/js/qianlong-editor/timeline.js renderOverview()
    QE.on('select', sel => {
      QE.state.selected = sel;
      if (!sel) { QETimeline.renderOverview(); return; }
      QEEditor.renderSelection(sel);
    });

    try {
      const d = QE.state.data = await QEApi.loadQianlong(s.characterId, s.saveId);
      s.charName = d.name || s.characterId;
      document.getElementById('qeCharMeta').textContent = `角色：${s.charName}`;
      const g = d.groups || {};
      const depthBits = [];
      if ((g.frameworkHigh || []).length) depthBits.push(`运会×${g.frameworkHigh.length}`);
      if ((g.eraFramework || []).length) depthBits.push(`世×${g.eraFramework.length}`);
      if ((g.yearFramework || []).length) depthBits.push(`年×${g.yearFramework.length}`);
      depthBits.push(`事件×${(g.eventBeads || []).length}`);
      document.getElementById('qeDepthMeta').textContent = depthBits.join(' · ');
      QETree.render();
      await QETags.render();
      // 2026-09-03 雷定音：默认空选态渲染全链总览（中栏不空留）——boot 无 select 事件·主动触发
      QETimeline.renderOverview();
    } catch (e) {
      // ★P2-12 要求②：缺档守卫抛的是**明确错误**（api.js `MISSING_SAVE_ID_ERROR`）⇒ 呈现为
      //   **可理解**提示（**不得**把后端的「gameId 缺失」文案透给用户·判例㉒）
      //   ★P2-14·D-3：按 **ownerType** 分受众（NPC 语境给 NPC 的话·玩家侧逐字不动）
      const msg = (e && e.message) || String(e);
      const tip = msg === QEApi.MISSING_SAVE_ID_ERROR
        ? (s.ownerType === 'playerCharacter' ? PLAYER_NO_SAVE_TIP : NPC_NO_SAVE_TIP)
        : ('载入失败: ' + msg);
      QE.toast(tip, 6000);
      QE.result(tip, false);
      document.getElementById('qeCharMeta').textContent = tip;
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
