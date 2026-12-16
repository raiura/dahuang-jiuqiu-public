// =====================================================================
const Breadcrumb = {
    render() {
        const nav = document.getElementById('breadcrumbNav');
        if (!state.currentPath.length) {
            nav.innerHTML = `<span class="crumb-link" onclick="editor.goToRoot()">场景总览</span>`;
            return;
        }

        let html = `<span class="crumb-link" onclick="editor.goToRoot()">场景总览</span>`;
        for (let i = 0; i < state.currentPath.length; i++) {
            // GW-013 C+：currentPath 元素为完整 sceneId（祖先链），不再 join 路径段
            const fullPath = state.currentPath[i];
            const scene = state.scenes.find(s => s.sceneId === fullPath);
            const displayName = scene ? (scene.sceneName || fullPath) : fullPath.split('/').pop();
            // XSS 防护：转义显示名称
            const safePart = displayName.replace(/[<>"'&]/g, c => ({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'}[c]));
            const safePath = fullPath.replace(/[<>"'&]/g, c => ({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'}[c]));
            html += `
                <span class="crumb-sep">/</span>
                <span class="crumb-link" onclick="editor.goToPath('${safePath}')">${safePart}</span>
            `;
        }
        nav.innerHTML = html;
    }
};

