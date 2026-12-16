/** DIST-5 · 资源字段共用表：本地化与审计必须使用同一套。 */
const RESOURCE_KEY_RX = /(?:url|src|href|image|resource|avatar|background|backgroundcg|cover|thumbnail|emotioncgs|portrait|icon|banner|splash|poster|illustration)/i;
const ASSET_URL_RX = /^https?:\/\/[^\s]+\.(?:png|jpe?g|webp|gif|svg|mp4|webm|mp3|wav|ogg)(?:[?#].*)?$/i;
function isResourceField(key) { return RESOURCE_KEY_RX.test(String(key || '')); }
function isAssetUrl(value) { return ASSET_URL_RX.test(String(value || '')); }
module.exports = { isResourceField, isAssetUrl };
