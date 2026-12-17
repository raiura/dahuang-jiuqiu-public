/**
 * 角色卡展示图选择（2026-12-17 UI 批）。
 *
 * 角色卡展示的是“完整角色 CG”，不是 160×160 的 `.th.png` 头像缩略图。
 * 后者的方形裁切已经丢掉了头顶/脚下（例如林婉 / 银蕊 / 陆苍雪）；对象 fit 再正确也补不回。
 * 正常角色的 visual.avatar 本身就是高清原图时保持原样，不改变既有选角。
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DHCharacterDisplayImage = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';
    var THUMBNAIL_RE = /\.th\.png(?:[?#]|$)/i;

    function resolveCharacterCardImage(character) {
        var c = character || {};
        var visual = c.visual || {};
        var avatar = visual.avatar || c.image || c.avatar || c.avatarUrl || c.portrait || '';
        var fullCalm = visual.emotionCGs && visual.emotionCGs.calm ? visual.emotionCGs.calm : '';
        if (!avatar) return fullCalm;
        if (THUMBNAIL_RE.test(String(avatar)) && fullCalm) return fullCalm;
        return avatar;
    }

    return { resolveCharacterCardImage: resolveCharacterCardImage };
});
