/**
 * 世界引导页面 - 主入口模块
 * 初始化所有模块并绑定事件
 */

const GuideMain = {
    /**
     * 初始化
     */
    init() {
        this.initNavigation();
        this.initModals();
        this.initCharacterCreation();
        this.loadInitialData();
    },

    /**
     * 初始化导航
     */
    initNavigation() {
        document.querySelectorAll('.nav-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                const sectionId = tab.dataset.section;
                
                // 更新标签状态
                document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                
                // 切换内容区
                document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
                const section = document.getElementById(`section-${sectionId}`);
                if (section) section.classList.add('active');
            });
        });
    },

    /**
     * 初始化弹窗
     */
    initModals() {
        // 绑定弹窗关闭事件（点击背景关闭）
        GuideUI.bindModalClose('save-list-modal');
        GuideUI.bindModalClose('world-list-modal');
        GuideUI.bindModalClose('chapter-select-modal');
    },

    /**
     * 初始化角色创建
     */
    initCharacterCreation() {
        GuideCharacter.initTemplateSelection();
    },

    /**
     * 加载初始数据
     */
    async loadInitialData() {
        // 加载角色列表
        GuideWorld.loadCharacters();
        // 加载世界书
        GuideWorld.loadWorldbook();
    },

    /**
     * 显示存档管理弹窗
     */
    showSaveSlots() {
        GuideChapter.loadSaveList();
        const modal = document.getElementById('save-list-modal');
        if (modal) modal.style.display = 'flex';
    },

    /**
     * 继续游戏
     */
    continueStory() {
        return GuideChapter.continueStory();
    },

    /**
     * 显示章节选择
     */
    showChapterSelect() {
        return GuideChapter.showSelect();
    }
};

// DOM加载完成后初始化
document.addEventListener('DOMContentLoaded', () => {
    GuideMain.init();
});

// 导出到全局
window.GuideMain = GuideMain;
