'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const actionButtons = [...document.querySelectorAll('button[data-action]')];
  const fixtureControls = [$('save-select'), $('passage-select')];
  let logStarted = false;
  let serverAvailable = false;

  function toolsEnabled() {
    try {
      return localStorage.getItem('galgame_test_tools') === '1';
    } catch (_) {
      return false;
    }
  }

  function refreshGate() {
    const enabled = toolsEnabled();
    const canOperate = enabled && serverAvailable;
    for (const button of actionButtons) button.disabled = !canOperate;
    for (const control of fixtureControls) control.disabled = !canOperate;
    $('gate-panel').hidden = enabled;
    $('test-tool-badge').textContent = !enabled
      ? '测试工具关闭 · 不可操作'
      : (serverAvailable ? 'testTool=true · 请求带 x-test-tools:1' : '测试服务不可用 · 不可操作');
    if (!enabled) $('request-state').textContent = '未开启测试工具，零请求';
    else if (!serverAvailable) $('request-state').textContent = '测试服务不可用，不可操作';
    return canOperate;
  }

  async function probeServer() {
    if (!toolsEnabled()) {
      serverAvailable = false;
      refreshGate();
      return;
    }
    try {
      const response = await fetch('/api/test/terminal-realm/status', {
        headers: { 'x-test-tools': '1' }
      });
      const body = await response.json();
      serverAvailable = response.ok && body.success && body.data?.available === true;
    } catch (_) {
      serverAvailable = false;
    }
    refreshGate();
  }

  function appendLog(text) {
    if (!logStarted) {
      $('action-log').replaceChildren();
      logStarted = true;
    }
    const item = document.createElement('li');
    item.textContent = text;
    $('action-log').prepend(item);
  }

  function renderResult(result) {
    $('view-name').textContent = result.view === 'parent' ? '父场景视图' : '游境视图';
    $('realm-state').textContent = result.failed ? `${result.state}（失败，可显式重试）` : `${result.state} / ${result.mode}`;
    $('local-realm-id').textContent = result.localRealmId || '—';
    $('generator-calls').textContent = String(result.generatorCalls);
    $('current-user').textContent = result.userId;
    $('current-save').textContent = result.saveId;
    $('request-state').textContent = `${result.action} 已返回 · testTool=${result.testTool}`;
    if (result.sealedText !== null) $('sealed-text').textContent = result.sealedText;
    if (result.state === 'latent') $('sealed-text').textContent = '尚未生成；可显式 enter。';
    if (result.machineText) $('machine-text').textContent = result.machineText;
    $('failure-panel').hidden = !result.failed;
    $('failure-text').textContent = result.error || '';
    $('retry-button').hidden = !result.failed;
    appendLog(`${result.action} → state=${result.state} · mode=${result.mode} · view=${result.view} · generatorCalls=${result.generatorCalls}`);
  }

  async function request(action) {
    if (!refreshGate()) return null;
    $('request-state').textContent = `${action} 请求中…`;
    const payload = {
      userId: $('user-id').value,
      saveId: $('save-select').value,
      parentSceneId: $('parent-scene-id').value,
      passageId: $('passage-select').value
    };
    try {
      const response = await fetch(`/api/test/terminal-realm/${action}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-tools': '1'
        },
        body: JSON.stringify(payload)
      });
      const body = await response.json();
      if (!response.ok || !body.success) {
        const message = body.message || `HTTP ${response.status}`;
        $('request-state').textContent = `${action} 失败：${message}`;
        appendLog(`${action} → 请求失败：${message}`);
        return null;
      }
      renderResult(body.data);
      return body.data;
    } catch (error) {
      $('request-state').textContent = `${action} 网络异常：${error.message}`;
      appendLog(`${action} → 网络异常：${error.message}`);
      return null;
    }
  }

  for (const button of actionButtons) {
    button.addEventListener('click', () => request(button.dataset.action));
  }
  for (const control of fixtureControls) {
    control.addEventListener('change', () => {
      $('current-save').textContent = $('save-select').value;
      $('realm-state').textContent = 'latent（夹具已切换，等待显式动作）';
      $('local-realm-id').textContent = '—';
      $('generator-calls').textContent = '0';
      $('failure-panel').hidden = true;
      $('retry-button').hidden = true;
      $('request-state').textContent = '夹具已切换，尚未请求';
    });
  }
  window.addEventListener('storage', () => { probeServer(); });
  refreshGate();
  if (toolsEnabled()) probeServer();
})();
