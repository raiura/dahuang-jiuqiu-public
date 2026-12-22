/**
 * 本机用户资产存储（TD-20261220-CG-LOCAL-IMG1）
 * 图片只落用户本机数据目录；库中只存 /user-assets/<uuid>.<ext> 相对 URL。
 * 零新依赖：fs / path / os / crypto。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const USER_ASSET_MAX_BYTES = 8 * 1024 * 1024;
const USER_ASSET_URL_PREFIX = '/user-assets/';
const IMAGE_EXTENSIONS = { png: 'png', jpg: 'jpg', webp: 'webp', gif: 'gif' };

function envValue(env, key) {
  const v = env && env[key];
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * 解析本机用户资产目录（绝对路径）：
 * ① DHJQ_USER_ASSET_DIR 非空 → 该值（相对值按 path.resolve 转为绝对路径）；
 * ② 否则 DATA_DIR 非空 → <DATA_DIR>/user-assets（便携启动已注入 DATA_DIR=<便携根>/data）；
 * ③ 否则 %LOCALAPPDATA%\dhjqbase\user-assets（LOCALAPPDATA 存在时）；
 * ④ 否则 os.homedir()/.dhjqbase/user-assets。
 * 首尾空白按未设处理。
 */
function resolveUserAssetDir(env = process.env) {
  const override = envValue(env, 'DHJQ_USER_ASSET_DIR');
  if (override) return path.resolve(override);
  const dataDir = envValue(env, 'DATA_DIR');
  if (dataDir) return path.resolve(dataDir, 'user-assets');
  const localAppData = envValue(env, 'LOCALAPPDATA');
  if (localAppData) return path.resolve(localAppData, 'dhjqbase', 'user-assets');
  return path.resolve(os.homedir(), '.dhjqbase', 'user-assets');
}

/**
 * 按 magic bytes 判真类型：png / jpg / webp / gif / null。
 * SVG / HTML / 未知字节一律 null。
 */
function sniffImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
  if (buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47 &&
      buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A) {
    return 'png';
  }
  if (buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
    return 'jpg';
  }
  if (buf.length >= 6) {
    const head6 = buf.slice(0, 6).toString('latin1');
    if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'gif';
  }
  if (buf.length >= 12 &&
      buf.slice(0, 4).toString('latin1') === 'RIFF' &&
      buf.slice(8, 12).toString('latin1') === 'WEBP') {
    return 'webp';
  }
  return null;
}

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * 保存图片字节：只收 Buffer；不接受文件名 / 路径 / 扩展名 / 客户端 MIME。
 * 服务端用 crypto.randomUUID() 定文件名并以 magic bytes 定扩展名，flag: 'wx' 防覆盖。
 * 返回 { url, bytes, sha256, name }。
 */
async function saveImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw makeError('EMPTY_IMAGE', '图片内容为空');
  }
  if (buffer.length > USER_ASSET_MAX_BYTES) {
    throw makeError('IMAGE_TOO_LARGE', '图片超过 8MB 上限');
  }
  const type = sniffImageType(buffer);
  if (!type) {
    throw makeError('UNSUPPORTED_IMAGE_TYPE', '仅支持 PNG / JPEG / WebP / GIF 图片，不支持 SVG');
  }
  const dir = resolveUserAssetDir(process.env);
  await fsp.mkdir(dir, { recursive: true });
  const ext = IMAGE_EXTENSIONS[type];
  let name = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    name = `${crypto.randomUUID()}.${ext}`;
    try {
      await fsp.writeFile(path.join(dir, name), buffer, { flag: 'wx' });
      break;
    } catch (err) {
      if (err && err.code === 'EEXIST' && attempt < 4) continue;
      throw err;
    }
  }
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    url: `${USER_ASSET_URL_PREFIX}${name}`,
    bytes: buffer.length,
    sha256,
    name
  };
}

module.exports = {
  USER_ASSET_MAX_BYTES,
  USER_ASSET_URL_PREFIX,
  resolveUserAssetDir,
  sniffImageType,
  saveImage
};
