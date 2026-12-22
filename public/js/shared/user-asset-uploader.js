/**
 * 共用本机图片上传控件（TD-20261220-CG-LOCAL-IMG1）
 * IIFE、零依赖、无构建；挂 window.DHUserAsset。
 * 用法：宿主元素加 data-user-asset-uploader + data-target-input="#输入框选择器"。
 */
(function (global) {
  'use strict';

  var MAX_BYTES = 8 * 1024 * 1024;
  var ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  var ACCEPT_ATTR = 'image/png,image/jpeg,image/webp,image/gif';
  var EMPTY_MESSAGE = '图片 URL 不能为空';
  var INVALID_MESSAGE = 'url 格式不受支持（仅允许 http(s)://、/user-assets/… 或站内相对路径）';
  var UNSUPPORTED_MESSAGE = '仅支持 PNG / JPEG / WebP / GIF 图片，不支持 SVG';
  var TOO_LARGE_MESSAGE = '图片超过 8MB 上限';
  var WHITESPACE_OR_CONTROL = /[\s\u0000-\u001F\u007F]/;
  var boundHosts = typeof WeakSet === 'function' ? new WeakSet() : null;
  var fallbackBound = [];

  function okResult() {
    return { ok: true, code: null, message: '' };
  }

  function failResult(code, message) {
    return { ok: false, code: code, message: message };
  }

  // 与后端 backend/utils/imageUrl.js 同一张规则矩阵（纯函数、零 IO）。
  function validateImageUrl(value, opts) {
    var required = !!(opts && opts.required);
    if (typeof value !== 'string') return failResult('invalid', INVALID_MESSAGE);
    if (value.trim() === '') {
      return required ? failResult('empty', EMPTY_MESSAGE) : okResult();
    }
    if (WHITESPACE_OR_CONTROL.test(value)) return failResult('invalid', INVALID_MESSAGE);
    if (value.indexOf('\\') !== -1) return failResult('invalid', INVALID_MESSAGE);

    if (/^https?:\/\//i.test(value)) {
      try {
        var parsed = new URL(value);
        if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
          return okResult();
        }
      } catch (_) {
        // fall through to invalid
      }
      return failResult('invalid', INVALID_MESSAGE);
    }

    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return failResult('invalid', INVALID_MESSAGE);
    if (value.indexOf('//') === 0) return failResult('invalid', INVALID_MESSAGE);

    if (value.indexOf('/user-assets/') === 0) {
      var name = value.slice('/user-assets/'.length);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return failResult('invalid', INVALID_MESSAGE);
      if (name.indexOf('..') !== -1) return failResult('invalid', INVALID_MESSAGE);
      return okResult();
    }

    if (value.charAt(0) === '/') {
      var absPath = value.split(/[?#]/)[0];
      var absSegs = absPath.split('/');
      for (var i = 0; i < absSegs.length; i++) {
        if (absSegs[i] === '..') return failResult('invalid', INVALID_MESSAGE);
      }
      return okResult();
    }

    if (value.indexOf('./') === 0) {
      var rest = value.slice(2);
      if (!rest) return failResult('invalid', INVALID_MESSAGE);
      var relPath = rest.split(/[?#]/)[0];
      var relSegs = relPath.split('/');
      for (var j = 0; j < relSegs.length; j++) {
        if (relSegs[j] === '..') return failResult('invalid', INVALID_MESSAGE);
      }
      return okResult();
    }

    return failResult('invalid', INVALID_MESSAGE);
  }

  function readTokenFallback() {
    try {
      if (!global.APP_CONFIG || !global.APP_CONFIG.KEYS) return null;
      var tokenKey = global.APP_CONFIG.KEYS.TOKEN;
      if (!tokenKey) return null;
      return global.localStorage ? global.localStorage.getItem(tokenKey) : null;
    } catch (_) {
      return null;
    }
  }

  function buildAuthHeaders(contentType) {
    var headers = {};
    var used = false;
    if (typeof global.getAuthHeaders === 'function') {
      try {
        var base = global.getAuthHeaders();
        if (base && typeof base === 'object') {
          for (var key in base) {
            if (Object.prototype.hasOwnProperty.call(base, key)) headers[key] = base[key];
          }
          used = true;
        }
      } catch (_) {
        used = false;
      }
    }
    if (!used) {
      var token = readTokenFallback();
      if (token) headers['Authorization'] = 'Bearer ' + token;
    }
    headers['Content-Type'] = contentType;
    return headers;
  }

  var bound = function (host) {
    if (boundHosts) return boundHosts.has(host);
    return fallbackBound.indexOf(host) !== -1;
  };
  var markBound = function (host) {
    if (boundHosts) boundHosts.add(host);
    else fallbackBound.push(host);
  };

  function attach(hostEl) {
    if (!hostEl || bound(hostEl)) return;
    markBound(hostEl);
    try {
      var targetSelector = hostEl.getAttribute('data-target-input') || '';
      var targetInput = targetSelector ? document.querySelector(targetSelector) : null;
      var uploading = false;
      var localPreviewUrl = null;
      var previewToken = 0;

      hostEl.classList.add('user-asset-uploader');
      while (hostEl.firstChild) hostEl.removeChild(hostEl.firstChild);

      var zone = document.createElement('div');
      zone.className = 'user-asset-dropzone';
      zone.setAttribute('role', 'button');
      zone.setAttribute('tabindex', '0');
      zone.textContent = '拖到此处 / 点击选择图片';

      var hint = document.createElement('div');
      hint.className = 'user-asset-hint';
      hint.textContent = 'PNG / JPEG / WebP / GIF，单张 ≤ 8MB';

      var fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = ACCEPT_ATTR;
      fileInput.className = 'user-asset-file-input';
      fileInput.style.display = 'none';

      var previewWrap = document.createElement('div');
      previewWrap.className = 'user-asset-preview';
      previewWrap.style.display = 'none';
      var previewImg = document.createElement('img');
      previewImg.className = 'user-asset-preview__img';
      previewImg.alt = '图片预览';
      previewImg.style.display = 'none';
      var previewFallback = document.createElement('div');
      previewFallback.className = 'user-asset-preview__fallback';
      previewFallback.textContent = '无法预览';
      previewFallback.style.display = 'none';
      previewWrap.appendChild(previewImg);
      previewWrap.appendChild(previewFallback);

      var statusEl = document.createElement('div');
      statusEl.className = 'user-asset-status';

      hostEl.appendChild(zone);
      hostEl.appendChild(hint);
      hostEl.appendChild(fileInput);
      hostEl.appendChild(previewWrap);
      hostEl.appendChild(statusEl);

      function setStatus(text, isError) {
        statusEl.textContent = text || '';
        if (isError) statusEl.classList.add('is-error');
        else statusEl.classList.remove('is-error');
      }

      function revokeLocalPreview() {
        if (localPreviewUrl) {
          try {
            if (global.URL && typeof global.URL.revokeObjectURL === 'function') {
              global.URL.revokeObjectURL(localPreviewUrl);
            }
          } catch (_) {}
          localPreviewUrl = null;
        }
      }

      function showLocalPreview(objUrl) {
        previewToken++;
        var myToken = previewToken;
        previewWrap.style.display = 'flex';
        previewFallback.style.display = 'none';
        previewImg.style.display = 'block';
        previewImg.onload = function () {
          if (myToken !== previewToken) return;
          previewImg.style.display = 'block';
          previewFallback.style.display = 'none';
        };
        previewImg.onerror = function () {
          if (myToken !== previewToken) return;
          previewImg.style.display = 'none';
          previewFallback.style.display = 'block';
          previewFallback.textContent = '无法预览';
        };
        previewImg.src = objUrl;
      }

      function showPreviewForValue(value) {
        previewToken++;
        var myToken = previewToken;
        var raw = typeof value === 'string' ? value.trim() : '';
        if (!raw) {
          previewWrap.style.display = 'none';
          previewImg.style.display = 'none';
          previewImg.removeAttribute('src');
          previewFallback.style.display = 'none';
          return;
        }
        var check = validateImageUrl(raw, { required: false });
        previewWrap.style.display = 'flex';
        if (!check.ok) {
          previewImg.style.display = 'none';
          previewImg.removeAttribute('src');
          previewFallback.style.display = 'block';
          previewFallback.textContent = '无法预览';
          return;
        }
        previewFallback.style.display = 'none';
        previewImg.style.display = 'block';
        previewImg.onload = function () {
          if (myToken !== previewToken) return;
          previewImg.style.display = 'block';
          previewFallback.style.display = 'none';
        };
        previewImg.onerror = function () {
          if (myToken !== previewToken) return;
          previewImg.style.display = 'none';
          previewFallback.style.display = 'block';
          previewFallback.textContent = '无法预览';
        };
        previewImg.src = raw;
      }

      function refreshFromInput() {
        var value = targetInput ? targetInput.value : '';
        if (!uploading) showPreviewForValue(value);
      }

      function makeLocalPreview(file) {
        if (global.URL && typeof global.URL.createObjectURL === 'function') {
          return global.URL.createObjectURL(file);
        }
        return null;
      }

      function uploadFile(file) {
        if (!file || uploading) return;
        setStatus('', false);
        if (file.size > MAX_BYTES) {
          setStatus(TOO_LARGE_MESSAGE, true);
          return;
        }
        var type = file.type || '';
        if (ALLOWED_TYPES.indexOf(type) === -1) {
          if (type === 'image/svg+xml') setStatus('不支持 SVG 图片，仅支持 PNG / JPEG / WebP / GIF', true);
          else setStatus(UNSUPPORTED_MESSAGE, true);
          return;
        }

        uploading = true;
        hostEl.classList.add('is-uploading');
        setStatus('上传中…', false);
        revokeLocalPreview();
        localPreviewUrl = makeLocalPreview(file);
        if (localPreviewUrl) showLocalPreview(localPreviewUrl);

        var headers = buildAuthHeaders(type);
        fetch('/api/user-assets', { method: 'POST', body: file, headers: headers })
          .then(function (res) {
            return res.json().catch(function () { return null; }).then(function (body) {
              return { status: res.status, ok: res.ok, body: body };
            });
          })
          .then(function (result) {
            var body = result.body || {};
            var savedUrl = body && body.success && body.data && body.data.url;
            if (result.ok && savedUrl && validateImageUrl(savedUrl, { required: true }).ok) {
              if (targetInput) {
                targetInput.value = savedUrl;
                try {
                  targetInput.dispatchEvent(new Event('input', { bubbles: true }));
                } catch (_) {}
              }
              uploading = false;
              hostEl.classList.remove('is-uploading');
              revokeLocalPreview();
              showPreviewForValue(savedUrl);
              setStatus('已保存到本机', false);
              return;
            }
            var message = body && body.message ? body.message : '';
            if (result.status === 401) {
              message = message ? (message + '，请重新登录') : '登录已过期，请重新登录';
            } else if (!message) {
              if (result.status === 413) message = TOO_LARGE_MESSAGE;
              else if (result.status === 415) message = UNSUPPORTED_MESSAGE;
              else message = '上传失败';
            }
            uploading = false;
            hostEl.classList.remove('is-uploading');
            revokeLocalPreview();
            if (targetInput) showPreviewForValue(targetInput.value);
            setStatus(message, true);
          })
          .catch(function () {
            uploading = false;
            hostEl.classList.remove('is-uploading');
            revokeLocalPreview();
            if (targetInput) showPreviewForValue(targetInput.value);
            setStatus('上传失败，请检查网络或后端服务', true);
          });
      }

      var dragDepth = 0;
      zone.addEventListener('dragenter', function (e) {
        e.preventDefault();
        e.stopPropagation();
        dragDepth++;
        zone.classList.add('is-dragover');
      });
      zone.addEventListener('dragover', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) {
          try { e.dataTransfer.dropEffect = 'copy'; } catch (_) {}
        }
        zone.classList.add('is-dragover');
      });
      zone.addEventListener('dragleave', function (e) {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) zone.classList.remove('is-dragover');
      });
      zone.addEventListener('drop', function (e) {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = 0;
        zone.classList.remove('is-dragover');
        var files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length > 0) uploadFile(files[0]);
      });
      zone.addEventListener('click', function () {
        if (!uploading) fileInput.click();
      });
      zone.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (!uploading) fileInput.click();
        }
      });
      fileInput.addEventListener('change', function () {
        var file = fileInput.files && fileInput.files[0];
        if (file) uploadFile(file);
        fileInput.value = '';
      });
      if (targetInput) {
        targetInput.addEventListener('input', function () {
          if (!uploading) showPreviewForValue(targetInput.value);
        });
      }

      hostEl._userAssetApi = {
        refresh: refreshFromInput,
        uploadFile: uploadFile
      };
      refreshFromInput();
    } catch (err) {
      if (global.console && console.warn) console.warn('[DHUserAsset] attach 失败:', err);
    }
  }

  function init(root) {
    var scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    var hosts = [];
    try {
      hosts = Array.prototype.slice.call(scope.querySelectorAll('[data-user-asset-uploader]'));
    } catch (err) {
      return;
    }
    for (var i = 0; i < hosts.length; i++) attach(hosts[i]);
  }

  function refresh(root) {
    init(root);
    var scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    try {
      var hosts = scope.querySelectorAll('[data-user-asset-uploader]');
      for (var i = 0; i < hosts.length; i++) {
        var host = hosts[i];
        if (!bound(host)) attach(host);
        if (host._userAssetApi && typeof host._userAssetApi.refresh === 'function') {
          host._userAssetApi.refresh();
        }
      }
    } catch (err) {
      // 不抛未捕获异常
    }
  }

  global.DHUserAsset = {
    init: init,
    attach: attach,
    validateImageUrl: validateImageUrl,
    refresh: refresh
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { init(document); });
    } else {
      init(document);
    }
  }
})(typeof window !== 'undefined' ? window : this);
