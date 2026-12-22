/**
 * 统一图片 URL 校验（TD-20261220-CG-LOCAL-IMG1）
 * 纯函数、零 IO；与前端 public/js/shared/user-asset-uploader.js 同一张规则矩阵。
 * 返回 { ok, code, message }（code: 'empty' / 'invalid'）。
 */
const EMPTY_MESSAGE = '图片 URL 不能为空';
const INVALID_MESSAGE = 'url 格式不受支持（仅允许 http(s)://、/user-assets/… 或站内相对路径）';
const WHITESPACE_OR_CONTROL = /[\s\u0000-\u001F\u007F]/;

function fail(code, message) {
  return { ok: false, code, message };
}

function ok() {
  return { ok: true, code: null, message: '' };
}

function validateImageUrl(value, { required = false } = {}) {
  if (typeof value !== 'string') return fail('invalid', INVALID_MESSAGE);
  if (value.trim() === '') {
    return required ? fail('empty', EMPTY_MESSAGE) : ok();
  }
  if (WHITESPACE_OR_CONTROL.test(value)) return fail('invalid', INVALID_MESSAGE);
  if (value.includes('\\')) return fail('invalid', INVALID_MESSAGE);

  if (/^https?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        return ok();
      }
    } catch (_) {
      // fall through to invalid
    }
    return fail('invalid', INVALID_MESSAGE);
  }

  // 任何其他 scheme 一律拒（file:, data:, javascript:, blob:, vbscript:, C: 等）
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return fail('invalid', INVALID_MESSAGE);
  // 协议相对 //evil.example/... 拒
  if (value.startsWith('//')) return fail('invalid', INVALID_MESSAGE);

  if (value.startsWith('/user-assets/')) {
    const name = value.slice('/user-assets/'.length);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return fail('invalid', INVALID_MESSAGE);
    if (name.includes('..')) return fail('invalid', INVALID_MESSAGE);
    return ok();
  }

  if (value.startsWith('/')) {
    const pathPart = value.split(/[?#]/)[0];
    if (pathPart.split('/').some(seg => seg === '..')) return fail('invalid', INVALID_MESSAGE);
    return ok();
  }

  if (value.startsWith('./')) {
    const rest = value.slice(2);
    if (!rest) return fail('invalid', INVALID_MESSAGE);
    const pathPart = rest.split(/[?#]/)[0];
    if (pathPart.split('/').some(seg => seg === '..')) return fail('invalid', INVALID_MESSAGE);
    return ok();
  }

  return fail('invalid', INVALID_MESSAGE);
}

module.exports = { validateImageUrl, EMPTY_MESSAGE, INVALID_MESSAGE };
