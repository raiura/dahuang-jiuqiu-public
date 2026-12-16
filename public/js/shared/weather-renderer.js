/**
 * WeatherRenderer - 共享天气渲染器
 *
 * 统一处理 celestial → 天气 code 的解析，以及天气氛围（色调层 / blur / 闪电）
 * 与天气粒子（雨 / 雪 / 暴雨 / 兜底）的独立渲染。
 *
 * 架构约定：
 *   - applyAtmosphere(container, code) 只负责非粒子氛围：色调层、雾天 blur、暴雨闪电。
 *   - renderParticles(container, code, options) 只负责 DOM 粒子生成。
 *   - render(container, code, options) 为两者组合，供地图窗口一键调用。
 *   - 主窗口 HUD 等只需氛围、不需粒子的场景，直接调用 applyAtmosphere。
 *
 * 备注：本文件从 public/js/map-window.js 中抽离，避免天气解析/渲染逻辑
 * 在主窗口与地图窗口之间重复或漂移。
 */
(function (root) {
    'use strict';

    var WEATHER_NAME_TO_CODE = {
        '晴': 'clear', 'clear': 'clear', 'CLEAR': 'clear',
        '雨': 'rain', 'rain': 'rain', 'RAIN': 'rain',
        '暴雨': 'storm', 'storm': 'storm', 'STORM': 'storm',
        '雷': 'storm', '雷雨': 'storm',
        '雪': 'snow', 'snow': 'snow', 'SNOW': 'snow',
        '雾': 'fog', 'fog': 'fog', 'FOG': 'fog'
    };

    var WEATHER_CODE_TO_NAME = {
        'clear': '晴',
        'rain': '雨',
        'storm': '暴雨',
        'snow': '雪',
        'fog': '雾'
    };

    /**
     * 从 celestial 数据结构解析天气 code 与显示名称。
     * 支持两种输入形态：
     *   1. moment 接口完整响应：{ celestial: { layers: { day: { weather } } } }
     *   2. 裸 celestial 对象：{ layers: { day: { weather } } }
     */
    function resolveWeatherFromCelestial(raw) {
        var celestial = raw && raw.celestial ? raw.celestial : (raw || {});
        var composite = celestial.composite || {};
        var name = (raw && raw.weather)
            || composite.weather
            || celestial.weather
            || (celestial.layers && celestial.layers.day && celestial.layers.day.weather)
            || (celestial.day && celestial.day.weather)
            || '';
        var code = WEATHER_NAME_TO_CODE[name] || (name ? String(name).toLowerCase() : '');
        if (!code) code = 'clear';
        return { name: WEATHER_CODE_TO_NAME[code] || name || '晴', code: code };
    }

    /**
     * 清除容器内所有天气效果（粒子与氛围 class）。
     */
    function clear(container) {
        if (!container) return;
        container.innerHTML = '';
        container.classList.remove(
            'weather-rain-tint', 'weather-snow-tint',
            'weather-storm-flash', 'weather-fog'
        );
    }

    /**
     * 应用天气氛围层（非粒子）：色调层、雾天 blur、暴雨闪电。
     * 与 renderParticles 独立，便于主窗口只开氛围不开粒子。
     */
    function applyAtmosphere(container, code) {
        if (!container) return;
        container.classList.remove(
            'weather-rain-tint', 'weather-snow-tint',
            'weather-storm-flash', 'weather-fog'
        );
        if (code === 'rain' || code === 'storm') container.classList.add('weather-rain-tint');
        if (code === 'snow') container.classList.add('weather-snow-tint');
        if (code === 'fog') container.classList.add('weather-fog');
        if (code === 'storm') container.classList.add('weather-storm-flash');
    }

    /**
     * 仅应用天气色调层（applyAtmosphere 的别名，保留兼容性）。
     */
    function applyToneLayer(container, code) {
        applyAtmosphere(container, code);
    }

    /**
     * 仅渲染天气粒子，不操作氛围层。
     * options.particlesEnabled 控制是否生成粒子；
     * options.rainCount / stormCount / snowCount 覆盖默认数量。
     */
    function renderParticles(container, code, options) {
        options = options || {};
        if (!container) return;
        if (options.particlesEnabled === false) return;

        var fragment = document.createDocumentFragment();
        switch (code) {
            case 'rain':
                createRainParticles(fragment, options.rainCount || 70, false);
                break;
            case 'storm':
                createRainParticles(fragment, options.stormCount || 100, true);
                break;
            case 'snow':
                createSnowParticles(fragment, options.snowCount || 70);
                break;
            case 'fog':
                // 雾天使用 CSS blur/filter，无需 DOM 粒子
                break;
            case 'clear':
            default:
                createFallbackParticles(fragment, 10);
                break;
        }
        container.appendChild(fragment);
    }

    /**
     * 渲染完整天气效果：氛围层 + 粒子。
     */
    function render(container, code, options) {
        options = options || {};
        clear(container);
        if (!container) return;

        applyAtmosphere(container, code);
        renderParticles(container, code, options);
    }

    function createRainParticles(fragment, count, isStorm) {
        for (var i = 0; i < count; i++) {
            var el = document.createElement('div');
            el.className = 'weather-particle ' + (isStorm ? 'rain-storm-particle' : 'rain-particle');
            el.style.left = Math.random() * 100 + '%';
            el.style.top = '-20px';
            el.style.animationDelay = (Math.random() * 2) + 's';
            el.style.animationDuration = (0.5 + Math.random() * 0.4) + 's';
            fragment.appendChild(el);
        }
    }

    function createSnowParticles(fragment, count) {
        for (var i = 0; i < count; i++) {
            var el = document.createElement('div');
            var size = 3 + Math.random() * 4;
            el.className = 'weather-particle snow-particle';
            el.style.left = Math.random() * 100 + '%';
            el.style.top = '-10px';
            el.style.width = size + 'px';
            el.style.height = size + 'px';
            el.style.animationDelay = (Math.random() * 3) + 's';
            el.style.animationDuration = (2 + Math.random() * 2) + 's';
            fragment.appendChild(el);
        }
    }

    function createFallbackParticles(fragment, count) {
        for (var i = 0; i < count; i++) {
            var el = document.createElement('div');
            el.className = 'weather-particle fallback-particle';
            el.style.left = Math.random() * 100 + '%';
            el.style.top = '-10px';
            el.style.animationDelay = (Math.random() * 4) + 's';
            fragment.appendChild(el);
        }
    }

    var WeatherRenderer = {
        WEATHER_NAME_TO_CODE: WEATHER_NAME_TO_CODE,
        WEATHER_CODE_TO_NAME: WEATHER_CODE_TO_NAME,
        resolveWeatherFromCelestial: resolveWeatherFromCelestial,
        applyAtmosphere: applyAtmosphere,
        applyToneLayer: applyToneLayer,
        renderParticles: renderParticles,
        render: render,
        clear: clear
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = WeatherRenderer;
    } else {
        root.WeatherRenderer = WeatherRenderer;
    }
})(typeof self !== 'undefined' ? self : this);
