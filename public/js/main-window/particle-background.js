/**
 * P1-5: 天象粒子背景
 * 根据当前天气与灵气浓度动态生成纯 CSS 粒子，不依赖 JS 动画帧
 */

import { state, setState } from './state.js?v=84';

const PARTICLE_LAYER_ID = 'particle-layer';

function getLayer() {
    return document.getElementById(PARTICLE_LAYER_ID);
}

function randomRange(min, max) {
    return Math.random() * (max - min) + min;
}

/**
 * ★XIANGSHU-P1-D：灵气浓度唯一前端读口。真值住 worldState.qiField.currentConcentration（0–100）。
 * 缺字段/非法值不是 50%，也不是 composite 里的另一个数；0 是合法已知值。
 * @returns {{status:'known'|'unknown', percent:number|null, value:number|null}} value 为既有粒子接口的 0–1。
 */
export function readQiConcentration(worldState) {
    const raw = worldState?.qiField?.currentConcentration;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 100) {
        return { status: 'unknown', percent: null, value: null };
    }
    return { status: 'known', percent: raw, value: raw / 100 };
}

function clearParticles() {
    const layer = getLayer();
    if (layer) layer.innerHTML = '';
}

function createParticle(className, duration, delay, left, extra = {}) {
    const div = document.createElement('div');
    div.className = `particle ${className}`;
    div.style.left = `${left}%`;
    div.style.animationDuration = `${duration}s`;
    div.style.animationDelay = `${delay}s`;
    if (extra.opacity !== undefined) div.style.opacity = extra.opacity;
    if (extra.size) {
        div.style.width = `${extra.size}px`;
        div.style.height = `${extra.size}px`;
    }
    return div;
}

/**
 * 渲染天气/灵气粒子
 * @param {string} weather - 天气类型：rain/snow/clear/cloudy/wind/storm 等
 * @param {number|null} spiritualEnergy - 真实灵气浓度 0-1；null=unknown，不造浓度粒子
 * @param {number} temperature - 温度（影响雪天密度）
 */
export function renderParticles(weather = 'clear', spiritualEnergy = null, temperature = 20) {
    clearParticles();
    const layer = getLayer();
    if (!layer) return;

    const w = (weather || 'clear').toLowerCase();
    const hasQi = typeof spiritualEnergy === 'number' && Number.isFinite(spiritualEnergy)
        && spiritualEnergy >= 0 && spiritualEnergy <= 1;
    const qiPercent = hasQi ? Math.round(spiritualEnergy * 1000) / 10 : null;
    layer.dataset.qiState = hasQi ? 'known' : 'unknown';
    layer.dataset.qiConcentration = hasQi ? String(qiPercent) : 'unknown';

    // 雨天 / 暴雨：下落线条
    if (w === 'rain' || w === 'rainy' || w === 'raining' || w === 'storm') {
        const isStorm = w === 'storm';
        const count = isStorm ? 100 : 70;
        const className = isStorm ? 'rain-storm-particle' : 'rain-particle';
        for (let i = 0; i < count; i++) {
            const duration = randomRange(0.5, 1.2);
            const delay = randomRange(0, 2);
            const left = randomRange(0, 100);
            layer.appendChild(createParticle(className, duration, delay, left));
        }
    }

    // 雪天：飘落白点
    if (w === 'snow' || w === 'snowy') {
        const count = temperature < 0 ? 70 : 45;
        for (let i = 0; i < count; i++) {
            const duration = randomRange(2.5, 5);
            const delay = randomRange(0, 4);
            const left = randomRange(0, 100);
            const size = randomRange(2, 5);
            layer.appendChild(createParticle('snow-particle', duration, delay, left, { size }));
        }
    }

    // 灵气充盈：上升光点（任何天气都可能出现，灵气越高越明显）
    if (hasQi && spiritualEnergy > 0.35) {
        const count = Math.floor(spiritualEnergy * 40);
        for (let i = 0; i < count; i++) {
            const duration = randomRange(4, 9);
            const delay = randomRange(0, 5);
            const left = randomRange(0, 100);
            layer.appendChild(createParticle('spirit-particle', duration, delay, left));
        }
    }

    // 默认无特殊天气且灵气较低时，保留少量金色下落粒子作为氛围兜底
    if (w !== 'rain' && w !== 'rainy' && w !== 'raining' && w !== 'storm' &&
        w !== 'snow' && w !== 'snowy' && hasQi && spiritualEnergy <= 0.35) {
        for (let i = 0; i < 12; i++) {
            const duration = randomRange(1.2, 2);
            const delay = randomRange(0, 2);
            const left = randomRange(0, 100);
            layer.appendChild(createParticle('fallback-particle', duration, delay, left));
        }
    }
}

/**
 * 根据当前天象数据刷新粒子
 */
export function refreshParticles() {
    const rawCelestial = state.currentCelestialData || state.save?.data?.worldState?.celestial || {};

    // 统一使用 WeatherRenderer 解析天气 code，确保中文天气名正确映射为 rain/storm/snow 等
    const resolved = (typeof WeatherRenderer !== 'undefined')
        ? WeatherRenderer.resolveWeatherFromCelestial(rawCelestial)
        : { code: inferWeatherFromCelestial(rawCelestial) };
    const qi = readQiConcentration(state.save?.data?.worldState);
    const temperature = rawCelestial.sixViews?.tactile ? parseInt(rawCelestial.sixViews.tactile, 10) || 20 : 20;

    renderParticles(resolved.code, qi.value, temperature);
}

/**
 * 从天象数据中推断天气（与 panels.js inferWeatherFromMoment 保持一致语义）
 */
function inferWeatherFromCelestial(moment = {}) {
    if (moment.weather) return moment.weather;
    if (moment.celestial?.composite?.weather) return moment.celestial.composite.weather;
    if (moment.celestial?.layers?.day?.weather) return moment.celestial.layers.day.weather;
    if (moment.celestial?.day?.weather) return moment.celestial.day.weather;
    if (moment.layers?.day?.weather) return moment.layers.day.weather;
    if (moment.day?.weather) return moment.day.weather;
    const mental = moment.sixViews?.mental || '';
    const hexName = moment.hexagram?.name || '';
    const weatherMap = {
        '雨': 'rain', '雪': 'snow', '晴': 'clear', '阴': 'cloudy',
        '风': 'wind', '雾': 'fog', '雷': 'storm',
        '蹇': 'snow', '坎': 'rain', '兑': 'rain', '离': 'clear',
        '乾': 'clear', '坤': 'cloudy', '震': 'storm', '巽': 'wind', '艮': 'cloudy'
    };
    const match = mental.match(/天象[:：](.)/);
    if (match && weatherMap[match[1]]) return weatherMap[match[1]];
    for (const key of Object.keys(weatherMap)) {
        if (hexName.includes(key)) return weatherMap[key];
    }
    return 'clear';
}
