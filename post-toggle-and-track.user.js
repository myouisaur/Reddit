// ==UserScript==
// @name         [Reddit] Post Toggle & Track
// @namespace    https://github.com/myouisaur/Reddit
// @icon         https://www.reddit.com/favicon.ico
// @version      6.0
// @description  Adds a toggle button to cleanly collapse posts and a tracker for downloaded posts.
// @author       Xiv
// @match        *://*.reddit.com/*
// @noframes
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_registerMenuCommand
// @connect      reddit-toggle-and-track.myouisaur.workers.dev
// @connect      api.github.com
// @connect      raw.githubusercontent.com
// @connect      *
// @run-at       document-end
// @updateURL    https://myouisaur.github.io/Reddit/post-toggle-and-track.user.js
// @downloadURL  https://myouisaur.github.io/Reddit/post-toggle-and-track.user.js
// ==/UserScript==

(function () {
    'use strict';

    if (document.querySelector('shreddit-app, #AppRouter-main-content')) {
        console.log('[Reddit Post Collapser] New Reddit detected. Script safely disabled.');
        return;
    }

    if (window.__redditCollapserRunning) return;
    window.__redditCollapserRunning = true;

    // 'comments' = download-badge only, no collapse UI, no collapse CSS.
    // 'feed'     = full behavior: collapse toggle + download button.
    const PAGE_MODE = window.location.pathname.includes('/comments/') ? 'comments' : 'feed';

    // =========================================================
    // CONFIGURATION
    // =========================================================
    const CLOUD_CONFIG = {
        WORKER_URL: 'https://reddit-toggle-and-track.myouisaur.workers.dev/',
        OWNER: 'myouisaur',
        REPO: 'Reddit',
        BRANCH: 'main',
        PATH: 'post-toggle-and-track-db.json'
    };

    const CONFIG = {
        UI_PREFIX: 'xiv-rdt',
        STORAGE_KEYS: {
            V2_DATA: 'xiv_reddit_data_v2',
            BASE: 'xiv_reddit_base_v1',
            TOKEN: 'xiv_github_token',
            DIRTY: 'xiv_sync_dirty',
            LAST_FETCH: 'xiv_last_fetch',
            TICKETS: 'xiv_reddit_tickets',
            LEGACY_COLLAPSED: 'xiv_collapsed_posts',
            LEGACY_DOWNLOADED: 'xiv_downloaded_posts'
        },

        // --- Cross-Tab Ticket Lock (Bakery Algorithm — Xiv Media Downloader) ---
        TICKET_STALE_MS: 4000,
        TICKET_HEARTBEAT_MS: 1500,
        TICKET_FALLBACK_POLL_MS: 250,
        TICKET_ACQUIRE_TIMEOUT_MS: 20000,

        // --- Sync Timing & Reliability ---
        LOCAL_PUSH_DEBOUNCE_MS: 300,          // Coalesces rapid clicks while pushing sub-second
        CLOUD_POLL_INTERVAL_MS: 10000,        // Background pull cadence while tab is visible
        CLOUD_FOCUS_THROTTLE_MS: 1500,        // Pull immediately when switching back to Reddit
        CLOUD_REQUEST_TIMEOUT_MS: 30000,
        CLOUD_WRITE_MIN_GAP_MS: 500,
        CLOUD_RATE_LIMIT_BACKOFF_MS: 60 * 60 * 1000,
        SYNC_MAX_CONFLICT_RETRIES: 4,
        SYNC_MAX_PASSES: 5,
        SYNC_CONFLICT_RETRY_MS: 250,
        SYNC_TRANSIENT_RETRY_BASE_MS: 1000,
        SYNC_RETRY_LATER_MS: 15000,
        SYNC_RETRY_LATER_MAX: 5,

        SELECTORS: {
            CONTAINER: 'div.content',
            COMMENTS_CONTAINER: ['#siteTable', 'div.sitetable', 'div.content'],
            SIDEBAR: 'div.side',
            POST: '.thing.link'
        },
        CLASSES: {
            PROCESSED: 'xiv-processed',
            COLLAPSED: 'xiv-collapsed',
            LAST_COLLAPSED: 'xiv-last-collapsed',
            ANIMATING: 'xiv-animating',
            HIDDEN_CONTENT: 'xiv-hidden-content',
            ACTION_CONTAINER: 'xiv-action-container',
            TOGGLE_BTN: 'xiv-collapse-toggle',
            DOWNLOAD_BTN: 'xiv-download-btn',
            DOWNLOADED: 'xiv-downloaded',
            ICON_OPEN: 'xiv-icon-open',
            ICON_CLOSED: 'xiv-icon-closed',
            ICON_DOWNLOAD: 'xiv-icon-download',
            COLLAPSED_TITLE: 'xiv-collapsed-title'
        },
        SVG: {
            OPEN: 'M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z',
            CLOSED: 'M11.83 9L15 12.16V12a3 3 0 00-3-3h-.17zm-4.3.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2zm4.3-3.8c4.28 0 8.01 2.37 10.02 6.01-.4.72-.88 1.38-1.4 1.98l-1.52-1.52A9.55 9.55 0 0019.8 12c-1.69-3.26-5.06-5.5-8.8-5.5-1.14 0-2.23.2-3.23.56l1.62 1.62c.5-.06 1.03-.08 1.61-.08zm-9.35-1L1.27 3.73 3.65 6.1C2.33 7.71 1.45 9.75 1 12c1.73 4.39 6 7.5 11 7.5 1.83 0 3.53-.47 5.06-1.28l2.67 2.67 1.27-1.27L2.48 2z',
            DOWNLOAD: 'M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z'
        },
        OBSERVER_DEBOUNCE_MS: 100,
        ANIMATION_MS: 300,
        COLLAPSED_HEIGHT: 36
    };

    let debounceTimer = null;

    // =========================================================
    // CROSS-TAB TICKET LOCK (Bakery Algorithm — Xiv Media Downloader)
    // =========================================================
    function createTicketLock(storageKey, label) {
        const tabId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
        let heartbeatTimer = null;

        function readTickets() {
            try {
                const parsed = JSON.parse(GM_getValue(storageKey, '{}'));
                return (parsed && typeof parsed === 'object') ? parsed : {};
            } catch (e) {
                return {};
            }
        }

        function writeTickets(tickets) {
            try {
                GM_setValue(storageKey, JSON.stringify(tickets));
            } catch (e) {
                console.error(`[Reddit Tracker][${label}] Failed to write ticket table`, e);
            }
        }

        function pruneStale(tickets) {
            const now = Date.now();
            let changed = false;
            Object.keys(tickets).forEach(id => {
                if (now - tickets[id].time > CONFIG.TICKET_STALE_MS) {
                    delete tickets[id];
                    changed = true;
                }
            });
            return changed;
        }

        function hasLowestTicket(tickets) {
            const mine = tickets[tabId];
            if (!mine) return false;
            return Object.keys(tickets).every(id => {
                if (id === tabId) return true;
                const other = tickets[id];
                if (other.num !== mine.num) return other.num > mine.num;
                return id > tabId;
            });
        }

        function waitForChange(timeoutMs) {
            return new Promise(resolve => {
                let settled = false;
                let listenerHandle = null;
                let fallbackTimer = null;

                const done = () => {
                    if (settled) return;
                    settled = true;
                    if (listenerHandle !== null && typeof GM_removeValueChangeListener === 'function') {
                        try { GM_removeValueChangeListener(listenerHandle); } catch (e) {}
                    }
                    if (fallbackTimer) clearTimeout(fallbackTimer);
                    resolve();
                };

                if (typeof GM_addValueChangeListener === 'function') {
                    try {
                        listenerHandle = GM_addValueChangeListener(storageKey, done);
                    } catch (e) {
                        listenerHandle = null;
                    }
                }
                fallbackTimer = setTimeout(done, timeoutMs);
            });
        }

        async function acquire() {
            const startedAt = Date.now();
            let tickets = readTickets();
            pruneStale(tickets);
            const myNum = 1 + Object.values(tickets).reduce((max, t) => Math.max(max, t.num), 0);
            tickets[tabId] = { num: myNum, time: Date.now() };
            writeTickets(tickets);

            while (true) {
                tickets = readTickets();
                let changed = pruneStale(tickets);
                if (!tickets[tabId]) {
                    tickets[tabId] = { num: myNum, time: Date.now() };
                    changed = true;
                }
                if (changed) writeTickets(tickets);

                if (hasLowestTicket(tickets)) return;

                if (Date.now() - startedAt > CONFIG.TICKET_ACQUIRE_TIMEOUT_MS) {
                    console.warn(`[Reddit Tracker][${label}] Fair-turn timeout — forcing execution.`);
                    return;
                }

                await waitForChange(CONFIG.TICKET_FALLBACK_POLL_MS * 4);
            }
        }

        function release() {
            if (heartbeatTimer) {
                clearInterval(heartbeatTimer);
                heartbeatTimer = null;
            }
            const tickets = readTickets();
            if (tickets[tabId]) {
                delete tickets[tabId];
                writeTickets(tickets);
            }
        }

        function startHeartbeat() {
            heartbeatTimer = setInterval(() => {
                const tickets = readTickets();
                if (tickets[tabId]) {
                    tickets[tabId].time = Date.now();
                    writeTickets(tickets);
                }
            }, CONFIG.TICKET_HEARTBEAT_MS);
        }

        async function withLock(callback) {
            await acquire();
            startHeartbeat();
            try {
                return await callback();
            } finally {
                release();
            }
        }

        return { withLock };
    }

    const PostLock = createTicketLock(CONFIG.STORAGE_KEYS.TICKETS, 'PostLock');

    // =========================================================
    // THREE-WAY REDDIT STATE MERGE ENGINE (Pure Logic)
    // =========================================================
    // Each Reddit post (`t3_xxxxx`) has two independent flags:
    //   c: collapsed (boolean)
    //   d: downloaded (boolean)
    //
    // Storage rule:
    //   - Either c or d is true  -> kept in Map & JSON ({ c, d, t })
    //   - Both c and d are false -> deleted from Map & JSON!
    //
    // Three-way merge evaluates `c` and `d` independently against `baseMap`:
    //   - Flag was true in base  -> stays true only if BOTH local & cloud still have it true
    //   - Flag was false in base -> becomes true if EITHER local or cloud turned it true
    const RedditMerge = {
        toMap(raw) {
            const map = new Map();
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return map;

            for (const [id, val] of Object.entries(raw)) {
                if (!id || id === '__proto__' || !val || typeof val !== 'object') continue;
                const c = val.c === true;
                const d = val.d === true;
                if (!c && !d) continue; // Discard { c: false, d: false } tombstones!
                const t = Number.isFinite(val.t) ? val.t : Date.now();
                map.set(id, { c, d, t });
            }
            return map;
        },

        // Detects if a raw payload contains dead `{ c: false, d: false }` entries
        // so the first sync rewrites and cleans the GitHub JSON file automatically.
        hasInactiveLeftovers(raw) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
            return Object.values(raw).some(val => !val || typeof val !== 'object' || (!val.c && !val.d));
        },

        toPayload(map) {
            const entries = Array.from(map.entries()).sort((a, b) => (a[1].t - b[1].t) || a[0].localeCompare(b[0]));
            const obj = {};
            for (const [id, state] of entries) {
                if (state.c || state.d) {
                    obj[id] = { c: Boolean(state.c), d: Boolean(state.d), t: state.t };
                }
            }
            return obj;
        },

        toBasePayload(map) {
            const obj = {};
            for (const [id, state] of map.entries()) {
                const mask = (state.c ? 1 : 0) | (state.d ? 2 : 0);
                if (mask > 0) obj[id] = mask;
            }
            return obj;
        },

        fromBasePayload(raw) {
            const map = new Map();
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return map;

            for (const [id, val] of Object.entries(raw)) {
                if (!id || id === '__proto__') continue;
                if (typeof val === 'number') {
                    const c = (val & 1) !== 0;
                    const d = (val & 2) !== 0;
                    if (c || d) map.set(id, { c, d });
                } else if (val && typeof val === 'object') {
                    const c = val.c === true;
                    const d = val.d === true;
                    if (c || d) map.set(id, { c, d });
                }
            }
            return map;
        },

        sameState(mapA, mapB) {
            if (!mapA || !mapB || mapA.size !== mapB.size) return false;
            for (const [id, stateA] of mapA.entries()) {
                const stateB = mapB.get(id);
                if (!stateB) return false;
                if (Boolean(stateA.c) !== Boolean(stateB.c) || Boolean(stateA.d) !== Boolean(stateB.d)) {
                    return false;
                }
            }
            return true;
        },

        merge(localMap, cloudMap, baseMap) {
            const result = new Map();
            const allIds = new Set([...cloudMap.keys(), ...localMap.keys()]);

            allIds.forEach(id => {
                const loc = localMap.get(id);
                const cld = cloudMap.get(id);
                const base = baseMap ? baseMap.get(id) : null;

                const locC = Boolean(loc && loc.c);
                const cldC = Boolean(cld && cld.c);
                const baseC = Boolean(base && base.c);
                const mergedC = baseMap ? (baseC ? (locC && cldC) : (locC || cldC)) : (locC || cldC);

                const locD = Boolean(loc && loc.d);
                const cldD = Boolean(cld && cld.d);
                const baseD = Boolean(base && base.d);
                const mergedD = baseMap ? (baseD ? (locD && cldD) : (locD || cldD)) : (locD || cldD);

                if (!mergedC && !mergedD) return; // Both flags off -> deleted everywhere!

                const locT = (loc && Number.isFinite(loc.t)) ? loc.t : 0;
                const cldT = (cld && Number.isFinite(cld.t)) ? cld.t : 0;
                result.set(id, {
                    c: mergedC,
                    d: mergedD,
                    t: Math.max(locT, cldT) || Date.now()
                });
            });

            return result;
        }
    };

    // =========================================================
    // CLOUD API ENGINE (Versioned Compare-and-Swap)
    // =========================================================
    const CloudAPI = {
        rateLimitResetTime: 0,
        _putChain: Promise.resolve(),

        isRateLimited() {
            return Date.now() < this.rateLimitResetTime;
        },

        buildError(message, { isTransient = false, isConflict = false } = {}) {
            return Object.assign(new Error(message), { isTransient, isConflict });
        },

        handleRateLimit(res) {
            if (res.status !== 403 && res.status !== 429) return false;
            if (res.status === 403 && !JSON.stringify(res.response || '').toLowerCase().includes('rate limit')) {
                return false;
            }
            this.rateLimitResetTime = Date.now() + CONFIG.CLOUD_RATE_LIMIT_BACKOFF_MS;
            console.warn('[Reddit Tracker] GitHub API rate limit hit. Pausing cloud sync for 1 hour.');
            UI.showAuthToast('GitHub Sync: Rate limit reached. Pausing sync for 1 hour.', 'warning');
            return true;
        },

        parseVersionHeader(headersText) {
            const match = /^x-cloud-version:\s*(\S+)/im.exec(headersText || '');
            return match ? match[1] : null;
        },

        getToken() {
            return (GM_getValue(CONFIG.STORAGE_KEYS.TOKEN, '') || '').trim();
        },

        isValid() {
            return Boolean(this.getToken());
        },

        async promptForToken() {
            const currentToken = this.getToken();
            const newToken = window.prompt(
                '[Reddit Post Toggle & Track]\n\nEnter your GitHub Personal Access Token to enable cloud sync:\n\n(Leave blank to remove your token)',
                currentToken
            );

            if (newToken !== null) {
                const trimmedToken = newToken.trim();
                if (trimmedToken === '') {
                    GM_setValue(CONFIG.STORAGE_KEYS.TOKEN, '');
                    UI.showAuthToast('GitHub Token removed. Sync disabled.', 'error');
                    return false;
                }
                GM_setValue(CONFIG.STORAGE_KEYS.TOKEN, trimmedToken);
                this.rateLimitResetTime = 0;
                try {
                    await Storage.fetchCloudBackground(true);
                    UI.showAuthToast('GitHub Token authenticated and synced successfully!', 'success');
                } catch (e) {
                    console.warn('[Reddit Tracker] Initial sync failed:', e);
                }
                return true;
            }
            return false;
        },

        getHeaders(targetPath = CLOUD_CONFIG.PATH) {
            return {
                'X-GitHub-Token': this.getToken(),
                'X-GitHub-Owner': CLOUD_CONFIG.OWNER,
                'X-GitHub-Repo': CLOUD_CONFIG.REPO,
                'X-GitHub-Path': targetPath,
                'X-GitHub-Branch': CLOUD_CONFIG.BRANCH
            };
        },

        fetchVersioned(targetPath = CLOUD_CONFIG.PATH) {
            return new Promise((resolve, reject) => {
                if (!this.getToken()) return resolve({ data: null, version: null });
                if (this.isRateLimited()) return reject(new Error('GitHub API is currently rate limited.'));

                GM_xmlhttpRequest({
                    method: 'GET',
                    url: CLOUD_CONFIG.WORKER_URL,
                    headers: this.getHeaders(targetPath),
                    responseType: 'json',
                    timeout: CONFIG.CLOUD_REQUEST_TIMEOUT_MS,
                    onload: (res) => {
                        if (this.handleRateLimit(res)) return reject(new Error('Rate limit hit.'));

                        if (res.status === 401 || res.status === 403) {
                            UI.showAuthToast('GitHub Sync: Invalid or unauthorized token. Click to update.', 'error');
                            return reject(new Error('Invalid or unauthorized GitHub token.'));
                        }

                        if (res.status === 200) {
                            let data = res.response;
                            if (typeof data === 'string') {
                                try { data = JSON.parse(data); }
                                catch (e) { return reject(new Error('Invalid JSON from cloud worker.')); }
                            }
                            resolve({
                                data: data ?? {},
                                version: this.parseVersionHeader(res.responseHeaders)
                            });
                        } else if (res.status === 404) {
                            resolve({ data: null, version: null });
                        } else {
                            reject(this.buildError(`Fetch failed with status ${res.status}`, {
                                isTransient: res.status >= 500
                            }));
                        }
                    },
                    onerror: () => reject(this.buildError('Network error while contacting cloud worker.', { isTransient: true })),
                    ontimeout: () => reject(this.buildError('Cloud fetch timed out.', { isTransient: true }))
                });
            });
        },

        put(targetPath, payloadData, expectedVersion = null) {
            const result = this._putChain.then(() => this._putNow(targetPath, payloadData, expectedVersion));
            this._putChain = result
                .catch(() => {})
                .then(() => new Promise(resolve => setTimeout(resolve, CONFIG.CLOUD_WRITE_MIN_GAP_MS)));
            return result;
        },

        _putNow(targetPath, payloadData, expectedVersion) {
            return new Promise((resolve, reject) => {
                if (!this.getToken()) return reject(new Error('No GitHub token configured.'));
                if (this.isRateLimited()) return reject(new Error('GitHub API is currently rate limited.'));

                const headers = {
                    ...this.getHeaders(targetPath),
                    'Content-Type': 'application/json'
                };
                if (expectedVersion) headers['X-Expected-Version'] = expectedVersion;

                GM_xmlhttpRequest({
                    method: 'PUT',
                    url: CLOUD_CONFIG.WORKER_URL,
                    headers,
                    data: JSON.stringify(payloadData),
                    responseType: 'json',
                    timeout: CONFIG.CLOUD_REQUEST_TIMEOUT_MS,
                    onload: (res) => {
                        if (this.handleRateLimit(res)) return reject(new Error('Rate limit hit.'));

                        if (res.status === 401 || res.status === 403) {
                            UI.showAuthToast('GitHub Sync: Invalid or unauthorized token. Click to update.', 'error');
                            return reject(new Error('Token rejected by server.'));
                        }

                        if (res.status >= 200 && res.status < 300) {
                            resolve({ version: this.parseVersionHeader(res.responseHeaders) });
                        } else {
                            let msg = `HTTP ${res.status}`;
                            if (res.response && res.response.error) msg += `: ${res.response.error}`;
                            reject(this.buildError(msg, {
                                isConflict: res.status === 409 || res.status === 422,
                                isTransient: res.status >= 500
                            }));
                        }
                    },
                    onerror: () => reject(this.buildError('Network error while uploading to cloud worker.', { isTransient: true })),
                    ontimeout: () => reject(this.buildError('Cloud upload timed out.', { isTransient: true }))
                });
            });
        }
    };

    // =========================================================
    // STORAGE & SYNC MODULE (Xiv Media Downloader Architecture)
    // =========================================================
    const Storage = {
        _map: new Map(), // postId -> { c, d, t } (ONLY posts where c === true || d === true)
        _taskQueue: Promise.resolve(),
        _syncInFlight: null,
        _syncRerunRequested: false,
        _pushDebounceTimer: null,
        _retryLaterTimer: null,
        _retryLaterCount: 0,
        _lastSyncError: '',

        async init() {
            this.migrateFromLegacyIfNeeded();
            this._map = this._readFreshLocalMap();
            this._cleanupInactiveLocalEntries();
            this.setupCrossTabSync();
            this.setupDirtyListener();

            if (!CloudAPI.getToken()) {
                UI.showAuthToast('GitHub Sync: Token missing. Click to add.', 'error');
            } else {
                this.fetchCloudBackground(true).catch(() => {});
            }
        },

        migrateFromLegacyIfNeeded() {
            if (GM_getValue(CONFIG.STORAGE_KEYS.V2_DATA, null) !== null) return;

            let legacyCollapsed = [];
            let legacyDownloaded = [];
            try { legacyCollapsed = JSON.parse(GM_getValue(CONFIG.STORAGE_KEYS.LEGACY_COLLAPSED, '[]')); } catch (e) {}
            try { legacyDownloaded = JSON.parse(GM_getValue(CONFIG.STORAGE_KEYS.LEGACY_DOWNLOADED, '[]')); } catch (e) {}

            const migrated = {};
            const now = Date.now();

            if (Array.isArray(legacyCollapsed)) {
                legacyCollapsed.forEach(id => {
                    if (!id) return;
                    if (!migrated[id]) migrated[id] = { c: false, d: false, t: now };
                    migrated[id].c = true;
                });
            }
            if (Array.isArray(legacyDownloaded)) {
                legacyDownloaded.forEach(id => {
                    if (!id) return;
                    if (!migrated[id]) migrated[id] = { c: false, d: false, t: now };
                    migrated[id].d = true;
                });
            }

            GM_setValue(CONFIG.STORAGE_KEYS.V2_DATA, JSON.stringify(migrated));
            this.cleanupLegacyKey(CONFIG.STORAGE_KEYS.LEGACY_COLLAPSED);
            this.cleanupLegacyKey(CONFIG.STORAGE_KEYS.LEGACY_DOWNLOADED);
        },

        cleanupLegacyKey(key) {
            try {
                if (typeof GM_deleteValue === 'function' && GM_getValue(key, undefined) !== undefined) {
                    GM_deleteValue(key);
                }
            } catch (e) {
                console.warn(`[Reddit Tracker] Failed to clean up legacy storage key: ${key}`, e);
            }
        },

        _queueTask(taskFn) {
            this._taskQueue = this._taskQueue.then(taskFn).catch(e => {
                console.error('[Reddit Tracker] Task queue exception', e);
            });
            return this._taskQueue;
        },

        _readFreshLocalMap() {
            try {
                const rawV2 = GM_getValue(CONFIG.STORAGE_KEYS.V2_DATA, null);
                if (!rawV2) return new Map();
                return RedditMerge.toMap(JSON.parse(rawV2));
            } catch (e) {
                console.warn('[Reddit Tracker] Local storage unreadable; preserving in-memory state.');
                return new Map(this._map);
            }
        },

        // Purges any old `{ c: false, d: false }` tombstones from local storage once at startup
        _cleanupInactiveLocalEntries() {
            try {
                const rawStr = GM_getValue(CONFIG.STORAGE_KEYS.V2_DATA, null);
                if (!rawStr) return;
                const parsed = JSON.parse(rawStr);
                if (RedditMerge.hasInactiveLeftovers(parsed)) {
                    GM_setValue(CONFIG.STORAGE_KEYS.V2_DATA, JSON.stringify(RedditMerge.toPayload(this._map)));
                }
            } catch (e) {}
        },

        _readBase() {
            try {
                const raw = GM_getValue(CONFIG.STORAGE_KEYS.BASE, null);
                if (!raw) return null;
                return RedditMerge.fromBasePayload(JSON.parse(raw));
            } catch (e) {
                return null;
            }
        },

        _writeBase(mergedMap) {
            GM_setValue(CONFIG.STORAGE_KEYS.BASE, JSON.stringify(RedditMerge.toBasePayload(mergedMap)));
        },

        _setDirty(isDirty) {
            if (GM_getValue(CONFIG.STORAGE_KEYS.DIRTY, false) !== isDirty) {
                GM_setValue(CONFIG.STORAGE_KEYS.DIRTY, isDirty);
            }
        },

        // Diffs old vs. new map and dispatches DOM sync events for any added, changed, or removed post
        _applyMapAndNotifyUI(nextMap) {
            const changedEntries = [];

            for (const [id, nextState] of nextMap.entries()) {
                const prev = this._map.get(id);
                if (!prev || prev.c !== nextState.c || prev.d !== nextState.d) {
                    changedEntries.push([id, { c: nextState.c, d: nextState.d }]);
                }
            }

            for (const id of this._map.keys()) {
                if (!nextMap.has(id)) {
                    changedEntries.push([id, { c: false, d: false }]);
                }
            }

            this._map = new Map(nextMap);

            for (const [id, state] of changedEntries) {
                document.dispatchEvent(new CustomEvent(`${CONFIG.UI_PREFIX}-sync`, {
                    detail: { id, state }
                }));
            }
        },

        // Instant zero-polling sync across all open Reddit tabs on the same browser
        setupCrossTabSync() {
            if (typeof GM_addValueChangeListener !== 'function') return;
            GM_addValueChangeListener(CONFIG.STORAGE_KEYS.V2_DATA, (key, oldValue, newValue, remote) => {
                if (!remote) return;
                try {
                    const remoteLocalMap = RedditMerge.toMap(JSON.parse(newValue || '{}'));
                    this._applyMapAndNotifyUI(remoteLocalMap);
                } catch (e) {
                    console.warn('[Reddit Tracker] Failed reading cross-tab storage update:', e);
                }
            });
        },

        // Cross-tab dirty hand-off: if a closing/background tab marks dirty, a visible tab finishes the push
        setupDirtyListener() {
            if (typeof GM_addValueChangeListener === 'function') {
                GM_addValueChangeListener(CONFIG.STORAGE_KEYS.DIRTY, (key, oldValue, newValue, remote) => {
                    if (remote && newValue === true && document.visibilityState === 'visible') {
                        this._scheduleImmediatePush();
                    }
                });
            }

            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState !== 'visible') return;
                if (GM_getValue(CONFIG.STORAGE_KEYS.DIRTY, false)) {
                    this._scheduleImmediatePush();
                } else {
                    this.fetchCloudBackground(false, true).catch(() => {});
                }
            });
        },

        _scheduleImmediatePush() {
            if (this._pushDebounceTimer) clearTimeout(this._pushDebounceTimer);
            this._pushDebounceTimer = setTimeout(() => {
                this._pushDebounceTimer = null;
                this.saveCloud().catch(() => {});
            }, CONFIG.LOCAL_PUSH_DEBOUNCE_MS);
        },

        _scheduleRetryLater() {
            if (this._retryLaterTimer || this._retryLaterCount >= CONFIG.SYNC_RETRY_LATER_MAX) return;
            this._retryLaterCount++;
            this._retryLaterTimer = setTimeout(() => {
                this._retryLaterTimer = null;
                this._sync().catch(() => {});
            }, CONFIG.SYNC_RETRY_LATER_MS);
        },

        async fetchCloudBackground(force = false, isFocusEvent = false) {
            if (!CloudAPI.isValid() || CloudAPI.isRateLimited()) return;

            const now = Date.now();
            const lastFetch = GM_getValue(CONFIG.STORAGE_KEYS.LAST_FETCH, 0);
            const isDirty = GM_getValue(CONFIG.STORAGE_KEYS.DIRTY, false);

            if (!force && !isDirty) {
                const throttle = isFocusEvent ? CONFIG.CLOUD_FOCUS_THROTTLE_MS : CONFIG.CLOUD_POLL_INTERVAL_MS;
                if (now - lastFetch < throttle) return;
            }

            GM_setValue(CONFIG.STORAGE_KEYS.LAST_FETCH, now);
            try {
                await this._sync();
            } catch (e) {
                if (force) throw e;
            }
        },

        async saveCloud() {
            if (!CloudAPI.isValid() || CloudAPI.isRateLimited()) return 'skipped';
            await this._sync();
            return 'synced';
        },

        _sync() {
            if (this._syncInFlight) {
                this._syncRerunRequested = true;
                return this._syncInFlight;
            }
            this._syncInFlight = this._runSyncPasses().finally(() => {
                this._syncInFlight = null;
            });
            return this._syncInFlight;
        },

        async _runSyncPasses() {
            let passes = 0;
            try {
                do {
                    this._syncRerunRequested = false;
                    passes++;
                    await this._syncOnce();
                } while (this._syncRerunRequested && passes < CONFIG.SYNC_MAX_PASSES);
                this._lastSyncError = '';
                this._retryLaterCount = 0;
            } catch (e) {
                if (e.message !== this._lastSyncError) {
                    console.warn(`[Reddit Tracker] Cloud sync did not finish: ${e.message}`);
                }
                this._lastSyncError = e.message;
                this._scheduleRetryLater();
                throw e;
            }
        },

        async _syncOnce() {
            let lastTransientError = null;

            for (let attempt = 1; attempt <= CONFIG.SYNC_MAX_CONFLICT_RETRIES; attempt++) {
                let delayMs = CONFIG.SYNC_CONFLICT_RETRY_MS;
                try {
                    const finished = await this._attemptSync();
                    if (finished) {
                        GM_setValue(CONFIG.STORAGE_KEYS.LAST_FETCH, Date.now());
                        return;
                    }
                } catch (e) {
                    if (!e.isTransient) {
                        this._setDirty(true);
                        throw e;
                    }
                    lastTransientError = e;
                    delayMs = CONFIG.SYNC_TRANSIENT_RETRY_BASE_MS * (2 ** (attempt - 1));
                }

                if (attempt < CONFIG.SYNC_MAX_CONFLICT_RETRIES) {
                    await new Promise(resolve => setTimeout(resolve, delayMs));
                }
            }

            this._setDirty(true);
            if (lastTransientError) {
                throw new Error(`Could not reach cloud (${lastTransientError.message}). Saved locally; will retry.`);
            }
            throw new Error('Cloud file kept changing while syncing; will retry automatically.');
        },

        async _attemptSync() {
            const cloud = await CloudAPI.fetchVersioned(CLOUD_CONFIG.PATH);
            const cloudFileMissing = cloud.data === null;

            if (!cloudFileMissing && (typeof cloud.data !== 'object' || Array.isArray(cloud.data))) {
                throw new Error('Cloud JSON format is invalid; sync paused to protect data.');
            }

            const cloudMap = RedditMerge.toMap(cloud.data);
            const cloudHadLeftovers = RedditMerge.hasInactiveLeftovers(cloud.data);

            const plan = await this._planMerge(cloudMap, cloudFileMissing, cloudHadLeftovers);

            if (plan.needsPush) {
                try {
                    await CloudAPI.put(CLOUD_CONFIG.PATH, RedditMerge.toPayload(plan.merged), cloud.version);
                } catch (e) {
                    if (e && e.isConflict) return false; // Another device wrote first — re-fetch & re-merge!
                    throw e;
                }
            }

            await this._commitMerge(plan);
            return true;
        },

        async _planMerge(cloudMap, cloudFileMissing, cloudHadLeftovers) {
            let plan = null;
            await this._queueTask(() => PostLock.withLock(async () => {
                const localMap = this._readFreshLocalMap();
                const baseMap = cloudFileMissing ? null : this._readBase();
                const merged = RedditMerge.merge(localMap, cloudMap, baseMap);

                const needsPush = cloudFileMissing
                    ? merged.size > 0
                    : (cloudHadLeftovers || !RedditMerge.sameState(merged, cloudMap));

                plan = { localMap, baseMap, merged, needsPush };
            }));
            return plan;
        },

        // Layers any toggles clicked *while* the HTTP request was in flight right back on top
        async _commitMerge(plan) {
            let hasPendingLocalChanges = false;

            await this._queueTask(() => PostLock.withLock(async () => {
                const currentMap = this._readFreshLocalMap();
                const finalMap = RedditMerge.merge(currentMap, plan.merged, plan.localMap);

                const storageChanged = !RedditMerge.sameState(finalMap, currentMap);
                if (storageChanged) {
                    GM_setValue(CONFIG.STORAGE_KEYS.V2_DATA, JSON.stringify(RedditMerge.toPayload(finalMap)));
                }
                this._applyMapAndNotifyUI(finalMap);

                if (!RedditMerge.sameState(plan.baseMap, plan.merged)) {
                    this._writeBase(plan.merged);
                }

                hasPendingLocalChanges = !RedditMerge.sameState(finalMap, plan.merged);
                this._setDirty(hasPendingLocalChanges);
            }));

            if (hasPendingLocalChanges) {
                this._syncRerunRequested = true;
            }
        },

        _toggleField(id, field) {
            if (!id) return;
            const current = this.getState(id);
            const nextVal = !current[field];
            const nextC = field === 'c' ? nextVal : current.c;
            const nextD = field === 'd' ? nextVal : current.d;
            const now = Date.now();

            // 1. Optimistic immediate in-memory + DOM update (0ms UI latency)
            if (nextC || nextD) {
                this._map.set(id, { c: nextC, d: nextD, t: now });
            } else {
                this._map.delete(id);
            }

            document.dispatchEvent(new CustomEvent(`${CONFIG.UI_PREFIX}-sync`, {
                detail: { id, state: { c: nextC, d: nextD } }
            }));

            // 2. Atomic cross-tab locked write (modifies ONLY the toggled flag so another tab's
            //    edit to the sibling flag is preserved) + immediate coalesced cloud push
            this._queueTask(() => PostLock.withLock(async () => {
                const freshMap = this._readFreshLocalMap();
                const existing = freshMap.get(id) || { c: false, d: false };
                const updatedC = field === 'c' ? nextVal : Boolean(existing.c);
                const updatedD = field === 'd' ? nextVal : Boolean(existing.d);

                if (updatedC || updatedD) {
                    freshMap.set(id, { c: updatedC, d: updatedD, t: now });
                } else {
                    freshMap.delete(id); // Both false -> physically removed from JSON!
                }

                this._map = freshMap;
                GM_setValue(CONFIG.STORAGE_KEYS.V2_DATA, JSON.stringify(RedditMerge.toPayload(freshMap)));
                this._setDirty(true);
            })).then(() => {
                this._scheduleImmediatePush();
            });
        },

        toggleCollapsed(id) {
            this._toggleField(id, 'c');
        },

        toggleDownloaded(id) {
            this._toggleField(id, 'd');
        },

        getState(id) {
            const entry = this._map.get(id);
            return entry ? { c: Boolean(entry.c), d: Boolean(entry.d) } : { c: false, d: false };
        }
    };

    // =========================================================
    // DOM MANIPULATION & UI FUNCTIONS
    // =========================================================
    function collapsePost(post) {
        post.style.maxHeight = post.scrollHeight + 'px';
        post.classList.add(CONFIG.CLASSES.ANIMATING);
        post.classList.remove(CONFIG.CLASSES.HIDDEN_CONTENT);

        void post.offsetHeight; // Force reflow

        post.classList.add(CONFIG.CLASSES.COLLAPSED);
        post.style.maxHeight = `${CONFIG.COLLAPSED_HEIGHT}px`;

        clearTimeout(post.__xivAnimTimer);
        post.__xivAnimTimer = setTimeout(() => {
            if (post.classList.contains(CONFIG.CLASSES.COLLAPSED)) {
                post.classList.remove(CONFIG.CLASSES.ANIMATING);
                post.classList.add(CONFIG.CLASSES.HIDDEN_CONTENT);
            }
        }, CONFIG.ANIMATION_MS);
    }

    function expandPost(post) {
        post.classList.remove(CONFIG.CLASSES.HIDDEN_CONTENT);
        post.style.maxHeight = 'none';
        const targetHeight = post.scrollHeight;

        post.style.maxHeight = `${CONFIG.COLLAPSED_HEIGHT}px`;
        post.classList.add(CONFIG.CLASSES.ANIMATING);

        void post.offsetHeight; // Force reflow

        post.classList.remove(CONFIG.CLASSES.COLLAPSED);
        post.style.maxHeight = targetHeight + 'px';

        clearTimeout(post.__xivAnimTimer);
        post.__xivAnimTimer = setTimeout(() => {
            if (!post.classList.contains(CONFIG.CLASSES.COLLAPSED)) {
                post.classList.remove(CONFIG.CLASSES.ANIMATING);
                post.style.maxHeight = '';
            }
        }, CONFIG.ANIMATION_MS);
    }

    function createSVGIcon(pathData, className) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '16');
        svg.setAttribute('height', '16');
        svg.setAttribute('fill', 'currentColor');
        svg.classList.add(className);

        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', pathData);
        svg.appendChild(path);
        return svg;
    }

    function getAdjacentPost(postElement, direction) {
        let sibling = direction === 'next' ? postElement.nextElementSibling : postElement.previousElementSibling;
        while (sibling) {
            if (sibling.matches && sibling.matches(CONFIG.SELECTORS.POST)) return sibling;
            sibling = direction === 'next' ? sibling.nextElementSibling : sibling.previousElementSibling;
        }
        return null;
    }

    function updateGapState(post) {
        if (!post) return;
        const nextPost = getAdjacentPost(post, 'next');

        if (post.classList.contains(CONFIG.CLASSES.COLLAPSED)) {
            if (!nextPost || !nextPost.classList.contains(CONFIG.CLASSES.COLLAPSED)) {
                post.classList.add(CONFIG.CLASSES.LAST_COLLAPSED);
            } else {
                post.classList.remove(CONFIG.CLASSES.LAST_COLLAPSED);
            }
        } else {
            post.classList.remove(CONFIG.CLASSES.LAST_COLLAPSED);
        }
    }

    function getRelativeTime(date) {
        const diffInSeconds = Math.floor((new Date() - date) / 1000);
        if (diffInSeconds < 60) return 'just now';

        const diffInMinutes = Math.floor(diffInSeconds / 60);
        if (diffInMinutes < 60) return `${diffInMinutes} minute${diffInMinutes === 1 ? '' : 's'} ago`;

        const diffInHours = Math.floor(diffInMinutes / 60);
        if (diffInHours < 24) return `${diffInHours} hour${diffInHours === 1 ? '' : 's'} ago`;

        const diffInDays = Math.floor(diffInHours / 24);
        if (diffInDays < 30) return `${diffInDays} day${diffInDays === 1 ? '' : 's'} ago`;

        const diffInMonths = Math.floor(diffInDays / 30);
        if (diffInMonths < 12) return `${diffInMonths} month${diffInMonths === 1 ? '' : 's'} ago`;

        const diffInYears = Math.floor(diffInDays / 365);
        return `${diffInYears} year${diffInYears === 1 ? '' : 's'} ago`;
    }

    function createCollapsedTitle(postElement) {
        const parts = [];
        const titleAnchor = postElement.querySelector('a.title');
        parts.push(titleAnchor ? titleAnchor.textContent : 'Post');

        const subElem = postElement.querySelector('.subreddit');
        if (subElem) parts.push(subElem.textContent);

        const commentsElem = postElement.querySelector('.comments');
        if (commentsElem) parts.push(commentsElem.textContent);

        const timeElem = postElement.querySelector('time.live-timestamp, time');
        if (timeElem) {
            const dtString = timeElem.getAttribute('datetime');
            if (dtString) {
                try {
                    const dateObj = new Date(dtString);
                    if (!isNaN(dateObj.getTime())) {
                        parts.push(getRelativeTime(dateObj));
                    }
                } catch (error) {
                    console.warn('[Reddit Post Collapser] Date parsing failed.');
                }
            }
        }

        const combinedText = parts.join(' • ');
        const span = document.createElement('span');
        span.className = CONFIG.CLASSES.COLLAPSED_TITLE;
        span.textContent = combinedText;
        span.setAttribute('title', combinedText);

        return span;
    }

    function createToggleButton(postElement, postId, isInitiallyCollapsed) {
        const btn = document.createElement('button');
        btn.className = CONFIG.CLASSES.TOGGLE_BTN;
        btn.setAttribute('aria-label', 'Toggle Post Visibility');
        btn.setAttribute('title', isInitiallyCollapsed ? 'Expand Post' : 'Collapse Post');

        btn.appendChild(createSVGIcon(CONFIG.SVG.OPEN, CONFIG.CLASSES.ICON_OPEN));
        btn.appendChild(createSVGIcon(CONFIG.SVG.CLOSED, CONFIG.CLASSES.ICON_CLOSED));
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            Storage.toggleCollapsed(postId);
        });
        return btn;
    }

    function createDownloadButton(postElement, postId, isInitiallyDownloaded) {
        const btn = document.createElement('button');
        btn.className = CONFIG.CLASSES.DOWNLOAD_BTN;
        btn.setAttribute('aria-label', 'Toggle Download Status');
        btn.setAttribute('title', isInitiallyDownloaded ? 'Mark as Not Downloaded' : 'Mark as Downloaded');

        btn.appendChild(createSVGIcon(CONFIG.SVG.DOWNLOAD, CONFIG.CLASSES.ICON_DOWNLOAD));
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            Storage.toggleDownloaded(postId);
        });
        return btn;
    }

    const UI = {
        injectStyles() {
            const style = document.createElement('style');

            const sharedCSS = `
                .thing.${CONFIG.CLASSES.PROCESSED} {
                    border-left: 3px solid rgba(128, 128, 128, 0.4) !important;
                    padding-left: 6px !important;
                    transition: background-color 0.2s ease !important;
                }

                .thing.${CONFIG.CLASSES.DOWNLOADED} {
                    background-color: rgba(34, 197, 94, 0.08) !important;
                }

                .${CONFIG.CLASSES.ACTION_CONTAINER} {
                    float: left;
                    display: flex;
                    flex-direction: column;
                    gap: 4px;
                    margin: 8px 8px 8px 0;
                }

                .${CONFIG.CLASSES.TOGGLE_BTN}, .${CONFIG.CLASSES.DOWNLOAD_BTN} {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    width: 20px;
                    height: 20px;
                    background: transparent;
                    border: none;
                    cursor: pointer;
                    color: inherit;
                    opacity: 0.5;
                    border-radius: 4px;
                    transition: background-color 0.2s ease, outline 0.2s ease, opacity 0.2s ease, color 0.2s ease;
                    padding: 0;
                }

                .${CONFIG.CLASSES.TOGGLE_BTN}:hover, .${CONFIG.CLASSES.DOWNLOAD_BTN}:hover {
                    background: rgba(128, 128, 128, 0.2);
                    opacity: 0.9;
                }

                .${CONFIG.CLASSES.TOGGLE_BTN}:focus-visible, .${CONFIG.CLASSES.DOWNLOAD_BTN}:focus-visible {
                    outline: 2px solid rgba(128, 128, 128, 0.8);
                    outline-offset: 2px;
                    opacity: 1;
                }

                .thing.${CONFIG.CLASSES.DOWNLOADED} .${CONFIG.CLASSES.DOWNLOAD_BTN} {
                    color: #22c55e !important;
                    opacity: 1 !important;
                }
            `;

            const feedOnlyCSS = PAGE_MODE === 'feed' ? `
                .thing.${CONFIG.CLASSES.ANIMATING} {
                    transition: max-height ${CONFIG.ANIMATION_MS}ms cubic-bezier(0.4, 0, 0.2, 1), margin-bottom ${CONFIG.ANIMATION_MS}ms cubic-bezier(0.4, 0, 0.2, 1) !important;
                }

                .thing.${CONFIG.CLASSES.PROCESSED} {
                    position: relative !important;
                    overflow: hidden !important;
                }

                .thing.${CONFIG.CLASSES.COLLAPSED} .${CONFIG.CLASSES.DOWNLOAD_BTN} {
                    display: none !important;
                }

                .${CONFIG.CLASSES.TOGGLE_BTN} .${CONFIG.CLASSES.ICON_CLOSED} { display: none; }
                .thing.${CONFIG.CLASSES.COLLAPSED} .${CONFIG.CLASSES.TOGGLE_BTN} .${CONFIG.CLASSES.ICON_OPEN} { display: none; }
                .thing.${CONFIG.CLASSES.COLLAPSED} .${CONFIG.CLASSES.TOGGLE_BTN} .${CONFIG.CLASSES.ICON_CLOSED} { display: block; }

                .${CONFIG.CLASSES.COLLAPSED_TITLE} {
                    position: absolute;
                    left: 36px;
                    top: 0;
                    height: ${CONFIG.COLLAPSED_HEIGHT}px;
                    display: flex;
                    align-items: center;
                    opacity: 0;
                    pointer-events: none;
                    transition: opacity 0.2s ease;
                    font-size: x-small;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    right: 8px;
                }

                .thing.${CONFIG.CLASSES.COLLAPSED} .${CONFIG.CLASSES.COLLAPSED_TITLE} {
                    opacity: 0.8;
                    pointer-events: auto;
                }

                .thing > *:not(.${CONFIG.CLASSES.ACTION_CONTAINER}):not(.${CONFIG.CLASSES.COLLAPSED_TITLE}) {
                    transition: opacity 0.2s ease;
                }

                .thing.${CONFIG.CLASSES.COLLAPSED} > *:not(.${CONFIG.CLASSES.ACTION_CONTAINER}):not(.${CONFIG.CLASSES.COLLAPSED_TITLE}) {
                    opacity: 0 !important;
                    pointer-events: none !important;
                }

                .thing.${CONFIG.CLASSES.HIDDEN_CONTENT} > *:not(.${CONFIG.CLASSES.ACTION_CONTAINER}):not(.${CONFIG.CLASSES.COLLAPSED_TITLE}) {
                    display: none !important;
                }

                .thing.${CONFIG.CLASSES.COLLAPSED} {
                    min-height: ${CONFIG.COLLAPSED_HEIGHT}px !important;
                    background-color: transparent !important;
                }

                .thing.${CONFIG.CLASSES.LAST_COLLAPSED} {
                    margin-bottom: 8px !important;
                }
            ` : '';

            const toastCSS = `
                /* ----------------- TOAST STYLES ----------------- */
                .${CONFIG.UI_PREFIX}-toast {
                    position: fixed;
                    bottom: 2rem;
                    right: 2rem;
                    background: rgba(20, 20, 20, 0.95);
                    backdrop-filter: blur(10px);
                    border: 1px solid transparent;
                    border-left: 4px solid transparent;
                    color: #fff;
                    padding: 1rem 1.2rem;
                    border-radius: 0.6rem;
                    font-size: 0.9rem;
                    font-weight: 500;
                    box-shadow: 0 8px 16px rgba(0,0,0,0.5);
                    display: flex;
                    align-items: center;
                    gap: 1.5rem;
                    z-index: 999999;
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
                    animation: tmToastFadeIn 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
                    transition: background 0.2s;
                }
                .${CONFIG.UI_PREFIX}-toast.error {
                    border-color: #e57373;
                    border-left-color: #e57373;
                    cursor: pointer;
                }
                .${CONFIG.UI_PREFIX}-toast.success {
                    border-color: #4ade80;
                    border-left-color: #4ade80;
                    cursor: default;
                }
                .${CONFIG.UI_PREFIX}-toast.warning {
                    border-color: #facc15;
                    border-left-color: #facc15;
                    cursor: default;
                }
                .${CONFIG.UI_PREFIX}-toast.error:hover { background: rgba(40, 40, 40, 0.95); }
                .${CONFIG.UI_PREFIX}-toast button {
                    background: transparent; border: none; color: #aaa;
                    font-size: 1.2rem; cursor: pointer; padding: 0;
                    line-height: 1; transition: color 0.2s; outline: none;
                }
                .${CONFIG.UI_PREFIX}-toast button:hover { color: #fff; }
                @keyframes tmToastFadeIn {
                    from { opacity: 0; transform: translateX(20px) scale(0.95); }
                    to { opacity: 1; transform: translateX(0) scale(1); }
                }
                @keyframes tmToastFadeOut {
                    from { opacity: 1; transform: translateX(0) scale(1); }
                    to { opacity: 0; transform: translateX(20px) scale(0.95); }
                }
            `;

            style.textContent = sharedCSS + feedOnlyCSS + toastCSS;
            document.head.appendChild(style);

            // Cross-device & Cross-tab DOM UI Listener
            document.addEventListener(`${CONFIG.UI_PREFIX}-sync`, (e) => {
                const { id, state } = e.detail;
                const post = document.querySelector(`[data-fullname="${id}"]`);
                if (!post) return;

                if (PAGE_MODE === 'feed') {
                    const isCurrentlyCollapsed = post.classList.contains(CONFIG.CLASSES.COLLAPSED);
                    const toggleBtn = post.querySelector(`.${CONFIG.CLASSES.TOGGLE_BTN}`);
                    if (state.c && !isCurrentlyCollapsed) {
                        collapsePost(post);
                        if (toggleBtn) toggleBtn.setAttribute('title', 'Expand Post');
                    } else if (!state.c && isCurrentlyCollapsed) {
                        expandPost(post);
                        if (toggleBtn) toggleBtn.setAttribute('title', 'Collapse Post');
                    }
                }

                const dlBtn = post.querySelector(`.${CONFIG.CLASSES.DOWNLOAD_BTN}`);
                if (state.d) {
                    post.classList.add(CONFIG.CLASSES.DOWNLOADED);
                    if (dlBtn) dlBtn.setAttribute('title', 'Mark as Not Downloaded');
                } else {
                    post.classList.remove(CONFIG.CLASSES.DOWNLOADED);
                    if (dlBtn) dlBtn.setAttribute('title', 'Mark as Downloaded');
                }

                if (PAGE_MODE === 'feed') {
                    updateGapState(post);
                    updateGapState(getAdjacentPost(post, 'prev'));
                }
            });
        },

        showAuthToast(message, type = 'error') {
            this.removeAuthToast(null, true);
            const toast = document.createElement('div');
            toast.id = `${CONFIG.UI_PREFIX}-auth-toast`;
            toast.className = `${CONFIG.UI_PREFIX}-toast ${type}`;

            const text = document.createElement('span');
            text.textContent = message;
            toast.appendChild(text);

            if (type === 'error' || type === 'warning') {
                const closeBtn = document.createElement('button');
                closeBtn.innerHTML = '✕';
                closeBtn.title = "Dismiss";
                closeBtn.onclick = (e) => {
                    e.stopPropagation();
                    this.removeAuthToast(toast);
                };
                toast.appendChild(closeBtn);
            }

            if (type === 'error') {
                toast.onclick = () => CloudAPI.promptForToken();
            } else if (type === 'success') {
                setTimeout(() => this.removeAuthToast(toast), 3000);
            } else if (type === 'warning') {
                setTimeout(() => this.removeAuthToast(toast), 6000);
            }
            document.body.appendChild(toast);
        },

        removeAuthToast(specificToast = null, immediate = false) {
            const toast = specificToast || document.getElementById(`${CONFIG.UI_PREFIX}-auth-toast`);
            if (toast) {
                if (immediate) {
                    toast.remove();
                    return;
                }
                toast.style.animation = 'tmToastFadeOut 0.3s forwards';
                setTimeout(() => { if (toast.parentNode) toast.remove(); }, 300);
            }
        }
    };

    // =========================================================
    // POST FILTERING & DOM SCOPING UTILITIES
    // =========================================================
    function findFirstMatch(selectors) {
        for (const selector of selectors) {
            const match = document.querySelector(selector);
            if (match) return match;
        }
        return null;
    }

    function isInsideSidebar(element) {
        return Boolean(element && element.closest && element.closest(CONFIG.SELECTORS.SIDEBAR));
    }

    function processPosts(root = document) {
        try {
            const posts = [];
            if (root.matches && root.matches(CONFIG.SELECTORS.POST) && !root.classList.contains(CONFIG.CLASSES.PROCESSED)) {
                posts.push(root);
            }

            if (root.querySelectorAll) {
                const children = root.querySelectorAll(`${CONFIG.SELECTORS.POST}:not(.${CONFIG.CLASSES.PROCESSED})`);
                posts.push(...children);
            }

            const validPosts = posts.filter(post => !isInsideSidebar(post));
            if (!validPosts.length) return;

            requestAnimationFrame(() => {
                validPosts.forEach(post => {
                    if (post.querySelector(`.${CONFIG.CLASSES.DOWNLOAD_BTN}`)) {
                        post.classList.add(CONFIG.CLASSES.PROCESSED);
                        return;
                    }
                    post.classList.add(CONFIG.CLASSES.PROCESSED);

                    const postId = post.getAttribute('data-fullname');
                    const state = Storage.getState(postId);

                    if (state.d) {
                        post.classList.add(CONFIG.CLASSES.DOWNLOADED);
                    }

                    const actionContainer = document.createElement('div');
                    actionContainer.className = CONFIG.CLASSES.ACTION_CONTAINER;

                    const dlBtn = createDownloadButton(post, postId, state.d);
                    actionContainer.appendChild(dlBtn);

                    if (PAGE_MODE === 'feed') {
                        const btn = createToggleButton(post, postId, state.c);
                        const collapsedTitle = createCollapsedTitle(post);

                        actionContainer.insertBefore(btn, dlBtn);

                        const rankElem = post.querySelector('.rank');
                        if (rankElem) {
                            post.insertBefore(actionContainer, rankElem);
                            post.insertBefore(collapsedTitle, rankElem);
                        } else if (post.firstChild) {
                            post.insertBefore(actionContainer, post.firstChild);
                            post.insertBefore(collapsedTitle, actionContainer.nextSibling);
                        } else {
                            post.appendChild(actionContainer);
                            post.appendChild(collapsedTitle);
                        }

                        if (state.c) {
                            post.classList.add(CONFIG.CLASSES.COLLAPSED);
                            post.classList.add(CONFIG.CLASSES.HIDDEN_CONTENT);
                            post.style.maxHeight = `${CONFIG.COLLAPSED_HEIGHT}px`;
                        }

                        updateGapState(post);
                    } else {
                        if (post.firstChild) {
                            post.insertBefore(actionContainer, post.firstChild);
                        } else {
                            post.appendChild(actionContainer);
                        }
                    }
                });
            });
        } catch (error) {
            console.error('[Reddit Post Collapser] Error processing posts:', error);
        }
    }

    function scheduleProcessing(root = document) {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            processPosts(root);
        }, CONFIG.OBSERVER_DEBOUNCE_MS);
    }

    // =========================================================
    // DOM OBSERVER & APP LIFECYCLE
    // =========================================================
    const App = {
        observer: null,

        start() {
            this.bindEvents();
            this.startScanner();
        },

        bindEvents() {
            // Pull fresh remote changes immediately on window focus as well as tab visibility
            window.addEventListener('focus', () => {
                Storage.fetchCloudBackground(false, true).catch(() => {});
            });

            setInterval(() => {
                if (document.visibilityState === 'visible') {
                    Storage.fetchCloudBackground(false, false).catch(() => {});
                }
            }, CONFIG.CLOUD_POLL_INTERVAL_MS);

            window.addEventListener('neverEndingLoad', () => {
                scheduleProcessing(document);
            }, { passive: true });
        },

        startScanner() {
            processPosts();

            const observerTarget = PAGE_MODE === 'comments'
                ? (findFirstMatch(CONFIG.SELECTORS.COMMENTS_CONTAINER) || document.body)
                : document.body;

            if (!observerTarget) {
                console.warn('[Reddit Post Collapser][Observer] Could not find a container to observe. Post tracking will not work on this page.');
                return;
            }

            this.observer = new MutationObserver((mutations) => {
                const nodesToProcess = new Set();
                for (const mutation of mutations) {
                    for (const node of mutation.addedNodes) {
                        if (node.nodeType !== Node.ELEMENT_NODE || isInsideSidebar(node)) continue;
                        if (
                            node.classList.contains('thing') ||
                            node.classList.contains('sitetable') ||
                            (node.id && node.id.startsWith('siteTable'))
                        ) {
                            nodesToProcess.add(node);
                        }
                    }
                }
                if (nodesToProcess.size > 0) {
                    clearTimeout(debounceTimer);
                    debounceTimer = setTimeout(() => {
                        nodesToProcess.forEach(n => processPosts(n));
                    }, CONFIG.OBSERVER_DEBOUNCE_MS);
                }
            });
            this.observer.observe(observerTarget, { childList: true, subtree: true });
        }
    };

    // =========================================================
    // BOOTSTRAP
    // =========================================================
    if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('Update GitHub Token', () => {
            CloudAPI.promptForToken();
        });
    }

    function init() {
        try {
            UI.injectStyles();
            Storage.init().then(() => App.start());
        } catch (error) {
            console.error('[Reddit Post Collapser] Fatal initialization error:', error);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();
