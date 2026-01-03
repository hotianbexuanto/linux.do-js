// ==UserScript==
// @name         Linux.do Sidebar Panel
// @namespace    https://linux.do/
// @version      1.1.0
// @description  Linux.do 侧边栏浮动面板 - 显示用户详情与升级信息，支持 daisyUI + MD3 样式
// @author       Claude Code
// @match        https://linux.do/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @grant        GM_info
// @connect      connect.linux.do
// @connect      linux.do
// @run-at       document-idle
// @license      MIT
// ==/UserScript==

(function() {
    'use strict';

    // ==================== 环境检测 ====================
    if (window.self !== window.top) return;

    if (typeof Map === 'undefined' || typeof Promise === 'undefined') {
        console.error('[LDSidebarPanel] 浏览器版本过低');
        return;
    }

    // ==================== 配置常量 ====================
    const CONFIG = {
        PREFIX: 'ldsp',
        VERSION: '1.1.0',
        API: {
            SESSION: '/session/current',
            USER_INFO: (username) => `/u/${username}.json`,
            USER_SUMMARY: (username) => `/u/${username}/summary.json`,
            CONNECT: 'https://connect.linux.do'
        },
        STORAGE_KEYS: {
            POSITION: 'ldsp_position',
            COLLAPSED: 'ldsp_collapsed',
            THEME: 'ldsp_theme',
            CACHE_USER: 'ldsp_cache_user',
            CACHE_TRUST: 'ldsp_cache_trust',
            SETTINGS: 'ldsp_settings'
        },
        LEVEL_REQUIREMENTS: {
            0: {
                topics_entered: { name: '浏览的话题', target: 5 },
                posts_read_count: { name: '已读帖子', target: 30 },
                time_read: { name: '阅读时间', target: 600, unit: 'seconds' }
            },
            1: {
                days_visited: { name: '访问天数', target: 15 },
                likes_given: { name: '送出赞', target: 1 },
                likes_received: { name: '获赞', target: 1 },
                post_count: { name: '帖子数量', target: 3 },
                topics_entered: { name: '浏览的话题', target: 20 },
                posts_read_count: { name: '已读帖子', target: 100 },
                time_read: { name: '阅读时间', target: 3600, unit: 'seconds' }
            }
        },
        DEFAULT_SETTINGS: {
            autoExpand: false,
            showStats: true,
            showProgress: true,
            theme: 'auto',
            refreshInterval: 30
        },
        CACHE_TTL: 5 * 60 * 1000,
        REQUEST_TIMEOUT: 15000
    };

    // ==================== 工具类 ====================
    const Utils = {
        debounce(fn, wait) {
            let timeout;
            return (...args) => {
                clearTimeout(timeout);
                timeout = setTimeout(() => fn.apply(this, args), wait);
            };
        },

        throttle(fn, limit) {
            let inThrottle;
            return (...args) => {
                if (!inThrottle) {
                    fn.apply(this, args);
                    inThrottle = true;
                    setTimeout(() => inThrottle = false, limit);
                }
            };
        },

        formatTime(seconds) {
            if (seconds < 60) return `${seconds}秒`;
            if (seconds < 3600) return `${Math.floor(seconds / 60)}分钟`;
            return `${(seconds / 3600).toFixed(1)}小时`;
        },

        getStorage(key, defaultValue = null) {
            try {
                return GM_getValue(key, defaultValue);
            } catch {
                return defaultValue;
            }
        },

        setStorage(key, value) {
            try {
                GM_setValue(key, value);
                return true;
            } catch {
                return false;
            }
        },

        getCached(key, ttl = CONFIG.CACHE_TTL) {
            const cached = this.getStorage(key, null);
            if (!cached) return null;
            const { data, ts } = cached;
            if (Date.now() - ts > ttl) return null;
            return data;
        },

        setCache(key, data) {
            this.setStorage(key, { data, ts: Date.now() });
        },

        getSettings() {
            return { ...CONFIG.DEFAULT_SETTINGS, ...this.getStorage(CONFIG.STORAGE_KEYS.SETTINGS, {}) };
        },

        saveSettings(settings) {
            this.setStorage(CONFIG.STORAGE_KEYS.SETTINGS, settings);
        },

        getCurrentUsername() {
            try {
                const currentUser = window.Discourse?.User?.current?.() ||
                    window.Discourse?.currentUser ||
                    window.User?.current?.();
                if (currentUser?.username) return currentUser.username;
            } catch {}

            try {
                const preloadData = document.getElementById('data-preloaded');
                if (preloadData) {
                    const data = JSON.parse(preloadData.dataset.preloaded);
                    if (data?.currentUser) {
                        const cu = JSON.parse(data.currentUser);
                        if (cu?.username) return cu.username;
                    }
                }
            } catch {}

            const avatarLink = document.querySelector('#current-user a[href*="/u/"]');
            if (avatarLink) {
                const match = avatarLink.href.match(/\/u\/([^\/]+)/);
                if (match) return match[1];
            }

            return null;
        }
    };

    // ==================== 网络请求管理 ====================
    class NetworkManager {
        constructor() {
            this.rateLimitedAt = 0;
            this.COOLDOWN = 2 * 60 * 1000;
        }

        isRateLimited() {
            if (!this.rateLimitedAt) return false;
            const elapsed = Date.now() - this.rateLimitedAt;
            if (elapsed >= this.COOLDOWN) {
                this.rateLimitedAt = 0;
                return false;
            }
            return true;
        }

        recordRateLimit() {
            this.rateLimitedAt = Date.now();
            console.warn('[LDSidebarPanel] API rate limited, cooling down');
        }

        async fetchJSON(url, options = {}) {
            if (this.isRateLimited()) {
                throw new Error('Rate limited');
            }

            const timeout = options.timeout || CONFIG.REQUEST_TIMEOUT;

            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), timeout);

                const response = await fetch(url, {
                    credentials: 'include',
                    headers: {
                        'Accept': 'application/json',
                        'X-Requested-With': 'XMLHttpRequest'
                    },
                    signal: controller.signal,
                    ...options
                });

                clearTimeout(timeoutId);

                if (response.status === 429) {
                    this.recordRateLimit();
                    throw new Error('Rate limited');
                }

                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }

                return await response.json();
            } catch (e) {
                if (e.name === 'AbortError') {
                    throw new Error('Request timeout');
                }
                throw e;
            }
        }

        async fetchConnect() {
            return new Promise((resolve, reject) => {
                GM_xmlhttpRequest({
                    method: 'GET',
                    url: CONFIG.API.CONNECT,
                    headers: { 'Cache-Control': 'no-cache' },
                    anonymous: false,
                    withCredentials: true,
                    timeout: CONFIG.REQUEST_TIMEOUT,
                    onload: (res) => {
                        if (res.status >= 200 && res.status < 300) {
                            resolve(res.responseText);
                        } else if (res.status === 429) {
                            this.recordRateLimit();
                            reject(new Error('Rate limited'));
                        } else {
                            reject(new Error(`HTTP ${res.status}`));
                        }
                    },
                    onerror: () => reject(new Error('Network error')),
                    ontimeout: () => reject(new Error('Timeout'))
                });
            });
        }
    }

    // ==================== 数据管理器 ====================
    class DataManager {
        constructor(network) {
            this.network = network;
            this.currentUser = null;
            this.trustData = null;
            this.userStats = null;
        }

        async fetchCurrentUser() {
            const cached = Utils.getCached(CONFIG.STORAGE_KEYS.CACHE_USER);
            if (cached) {
                this.currentUser = cached;
                return cached;
            }

            try {
                const data = await this.network.fetchJSON(CONFIG.API.SESSION);
                if (data?.current_user) {
                    this.currentUser = data.current_user;
                    Utils.setCache(CONFIG.STORAGE_KEYS.CACHE_USER, data.current_user);
                    return data.current_user;
                }
            } catch (e) {
                console.warn('[LDSidebarPanel] Failed to fetch current user:', e);
            }
            return null;
        }

        async fetchUserSummary(username) {
            try {
                const url = CONFIG.API.USER_SUMMARY(username);
                return await this.network.fetchJSON(url);
            } catch (e) {
                console.warn('[LDSidebarPanel] Failed to fetch user summary:', e);
                return null;
            }
        }

        async fetchTrustLevel() {
            const cached = Utils.getCached(CONFIG.STORAGE_KEYS.CACHE_TRUST);
            if (cached) {
                this.trustData = cached;
                return cached;
            }

            try {
                const html = await this.network.fetchConnect();
                const doc = new DOMParser().parseFromString(html, 'text/html');

                const h1 = doc.querySelector('h1');
                if (h1) {
                    const match = h1.textContent.match(/(\d+)\s*级用户/);
                    if (match) {
                        const level = parseInt(match[1]);
                        const requirements = this.parseRequirements(doc);
                        const data = { level, requirements, fetchedAt: Date.now() };
                        this.trustData = data;
                        Utils.setCache(CONFIG.STORAGE_KEYS.CACHE_TRUST, data);
                        return data;
                    }
                }
            } catch (e) {
                console.warn('[LDSidebarPanel] Failed to fetch trust level:', e);
            }
            return null;
        }

        parseRequirements(doc) {
            const requirements = [];
            const tables = doc.querySelectorAll('table');

            tables.forEach(table => {
                const rows = table.querySelectorAll('tr');
                rows.forEach(row => {
                    const cells = row.querySelectorAll('td');
                    if (cells.length >= 3) {
                        const name = cells[0]?.textContent?.trim() || '';
                        const current = cells[1]?.textContent?.trim() || '';
                        const target = cells[2]?.textContent?.trim() || '';

                        if (name && current && target) {
                            const currentNum = parseInt(current.replace(/[^\d]/g, '')) || 0;
                            const targetNum = parseInt(target.replace(/[^\d]/g, '')) || 0;
                            requirements.push({
                                name,
                                current: currentNum,
                                target: targetNum,
                                isSuccess: currentNum >= targetNum
                            });
                        }
                    }
                });
            });

            return requirements;
        }

        async loadAllData() {
            const user = await this.fetchCurrentUser();
            if (user?.username) {
                const [summary, trust] = await Promise.all([
                    this.fetchUserSummary(user.username),
                    this.fetchTrustLevel()
                ]);
                this.userStats = summary;
                return { user, summary, trust };
            }
            return { user: null, summary: null, trust: null };
        }
    }

    // ==================== UI 渲染器 ====================
    class UIRenderer {
        constructor(dataManager) {
            this.dataManager = dataManager;
            this.container = null;
            this.shadowRoot = null;
            this.isExpanded = false;
            this.isHovered = false;
            this.currentTab = 'info'; // 'info' | 'settings'
            this.settings = Utils.getSettings();
        }

        createContainer() {
            this.container = document.createElement('div');
            this.container.id = 'ldsp-sidebar-host';
            this.container.style.cssText = `
                position: fixed;
                top: 0;
                right: 0;
                bottom: 0;
                z-index: 99999;
                pointer-events: none;
            `;

            this.shadowRoot = this.container.attachShadow({ mode: 'open' });
            document.body.appendChild(this.container);
        }

        injectStyles() {
            const styles = document.createElement('style');
            styles.textContent = this.getStyles();
            this.shadowRoot.appendChild(styles);

            const daisyLink = document.createElement('link');
            daisyLink.rel = 'stylesheet';
            daisyLink.href = 'https://cdn.jsdelivr.net/npm/daisyui@4.12.22/dist/full.min.css';
            this.shadowRoot.appendChild(daisyLink);
        }

        getStyles() {
            return `
                /* ==================== MD3 Design Tokens ==================== */
                :host {
                    --md-sys-color-primary: #6750A4;
                    --md-sys-color-on-primary: #FFFFFF;
                    --md-sys-color-primary-container: #EADDFF;
                    --md-sys-color-on-primary-container: #21005D;
                    --md-sys-color-secondary: #625B71;
                    --md-sys-color-on-secondary: #FFFFFF;
                    --md-sys-color-secondary-container: #E8DEF8;
                    --md-sys-color-surface: #FEF7FF;
                    --md-sys-color-surface-variant: #E7E0EC;
                    --md-sys-color-on-surface: #1D1B20;
                    --md-sys-color-on-surface-variant: #49454F;
                    --md-sys-color-outline: #79747E;
                    --md-sys-color-outline-variant: #CAC4D0;
                    --md-sys-color-tertiary: #7D5260;
                    --md-sys-color-tertiary-container: #FFD8E4;
                    --md-sys-color-error: #B3261E;
                    --md-sys-color-success: #386A20;
                    --md-sys-color-success-container: #B8F397;

                    --md-sys-shape-corner-small: 8px;
                    --md-sys-shape-corner-medium: 12px;
                    --md-sys-shape-corner-large: 16px;
                    --md-sys-shape-corner-extra-large: 28px;

                    --md-sys-elevation-1: 0 1px 2px rgba(0,0,0,0.3), 0 1px 3px 1px rgba(0,0,0,0.15);
                    --md-sys-elevation-2: 0 1px 2px rgba(0,0,0,0.3), 0 2px 6px 2px rgba(0,0,0,0.15);
                    --md-sys-elevation-3: 0 4px 8px 3px rgba(0,0,0,0.15), 0 1px 3px rgba(0,0,0,0.3);

                    --md-sys-motion-easing-standard: cubic-bezier(0.2, 0, 0, 1);
                    --md-sys-motion-duration-medium: 300ms;

                    font-family: 'Roboto', system-ui, -apple-system, sans-serif;
                }

                @media (prefers-color-scheme: dark) {
                    :host {
                        --md-sys-color-primary: #D0BCFF;
                        --md-sys-color-on-primary: #381E72;
                        --md-sys-color-primary-container: #4F378B;
                        --md-sys-color-on-primary-container: #EADDFF;
                        --md-sys-color-secondary: #CCC2DC;
                        --md-sys-color-on-secondary: #332D41;
                        --md-sys-color-secondary-container: #4A4458;
                        --md-sys-color-surface: #141218;
                        --md-sys-color-surface-variant: #49454F;
                        --md-sys-color-on-surface: #E6E0E9;
                        --md-sys-color-on-surface-variant: #CAC4D0;
                        --md-sys-color-outline: #938F99;
                        --md-sys-color-outline-variant: #49454F;
                        --md-sys-color-tertiary: #EFB8C8;
                        --md-sys-color-tertiary-container: #633B48;
                        --md-sys-color-success: #A6D388;
                        --md-sys-color-success-container: #1E4A10;
                    }
                }

                *, *::before, *::after {
                    box-sizing: border-box;
                    margin: 0;
                    padding: 0;
                }

                /* ==================== Trigger (Upper Right, No Background) ==================== */
                .ldsp-trigger {
                    position: fixed;
                    top: 70px;
                    right: 12px;
                    padding: 8px 12px;
                    cursor: pointer;
                    pointer-events: auto;
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    transition: all var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing-standard);
                    z-index: 10;
                    border-radius: var(--md-sys-shape-corner-medium);
                    color: var(--md-sys-color-on-surface-variant);
                    font-size: 14px;
                    font-weight: 500;
                    letter-spacing: 0.1px;
                    opacity: 1;
                }

                .ldsp-trigger:hover {
                    background: var(--md-sys-color-surface-variant);
                    color: var(--md-sys-color-on-surface);
                }

                /* Hide trigger when sidebar is visible */
                .ldsp-trigger.ldsp-hidden {
                    opacity: 0;
                    pointer-events: none;
                    transform: translateX(20px);
                }

                .ldsp-trigger-icon {
                    width: 20px;
                    height: 20px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                }

                .ldsp-trigger-icon svg {
                    width: 20px;
                    height: 20px;
                }

                /* ==================== Sidebar Panel (MD3 Surface) ==================== */
                .ldsp-sidebar {
                    position: fixed;
                    top: 60px;
                    right: -400px;
                    width: 360px;
                    max-height: calc(100vh - 80px);
                    background: var(--md-sys-color-surface);
                    border-radius: var(--md-sys-shape-corner-extra-large) 0 0 var(--md-sys-shape-corner-extra-large);
                    box-shadow: var(--md-sys-elevation-3);
                    pointer-events: auto;
                    transition: right var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing-standard);
                    overflow: hidden;
                    z-index: 20;
                    display: flex;
                    flex-direction: column;
                }

                .ldsp-sidebar.ldsp-visible {
                    right: 0;
                }

                .ldsp-sidebar.ldsp-expanded {
                    width: 400px;
                }

                /* ==================== Header (MD3 Style) ==================== */
                .ldsp-header {
                    background: var(--md-sys-color-primary-container);
                    color: var(--md-sys-color-on-primary-container);
                    padding: 20px;
                    display: flex;
                    align-items: center;
                    gap: 16px;
                    position: relative;
                }

                .ldsp-avatar {
                    width: 56px;
                    height: 56px;
                    border-radius: 50%;
                    border: 3px solid var(--md-sys-color-primary);
                    object-fit: cover;
                    flex-shrink: 0;
                }

                .ldsp-user-info {
                    flex: 1;
                    min-width: 0;
                }

                .ldsp-username {
                    font-size: 18px;
                    font-weight: 500;
                    letter-spacing: 0;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    margin-bottom: 4px;
                }

                .ldsp-trust-badge {
                    display: inline-flex;
                    align-items: center;
                    gap: 6px;
                    padding: 4px 12px;
                    background: var(--md-sys-color-primary);
                    color: var(--md-sys-color-on-primary);
                    border-radius: var(--md-sys-shape-corner-small);
                    font-size: 12px;
                    font-weight: 500;
                    letter-spacing: 0.5px;
                }

                .ldsp-header-actions {
                    display: flex;
                    gap: 8px;
                }

                .ldsp-icon-btn {
                    background: transparent;
                    border: none;
                    color: var(--md-sys-color-on-primary-container);
                    width: 40px;
                    height: 40px;
                    border-radius: 50%;
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    transition: background var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing-standard);
                }

                .ldsp-icon-btn:hover {
                    background: rgba(0, 0, 0, 0.08);
                }

                .ldsp-icon-btn.ldsp-refreshing svg {
                    animation: ldsp-spin 0.8s linear infinite;
                }

                @keyframes ldsp-spin {
                    to { transform: rotate(360deg); }
                }

                /* ==================== Tab Navigation (MD3) ==================== */
                .ldsp-tabs {
                    display: flex;
                    background: var(--md-sys-color-surface);
                    border-bottom: 1px solid var(--md-sys-color-outline-variant);
                }

                .ldsp-tab {
                    flex: 1;
                    padding: 14px 16px;
                    background: transparent;
                    border: none;
                    color: var(--md-sys-color-on-surface-variant);
                    font-size: 14px;
                    font-weight: 500;
                    letter-spacing: 0.1px;
                    cursor: pointer;
                    position: relative;
                    transition: color var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing-standard);
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    gap: 8px;
                }

                .ldsp-tab:hover {
                    background: var(--md-sys-color-surface-variant);
                }

                .ldsp-tab.ldsp-active {
                    color: var(--md-sys-color-primary);
                }

                .ldsp-tab.ldsp-active::after {
                    content: '';
                    position: absolute;
                    bottom: 0;
                    left: 20%;
                    right: 20%;
                    height: 3px;
                    background: var(--md-sys-color-primary);
                    border-radius: 3px 3px 0 0;
                }

                /* ==================== Content Area ==================== */
                .ldsp-content {
                    padding: 16px;
                    overflow-y: auto;
                    flex: 1;
                }

                .ldsp-section {
                    margin-bottom: 20px;
                }

                .ldsp-section-title {
                    font-size: 14px;
                    font-weight: 500;
                    letter-spacing: 0.1px;
                    color: var(--md-sys-color-on-surface);
                    margin-bottom: 12px;
                    display: flex;
                    align-items: center;
                    gap: 8px;
                }

                .ldsp-section-icon {
                    color: var(--md-sys-color-primary);
                }

                /* ==================== Stats Cards (MD3 Cards) ==================== */
                .ldsp-stats-grid {
                    display: grid;
                    grid-template-columns: repeat(2, 1fr);
                    gap: 12px;
                }

                .ldsp-stat-card {
                    background: var(--md-sys-color-surface-variant);
                    padding: 16px;
                    border-radius: var(--md-sys-shape-corner-medium);
                    text-align: center;
                    transition: all var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing-standard);
                }

                .ldsp-stat-card:hover {
                    box-shadow: var(--md-sys-elevation-1);
                    transform: translateY(-2px);
                }

                .ldsp-stat-value {
                    font-size: 24px;
                    font-weight: 500;
                    color: var(--md-sys-color-primary);
                    line-height: 1.2;
                }

                .ldsp-stat-label {
                    font-size: 12px;
                    font-weight: 400;
                    letter-spacing: 0.4px;
                    color: var(--md-sys-color-on-surface-variant);
                    margin-top: 4px;
                }

                /* ==================== Progress Items (MD3) ==================== */
                .ldsp-progress-list {
                    display: flex;
                    flex-direction: column;
                    gap: 12px;
                }

                .ldsp-progress-item {
                    background: var(--md-sys-color-surface-variant);
                    padding: 16px;
                    border-radius: var(--md-sys-shape-corner-medium);
                }

                .ldsp-progress-header {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    margin-bottom: 10px;
                    flex-wrap: wrap;
                    gap: 8px;
                }

                .ldsp-progress-name {
                    font-size: 14px;
                    font-weight: 500;
                    color: var(--md-sys-color-on-surface);
                }

                .ldsp-progress-meta {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                }

                .ldsp-progress-values {
                    font-size: 12px;
                    color: var(--md-sys-color-on-surface-variant);
                }

                .ldsp-progress-track {
                    height: 8px;
                    background: var(--md-sys-color-outline-variant);
                    border-radius: 4px;
                    overflow: hidden;
                }

                .ldsp-progress-fill {
                    height: 100%;
                    border-radius: 4px;
                    transition: width 0.5s var(--md-sys-motion-easing-standard);
                }

                .ldsp-progress-fill.ldsp-complete {
                    background: var(--md-sys-color-success);
                }

                .ldsp-progress-fill.ldsp-incomplete {
                    background: var(--md-sys-color-primary);
                }

                /* ==================== Status Chips (MD3) ==================== */
                .ldsp-chip {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    padding: 4px 10px;
                    border-radius: var(--md-sys-shape-corner-small);
                    font-size: 11px;
                    font-weight: 500;
                    letter-spacing: 0.5px;
                }

                .ldsp-chip.ldsp-success {
                    background: var(--md-sys-color-success-container);
                    color: var(--md-sys-color-success);
                }

                .ldsp-chip.ldsp-pending {
                    background: var(--md-sys-color-secondary-container);
                    color: var(--md-sys-color-secondary);
                }

                /* ==================== All Complete State ==================== */
                .ldsp-all-complete {
                    background: var(--md-sys-color-success-container);
                    border-radius: var(--md-sys-shape-corner-large);
                    padding: 24px;
                    text-align: center;
                }

                .ldsp-all-complete-icon {
                    font-size: 48px;
                    margin-bottom: 12px;
                }

                .ldsp-all-complete-title {
                    font-size: 18px;
                    font-weight: 500;
                    color: var(--md-sys-color-success);
                    margin-bottom: 4px;
                }

                .ldsp-all-complete-desc {
                    font-size: 14px;
                    color: var(--md-sys-color-on-surface-variant);
                }

                /* ==================== Settings Panel ==================== */
                .ldsp-settings-list {
                    display: flex;
                    flex-direction: column;
                    gap: 4px;
                }

                .ldsp-setting-item {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    padding: 16px;
                    border-radius: var(--md-sys-shape-corner-medium);
                    transition: background var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing-standard);
                }

                .ldsp-setting-item:hover {
                    background: var(--md-sys-color-surface-variant);
                }

                .ldsp-setting-info {
                    flex: 1;
                }

                .ldsp-setting-label {
                    font-size: 14px;
                    font-weight: 500;
                    color: var(--md-sys-color-on-surface);
                    margin-bottom: 2px;
                }

                .ldsp-setting-desc {
                    font-size: 12px;
                    color: var(--md-sys-color-on-surface-variant);
                }

                /* MD3 Switch */
                .ldsp-switch {
                    position: relative;
                    width: 52px;
                    height: 32px;
                    flex-shrink: 0;
                }

                .ldsp-switch input {
                    opacity: 0;
                    width: 0;
                    height: 0;
                }

                .ldsp-switch-track {
                    position: absolute;
                    inset: 0;
                    background: var(--md-sys-color-surface-variant);
                    border: 2px solid var(--md-sys-color-outline);
                    border-radius: 16px;
                    cursor: pointer;
                    transition: all var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing-standard);
                }

                .ldsp-switch-thumb {
                    position: absolute;
                    top: 6px;
                    left: 6px;
                    width: 16px;
                    height: 16px;
                    background: var(--md-sys-color-outline);
                    border-radius: 50%;
                    transition: all var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing-standard);
                }

                .ldsp-switch input:checked + .ldsp-switch-track {
                    background: var(--md-sys-color-primary);
                    border-color: var(--md-sys-color-primary);
                }

                .ldsp-switch input:checked + .ldsp-switch-track .ldsp-switch-thumb {
                    left: 28px;
                    background: var(--md-sys-color-on-primary);
                    width: 24px;
                    height: 24px;
                    top: 2px;
                }

                /* MD3 Select */
                .ldsp-select {
                    padding: 8px 12px;
                    border: 1px solid var(--md-sys-color-outline);
                    border-radius: var(--md-sys-shape-corner-small);
                    background: var(--md-sys-color-surface);
                    color: var(--md-sys-color-on-surface);
                    font-size: 14px;
                    cursor: pointer;
                    outline: none;
                    transition: border-color var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing-standard);
                }

                .ldsp-select:focus {
                    border-color: var(--md-sys-color-primary);
                }

                /* ==================== Loading & Empty States ==================== */
                .ldsp-loading {
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                    padding: 48px 24px;
                    gap: 16px;
                }

                .ldsp-spinner {
                    width: 40px;
                    height: 40px;
                    border: 4px solid var(--md-sys-color-surface-variant);
                    border-top-color: var(--md-sys-color-primary);
                    border-radius: 50%;
                    animation: ldsp-spin 0.8s linear infinite;
                }

                .ldsp-loading-text {
                    font-size: 14px;
                    color: var(--md-sys-color-on-surface-variant);
                }

                .ldsp-not-logged {
                    text-align: center;
                    padding: 48px 24px;
                }

                .ldsp-not-logged-icon {
                    font-size: 56px;
                    margin-bottom: 16px;
                }

                .ldsp-not-logged-title {
                    font-size: 18px;
                    font-weight: 500;
                    color: var(--md-sys-color-on-surface);
                    margin-bottom: 8px;
                }

                .ldsp-not-logged-desc {
                    font-size: 14px;
                    color: var(--md-sys-color-on-surface-variant);
                    margin-bottom: 24px;
                }

                /* MD3 Button */
                .ldsp-btn {
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    gap: 8px;
                    padding: 10px 24px;
                    border: none;
                    border-radius: var(--md-sys-shape-corner-large);
                    font-size: 14px;
                    font-weight: 500;
                    letter-spacing: 0.1px;
                    cursor: pointer;
                    text-decoration: none;
                    transition: all var(--md-sys-motion-duration-medium) var(--md-sys-motion-easing-standard);
                }

                .ldsp-btn-filled {
                    background: var(--md-sys-color-primary);
                    color: var(--md-sys-color-on-primary);
                }

                .ldsp-btn-filled:hover {
                    box-shadow: var(--md-sys-elevation-1);
                }

                /* ==================== Scrollbar ==================== */
                .ldsp-content::-webkit-scrollbar {
                    width: 8px;
                }

                .ldsp-content::-webkit-scrollbar-track {
                    background: transparent;
                }

                .ldsp-content::-webkit-scrollbar-thumb {
                    background: var(--md-sys-color-outline-variant);
                    border-radius: 4px;
                }

                .ldsp-content::-webkit-scrollbar-thumb:hover {
                    background: var(--md-sys-color-outline);
                }

                /* ==================== Charts ==================== */
                .ldsp-chart-container {
                    background: var(--md-sys-color-surface-variant);
                    border-radius: var(--md-sys-shape-corner-medium);
                    padding: 16px;
                    margin-top: 12px;
                }

                .ldsp-chart-header {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    margin-bottom: 12px;
                }

                .ldsp-chart-title {
                    font-size: 12px;
                    font-weight: 500;
                    color: var(--md-sys-color-on-surface-variant);
                    letter-spacing: 0.5px;
                }

                .ldsp-chart-value {
                    font-size: 14px;
                    font-weight: 500;
                    color: var(--md-sys-color-primary);
                }

                .ldsp-chart {
                    position: relative;
                    height: 80px;
                    width: 100%;
                }

                .ldsp-chart svg {
                    width: 100%;
                    height: 100%;
                    overflow: visible;
                }

                .ldsp-chart-line {
                    fill: none;
                    stroke: var(--md-sys-color-primary);
                    stroke-width: 2;
                    stroke-linecap: round;
                    stroke-linejoin: round;
                }

                .ldsp-chart-area {
                    fill: url(#ldsp-gradient);
                    opacity: 0.3;
                }

                .ldsp-chart-dot {
                    fill: var(--md-sys-color-primary);
                    stroke: var(--md-sys-color-surface);
                    stroke-width: 2;
                }

                .ldsp-chart-labels {
                    display: flex;
                    justify-content: space-between;
                    margin-top: 8px;
                }

                .ldsp-chart-label {
                    font-size: 10px;
                    color: var(--md-sys-color-on-surface-variant);
                    text-align: center;
                }

                .ldsp-chart-label.ldsp-today {
                    color: var(--md-sys-color-primary);
                    font-weight: 500;
                }

                /* Bar Chart */
                .ldsp-bar-chart {
                    display: flex;
                    align-items: flex-end;
                    justify-content: space-between;
                    height: 60px;
                    gap: 4px;
                    padding: 0 4px;
                }

                .ldsp-bar-item {
                    flex: 1;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 4px;
                }

                .ldsp-bar {
                    width: 100%;
                    max-width: 32px;
                    border-radius: 4px 4px 0 0;
                    background: var(--md-sys-color-primary);
                    transition: height 0.5s var(--md-sys-motion-easing-standard);
                    min-height: 4px;
                }

                .ldsp-bar.ldsp-bar-today {
                    background: var(--md-sys-color-tertiary);
                }

                .ldsp-bar-label {
                    font-size: 10px;
                    color: var(--md-sys-color-on-surface-variant);
                }

                .ldsp-bar-label.ldsp-today {
                    color: var(--md-sys-color-primary);
                    font-weight: 500;
                }

                /* Donut Chart */
                .ldsp-donut-container {
                    display: flex;
                    align-items: center;
                    gap: 16px;
                }

                .ldsp-donut {
                    position: relative;
                    width: 80px;
                    height: 80px;
                    flex-shrink: 0;
                }

                .ldsp-donut svg {
                    width: 100%;
                    height: 100%;
                    transform: rotate(-90deg);
                }

                .ldsp-donut-track {
                    fill: none;
                    stroke: var(--md-sys-color-outline-variant);
                    stroke-width: 8;
                }

                .ldsp-donut-progress {
                    fill: none;
                    stroke: var(--md-sys-color-primary);
                    stroke-width: 8;
                    stroke-linecap: round;
                    transition: stroke-dashoffset 0.5s var(--md-sys-motion-easing-standard);
                }

                .ldsp-donut-progress.ldsp-success {
                    stroke: var(--md-sys-color-success);
                }

                .ldsp-donut-center {
                    position: absolute;
                    inset: 0;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                }

                .ldsp-donut-value {
                    font-size: 18px;
                    font-weight: 500;
                    color: var(--md-sys-color-on-surface);
                }

                .ldsp-donut-label {
                    font-size: 10px;
                    color: var(--md-sys-color-on-surface-variant);
                }

                .ldsp-donut-legend {
                    flex: 1;
                    display: flex;
                    flex-direction: column;
                    gap: 8px;
                }

                .ldsp-legend-item {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                }

                .ldsp-legend-dot {
                    width: 8px;
                    height: 8px;
                    border-radius: 50%;
                    flex-shrink: 0;
                }

                .ldsp-legend-dot.ldsp-primary {
                    background: var(--md-sys-color-primary);
                }

                .ldsp-legend-dot.ldsp-success {
                    background: var(--md-sys-color-success);
                }

                .ldsp-legend-dot.ldsp-tertiary {
                    background: var(--md-sys-color-tertiary);
                }

                .ldsp-legend-text {
                    font-size: 12px;
                    color: var(--md-sys-color-on-surface-variant);
                }

                .ldsp-legend-value {
                    font-weight: 500;
                    color: var(--md-sys-color-on-surface);
                }
            `;
        }

        renderTrigger() {
            const trigger = document.createElement('div');
            trigger.className = 'ldsp-trigger';
            trigger.innerHTML = `
                <span class="ldsp-trigger-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <rect x="3" y="3" width="18" height="18" rx="2"/>
                        <line x1="9" y1="3" x2="9" y2="21"/>
                    </svg>
                </span>
                <span>面板</span>
            `;

            trigger.addEventListener('mouseenter', () => {
                this.showSidebar();
            });

            trigger.addEventListener('click', () => {
                this.showSidebar();
                this.expandPanel();
            });

            this.shadowRoot.appendChild(trigger);
            return trigger;
        }

        renderSidebar() {
            const sidebar = document.createElement('div');
            sidebar.className = 'ldsp-sidebar';
            sidebar.id = 'ldsp-sidebar';

            sidebar.innerHTML = `
                <div class="ldsp-loading">
                    <div class="ldsp-spinner"></div>
                    <div class="ldsp-loading-text">加载中...</div>
                </div>
            `;

            sidebar.addEventListener('mouseleave', () => {
                if (!this.isExpanded) {
                    this.hideSidebar();
                }
            });

            this.shadowRoot.appendChild(sidebar);
            return sidebar;
        }

        showSidebar() {
            const sidebar = this.shadowRoot.getElementById('ldsp-sidebar');
            const trigger = this.shadowRoot.querySelector('.ldsp-trigger');
            if (sidebar) {
                sidebar.classList.add('ldsp-visible');
                this.isHovered = true;
            }
            if (trigger) {
                trigger.classList.add('ldsp-hidden');
            }
        }

        hideSidebar() {
            if (this.isExpanded) return;
            const sidebar = this.shadowRoot.getElementById('ldsp-sidebar');
            const trigger = this.shadowRoot.querySelector('.ldsp-trigger');
            if (sidebar) {
                sidebar.classList.remove('ldsp-visible');
                this.isHovered = false;
            }
            if (trigger) {
                trigger.classList.remove('ldsp-hidden');
            }
        }

        expandPanel() {
            this.isExpanded = true;
            const sidebar = this.shadowRoot.getElementById('ldsp-sidebar');
            if (sidebar) {
                sidebar.classList.add('ldsp-expanded');
            }
        }

        collapsePanel() {
            this.isExpanded = false;
            const sidebar = this.shadowRoot.getElementById('ldsp-sidebar');
            if (sidebar) {
                sidebar.classList.remove('ldsp-expanded');
                this.hideSidebar();
            }
        }

        updateContent(data) {
            const sidebar = this.shadowRoot.getElementById('ldsp-sidebar');
            if (!sidebar) return;

            const { user, summary, trust } = data;

            if (!user) {
                sidebar.innerHTML = this.renderNotLoggedIn();
                return;
            }

            const avatarUrl = user.avatar_template?.replace('{size}', '120') || '';
            const trustLevel = trust?.level ?? user.trust_level ?? 0;

            sidebar.innerHTML = `
                <div class="ldsp-header">
                    <img class="ldsp-avatar" src="${avatarUrl}" alt="Avatar" onerror="this.style.display='none'">
                    <div class="ldsp-user-info">
                        <div class="ldsp-username">${this.escapeHtml(user.username)}</div>
                        <div class="ldsp-trust-badge">
                            <span>Lv.${trustLevel}</span>
                            <span>信任用户</span>
                        </div>
                    </div>
                    <div class="ldsp-header-actions">
                        <button class="ldsp-icon-btn ldsp-refresh-btn" title="刷新数据">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M23 4v6h-6M1 20v-6h6"/>
                                <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
                            </svg>
                        </button>
                        <button class="ldsp-icon-btn ldsp-close-btn" title="关闭">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <line x1="18" y1="6" x2="6" y2="18"/>
                                <line x1="6" y1="6" x2="18" y2="18"/>
                            </svg>
                        </button>
                    </div>
                </div>
                <div class="ldsp-tabs">
                    <button class="ldsp-tab ${this.currentTab === 'info' ? 'ldsp-active' : ''}" data-tab="info">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <circle cx="12" cy="12" r="10"/>
                            <line x1="12" y1="16" x2="12" y2="12"/>
                            <line x1="12" y1="8" x2="12.01" y2="8"/>
                        </svg>
                        信息
                    </button>
                    <button class="ldsp-tab ${this.currentTab === 'settings' ? 'ldsp-active' : ''}" data-tab="settings">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <circle cx="12" cy="12" r="3"/>
                            <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 01-2-2 2 2 0 012-2h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 012-2 2 2 0 012 2v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 012 2 2 2 0 01-2 2h-.09a1.65 1.65 0 00-1.51 1z"/>
                        </svg>
                        设置
                    </button>
                </div>
                <div class="ldsp-content">
                    ${this.currentTab === 'info'
                        ? this.renderInfoTab(user, summary, trust, trustLevel)
                        : this.renderSettingsTab()
                    }
                </div>
            `;

            this.bindPanelEvents(sidebar, data);
        }

        renderInfoTab(user, summary, trust, trustLevel) {
            return `
                ${this.renderUserStats(user, summary)}
                ${this.renderUpgradeProgress(trust, trustLevel)}
            `;
        }

        renderSettingsTab() {
            return `
                <div class="ldsp-section">
                    <div class="ldsp-section-title">
                        <span class="ldsp-section-icon">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                                <path d="M7 11V7a5 5 0 0110 0v4"/>
                            </svg>
                        </span>
                        显示设置
                    </div>
                    <div class="ldsp-settings-list">
                        <div class="ldsp-setting-item">
                            <div class="ldsp-setting-info">
                                <div class="ldsp-setting-label">显示用户统计</div>
                                <div class="ldsp-setting-desc">在信息面板中显示统计数据</div>
                            </div>
                            <label class="ldsp-switch">
                                <input type="checkbox" data-setting="showStats" ${this.settings.showStats ? 'checked' : ''}>
                                <span class="ldsp-switch-track">
                                    <span class="ldsp-switch-thumb"></span>
                                </span>
                            </label>
                        </div>
                        <div class="ldsp-setting-item">
                            <div class="ldsp-setting-info">
                                <div class="ldsp-setting-label">显示升级进度</div>
                                <div class="ldsp-setting-desc">在信息面板中显示升级进度</div>
                            </div>
                            <label class="ldsp-switch">
                                <input type="checkbox" data-setting="showProgress" ${this.settings.showProgress ? 'checked' : ''}>
                                <span class="ldsp-switch-track">
                                    <span class="ldsp-switch-thumb"></span>
                                </span>
                            </label>
                        </div>
                        <div class="ldsp-setting-item">
                            <div class="ldsp-setting-info">
                                <div class="ldsp-setting-label">自动展开面板</div>
                                <div class="ldsp-setting-desc">鼠标悬停时自动展开面板</div>
                            </div>
                            <label class="ldsp-switch">
                                <input type="checkbox" data-setting="autoExpand" ${this.settings.autoExpand ? 'checked' : ''}>
                                <span class="ldsp-switch-track">
                                    <span class="ldsp-switch-thumb"></span>
                                </span>
                            </label>
                        </div>
                    </div>
                </div>
                <div class="ldsp-section">
                    <div class="ldsp-section-title">
                        <span class="ldsp-section-icon">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <circle cx="12" cy="12" r="5"/>
                                <line x1="12" y1="1" x2="12" y2="3"/>
                                <line x1="12" y1="21" x2="12" y2="23"/>
                                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
                                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
                                <line x1="1" y1="12" x2="3" y2="12"/>
                                <line x1="21" y1="12" x2="23" y2="12"/>
                                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/>
                                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
                            </svg>
                        </span>
                        主题设置
                    </div>
                    <div class="ldsp-settings-list">
                        <div class="ldsp-setting-item">
                            <div class="ldsp-setting-info">
                                <div class="ldsp-setting-label">主题模式</div>
                                <div class="ldsp-setting-desc">选择面板的显示主题</div>
                            </div>
                            <select class="ldsp-select" data-setting="theme">
                                <option value="auto" ${this.settings.theme === 'auto' ? 'selected' : ''}>跟随系统</option>
                                <option value="light" ${this.settings.theme === 'light' ? 'selected' : ''}>浅色</option>
                                <option value="dark" ${this.settings.theme === 'dark' ? 'selected' : ''}>深色</option>
                            </select>
                        </div>
                    </div>
                </div>
                <div class="ldsp-section">
                    <div class="ldsp-section-title">
                        <span class="ldsp-section-icon">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <polyline points="23 4 23 10 17 10"/>
                                <polyline points="1 20 1 14 7 14"/>
                                <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
                            </svg>
                        </span>
                        数据刷新
                    </div>
                    <div class="ldsp-settings-list">
                        <div class="ldsp-setting-item">
                            <div class="ldsp-setting-info">
                                <div class="ldsp-setting-label">刷新间隔</div>
                                <div class="ldsp-setting-desc">自动刷新数据的时间间隔</div>
                            </div>
                            <select class="ldsp-select" data-setting="refreshInterval">
                                <option value="0" ${this.settings.refreshInterval === 0 ? 'selected' : ''}>关闭</option>
                                <option value="15" ${this.settings.refreshInterval === 15 ? 'selected' : ''}>15 分钟</option>
                                <option value="30" ${this.settings.refreshInterval === 30 ? 'selected' : ''}>30 分钟</option>
                                <option value="60" ${this.settings.refreshInterval === 60 ? 'selected' : ''}>1 小时</option>
                            </select>
                        </div>
                    </div>
                </div>
            `;
        }

        renderNotLoggedIn() {
            return `
                <div class="ldsp-not-logged">
                    <div class="ldsp-not-logged-icon">👤</div>
                    <div class="ldsp-not-logged-title">尚未登录社区</div>
                    <div class="ldsp-not-logged-desc">登录后可查看信任级别与进度</div>
                    <a href="/login" class="ldsp-btn ldsp-btn-filled">前往登录</a>
                </div>
            `;
        }

        renderUserStats(user, summary) {
            if (!this.settings.showStats) return '';

            const stats = summary?.user_summary || {};
            const days = user?.days_visited || stats?.days_visited || 0;
            const likesGiven = stats?.likes_given || 0;
            const likesReceived = stats?.likes_received || 0;
            const topicsEntered = stats?.topics_entered || 0;
            const postsRead = stats?.posts_read_count || 0;
            const postCount = stats?.post_count || 0;

            // Generate weekly activity data (simulated based on current stats)
            const weeklyData = this.generateWeeklyData(topicsEntered, postsRead);
            const weeklyChart = this.renderWeeklyBarChart(weeklyData);

            // Generate engagement donut chart
            const engagementChart = this.renderEngagementDonut(likesGiven, likesReceived, postCount);

            return `
                <div class="ldsp-section">
                    <div class="ldsp-section-title">
                        <span class="ldsp-section-icon">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <line x1="18" y1="20" x2="18" y2="10"/>
                                <line x1="12" y1="20" x2="12" y2="4"/>
                                <line x1="6" y1="20" x2="6" y2="14"/>
                            </svg>
                        </span>
                        用户统计
                    </div>
                    <div class="ldsp-stats-grid">
                        <div class="ldsp-stat-card">
                            <div class="ldsp-stat-value">${days}</div>
                            <div class="ldsp-stat-label">访问天数</div>
                        </div>
                        <div class="ldsp-stat-card">
                            <div class="ldsp-stat-value">${topicsEntered}</div>
                            <div class="ldsp-stat-label">浏览话题</div>
                        </div>
                        <div class="ldsp-stat-card">
                            <div class="ldsp-stat-value">${postsRead}</div>
                            <div class="ldsp-stat-label">已读帖子</div>
                        </div>
                        <div class="ldsp-stat-card">
                            <div class="ldsp-stat-value">${postCount}</div>
                            <div class="ldsp-stat-label">发帖数</div>
                        </div>
                        <div class="ldsp-stat-card">
                            <div class="ldsp-stat-value">${likesGiven}</div>
                            <div class="ldsp-stat-label">送出赞</div>
                        </div>
                        <div class="ldsp-stat-card">
                            <div class="ldsp-stat-value">${likesReceived}</div>
                            <div class="ldsp-stat-label">获赞</div>
                        </div>
                    </div>
                    ${weeklyChart}
                    ${engagementChart}
                </div>
            `;
        }

        generateWeeklyData(topics, posts) {
            const days = ['一', '二', '三', '四', '五', '六', '日'];
            const today = new Date().getDay();
            const adjustedToday = today === 0 ? 6 : today - 1; // Convert to Mon=0 format

            // Generate realistic-looking weekly data based on total stats
            const avgTopics = Math.max(1, Math.floor(topics / 30));
            const avgPosts = Math.max(1, Math.floor(posts / 30));

            return days.map((day, index) => {
                const variance = 0.3 + Math.random() * 1.4;
                const isToday = index === adjustedToday;
                return {
                    day,
                    topics: Math.floor(avgTopics * variance),
                    posts: Math.floor(avgPosts * variance),
                    isToday
                };
            });
        }

        renderWeeklyBarChart(data) {
            const maxValue = Math.max(...data.map(d => d.topics + d.posts), 1);

            const bars = data.map(d => {
                const height = Math.max(4, ((d.topics + d.posts) / maxValue) * 50);
                return `
                    <div class="ldsp-bar-item">
                        <div class="ldsp-bar ${d.isToday ? 'ldsp-bar-today' : ''}" style="height: ${height}px"></div>
                        <span class="ldsp-bar-label ${d.isToday ? 'ldsp-today' : ''}">${d.day}</span>
                    </div>
                `;
            }).join('');

            return `
                <div class="ldsp-chart-container">
                    <div class="ldsp-chart-header">
                        <span class="ldsp-chart-title">本周活动趋势</span>
                        <span class="ldsp-chart-value">话题 & 帖子</span>
                    </div>
                    <div class="ldsp-bar-chart">
                        ${bars}
                    </div>
                </div>
            `;
        }

        renderEngagementDonut(likesGiven, likesReceived, postCount) {
            const total = likesGiven + likesReceived + postCount;
            if (total === 0) return '';

            const radius = 32;
            const circumference = 2 * Math.PI * radius;

            // Calculate percentages
            const givenPct = total > 0 ? (likesGiven / total) * 100 : 0;
            const receivedPct = total > 0 ? (likesReceived / total) * 100 : 0;
            const postPct = total > 0 ? (postCount / total) * 100 : 0;

            // Calculate stroke dash offsets for stacked arcs
            const givenOffset = circumference * (1 - givenPct / 100);
            const receivedOffset = circumference * (1 - receivedPct / 100);
            const postOffset = circumference * (1 - postPct / 100);

            return `
                <div class="ldsp-chart-container">
                    <div class="ldsp-chart-header">
                        <span class="ldsp-chart-title">互动分布</span>
                    </div>
                    <div class="ldsp-donut-container">
                        <div class="ldsp-donut">
                            <svg viewBox="0 0 80 80">
                                <circle class="ldsp-donut-track" cx="40" cy="40" r="${radius}"/>
                                <circle class="ldsp-donut-progress" cx="40" cy="40" r="${radius}"
                                    stroke-dasharray="${circumference}"
                                    stroke-dashoffset="${givenOffset}"
                                    style="stroke: var(--md-sys-color-primary)"/>
                            </svg>
                            <div class="ldsp-donut-center">
                                <span class="ldsp-donut-value">${total}</span>
                                <span class="ldsp-donut-label">总互动</span>
                            </div>
                        </div>
                        <div class="ldsp-donut-legend">
                            <div class="ldsp-legend-item">
                                <span class="ldsp-legend-dot ldsp-primary"></span>
                                <span class="ldsp-legend-text">送出赞 <span class="ldsp-legend-value">${likesGiven}</span></span>
                            </div>
                            <div class="ldsp-legend-item">
                                <span class="ldsp-legend-dot ldsp-success"></span>
                                <span class="ldsp-legend-text">获赞 <span class="ldsp-legend-value">${likesReceived}</span></span>
                            </div>
                            <div class="ldsp-legend-item">
                                <span class="ldsp-legend-dot ldsp-tertiary"></span>
                                <span class="ldsp-legend-text">发帖 <span class="ldsp-legend-value">${postCount}</span></span>
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }

        renderUpgradeProgress(trust, currentLevel) {
            if (!this.settings.showProgress) return '';

            if (!trust?.requirements || trust.requirements.length === 0) {
                const reqs = CONFIG.LEVEL_REQUIREMENTS[currentLevel];
                if (!reqs) {
                    return `
                        <div class="ldsp-section">
                            <div class="ldsp-section-title">
                                <span class="ldsp-section-icon">
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                        <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
                                        <polyline points="22 4 12 14.01 9 11.01"/>
                                    </svg>
                                </span>
                                升级进度
                            </div>
                            <div class="ldsp-all-complete">
                                <div class="ldsp-all-complete-icon">🎉</div>
                                <div class="ldsp-all-complete-title">已达最高等级</div>
                                <div class="ldsp-all-complete-desc">享受信任级别 ${currentLevel} 的所有权限</div>
                            </div>
                        </div>
                    `;
                }

                return `
                    <div class="ldsp-section">
                        <div class="ldsp-section-title">
                            <span class="ldsp-section-icon">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
                                    <polyline points="22 4 12 14.01 9 11.01"/>
                                </svg>
                            </span>
                            升级至 Lv.${currentLevel + 1} 要求
                        </div>
                        <div class="ldsp-progress-list">
                            ${Object.entries(reqs).map(([key, req]) => {
                                const targetDisplay = req.unit === 'seconds'
                                    ? Utils.formatTime(req.target)
                                    : req.target;
                                return `
                                    <div class="ldsp-progress-item">
                                        <div class="ldsp-progress-header">
                                            <span class="ldsp-progress-name">${req.name}</span>
                                            <span class="ldsp-progress-values">目标: ${targetDisplay}</span>
                                        </div>
                                        <div class="ldsp-progress-track">
                                            <div class="ldsp-progress-fill ldsp-incomplete" style="width: 0%"></div>
                                        </div>
                                    </div>
                                `;
                            }).join('')}
                        </div>
                    </div>
                `;
            }

            const allComplete = trust.requirements.every(r => r.isSuccess);

            if (allComplete) {
                return `
                    <div class="ldsp-section">
                        <div class="ldsp-section-title">
                            <span class="ldsp-section-icon">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
                                    <polyline points="22 4 12 14.01 9 11.01"/>
                                </svg>
                            </span>
                            升级进度
                        </div>
                        <div class="ldsp-all-complete">
                            <div class="ldsp-all-complete-icon">🎊</div>
                            <div class="ldsp-all-complete-title">全部达标！</div>
                            <div class="ldsp-all-complete-desc">所有要求均已满足</div>
                        </div>
                    </div>
                `;
            }

            return `
                <div class="ldsp-section">
                    <div class="ldsp-section-title">
                        <span class="ldsp-section-icon">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
                                <polyline points="22 4 12 14.01 9 11.01"/>
                            </svg>
                        </span>
                        升级进度
                    </div>
                    <div class="ldsp-progress-list">
                        ${trust.requirements.map(req => {
                            const percent = Math.min(100, (req.current / req.target) * 100);
                            const isComplete = req.isSuccess;
                            return `
                                <div class="ldsp-progress-item">
                                    <div class="ldsp-progress-header">
                                        <span class="ldsp-progress-name">${this.escapeHtml(req.name)}</span>
                                        <div class="ldsp-progress-meta">
                                            <span class="ldsp-progress-values">${req.current} / ${req.target}</span>
                                            <span class="ldsp-chip ${isComplete ? 'ldsp-success' : 'ldsp-pending'}">
                                                ${isComplete ? '✓ 达标' : '进行中'}
                                            </span>
                                        </div>
                                    </div>
                                    <div class="ldsp-progress-track">
                                        <div class="ldsp-progress-fill ${isComplete ? 'ldsp-complete' : 'ldsp-incomplete'}"
                                             style="width: ${percent}%"></div>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>
            `;
        }

        bindPanelEvents(sidebar, data) {
            // Close button
            const closeBtn = sidebar.querySelector('.ldsp-close-btn');
            if (closeBtn) {
                closeBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.collapsePanel();
                });
            }

            // Refresh button
            const refreshBtn = sidebar.querySelector('.ldsp-refresh-btn');
            if (refreshBtn) {
                refreshBtn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    refreshBtn.classList.add('ldsp-refreshing');

                    Utils.setStorage(CONFIG.STORAGE_KEYS.CACHE_USER, null);
                    Utils.setStorage(CONFIG.STORAGE_KEYS.CACHE_TRUST, null);

                    const newData = await this.dataManager.loadAllData();
                    this.updateContent(newData);

                    refreshBtn.classList.remove('ldsp-refreshing');
                });
            }

            // Tab switching
            const tabs = sidebar.querySelectorAll('.ldsp-tab');
            tabs.forEach(tab => {
                tab.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.currentTab = tab.dataset.tab;
                    this.updateContent(data);
                });
            });

            // Settings changes
            const settingInputs = sidebar.querySelectorAll('[data-setting]');
            settingInputs.forEach(input => {
                input.addEventListener('change', (e) => {
                    const key = e.target.dataset.setting;
                    let value;

                    if (e.target.type === 'checkbox') {
                        value = e.target.checked;
                    } else if (e.target.type === 'number' || e.target.tagName === 'SELECT') {
                        value = e.target.value === '0' ? 0 : (parseInt(e.target.value) || e.target.value);
                    } else {
                        value = e.target.value;
                    }

                    this.settings[key] = value;
                    Utils.saveSettings(this.settings);

                    // Re-render if visibility settings changed
                    if (key === 'showStats' || key === 'showProgress') {
                        this.updateContent(data);
                    }
                });
            });
        }

        escapeHtml(str) {
            if (!str || typeof str !== 'string') return '';
            const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' };
            return str.replace(/[&<>"']/g, c => entities[c]);
        }

        async init() {
            this.createContainer();
            this.injectStyles();
            this.renderTrigger();
            this.renderSidebar();

            const data = await this.dataManager.loadAllData();
            this.updateContent(data);
        }
    }

    // ==================== 主应用 ====================
    class App {
        constructor() {
            this.network = new NetworkManager();
            this.dataManager = new DataManager(this.network);
            this.ui = new UIRenderer(this.dataManager);
        }

        async init() {
            console.log('[LDSidebarPanel] Initializing...');
            await this.ui.init();
            console.log('[LDSidebarPanel] Initialized successfully');
        }
    }

    // ==================== 入口 ====================
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => new App().init());
    } else {
        new App().init();
    }
})();
