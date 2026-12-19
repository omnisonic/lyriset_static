// sync.js — keeps this device's songs in step with the user's account.
//
// localStorage stays the working copy, so the app works offline. After you
// sign in, changed songs are pushed to the server and new/changed songs are
// pulled down. The protocol is documented in lyriset_api/SYNC.md.
//
// Local bookkeeping lives under 'sync-*' keys, which are never exported:
//   sync-token     bearer token for this device
//   sync-username  who is signed in
//   sync-account   whose songs are stored on this device (survives sign-out)
//   sync-state     { cursor, pushed: {id: updatedAt}, lastSyncAt, rejected }

import {
    listSongs, saveSong, forgetTitle, getTombstones, DEFAULT_SONGS_URL, SONGS_CHANGED_EVENT,
    TOMBSTONES_KEY
} from './song_store.js';

const TOKEN_KEY = 'sync-token';
const USERNAME_KEY = 'sync-username';
const ACCOUNT_KEY = 'sync-account';
const STATE_KEY = 'sync-state';

const BATCH_SIZE = 200;      // the server accepts at most this many songs per request
const MAX_ROUNDS = 50;       // safety net against a loop that never drains
const REQUEST_TIMEOUT_MS = 20000;
const AUTO_SYNC_DELAY_MS = 2500;

export const SYNC_STATUS_EVENT = 'lyriset:sync-status';
export const SONGS_APPLIED_EVENT = 'lyriset:songs-applied';

// ---------------------------------------------------------------------------
// Config and local state
// ---------------------------------------------------------------------------

export function getApiBase() {
    const override = localStorage.getItem('sync-api-url');
    if (override) return override.replace(/\/+$/, '');
    const host = typeof location !== 'undefined' ? location.hostname : '';
    if (host === 'localhost' || host === '127.0.0.1') return 'http://localhost:8001';
    return 'https://api.lyriset.com';
}

export function isSignedIn() {
    return !!localStorage.getItem(TOKEN_KEY);
}

export function getUsername() {
    return localStorage.getItem(USERNAME_KEY) || '';
}

// Whose songs are on this device (kept after signing out)
export function getAccount() {
    return localStorage.getItem(ACCOUNT_KEY) || '';
}

function emptyState() {
    return { cursor: null, pushed: {}, lastSyncAt: null, rejected: {} };
}

export function loadState() {
    try {
        const parsed = JSON.parse(localStorage.getItem(STATE_KEY));
        if (parsed && typeof parsed === 'object') return { ...emptyState(), ...parsed };
    } catch (e) {
        // fall through
    }
    return emptyState();
}

function saveState(state) {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
}

function emit(name, detail) {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent(name, { detail }));
    }
}

function setStatus(state, message = '') {
    emit(SYNC_STATUS_EVENT, { state, message });
}

// ---------------------------------------------------------------------------
// Default songs: a song that still matches its default and was never edited
// is "untouched". Those stay local and are never uploaded.
// ---------------------------------------------------------------------------

let defaultsCache = null;

async function loadDefaults() {
    if (defaultsCache) return defaultsCache;
    const res = await fetch(DEFAULT_SONGS_URL);
    if (!res.ok) throw new Error(`could not load default songs (${res.status})`);
    defaultsCache = JSON.parse(await res.text());
    return defaultsCache;
}

export function isUntouchedDefault(song, defaults) {
    if (song.updatedAt) return false;
    const d = defaults && defaults[song.title];
    return !!d && typeof d.lyrics === 'string' &&
        d.lyrics === song.lyrics && (d.artist || '') === (song.artist || '');
}

// Songs from before timestamps existed (and not defaults) are the user's own:
// give them a time so they get uploaded. Returns how many were stamped.
async function stampUntimedSongs() {
    const untimed = listSongs().filter(s => !s.updatedAt);
    if (untimed.length === 0) return 0;
    const defaults = await loadDefaults();
    let stamped = 0;
    untimed.forEach(song => {
        if (isUntouchedDefault(song, defaults)) return;
        const { title, ...data } = song;
        saveSong(title, data);
        stamped++;
    });
    return stamped;
}

// ---------------------------------------------------------------------------
// What to push
// ---------------------------------------------------------------------------

function toChange(song) {
    return {
        id: song.id,
        title: song.title,
        artist: song.artist || '',
        lyrics: song.lyrics,
        set: song.set || 1,
        order: Number.isFinite(song.order) ? song.order : null,
        updatedAt: song.updatedAt,
    };
}

// Songs and deletions the server hasn't seen yet.
export function collectPending(state) {
    const pending = [];
    listSongs().forEach(song => {
        if (song.updatedAt && song.updatedAt > (state.pushed[song.id] ?? -1)) {
            pending.push(toChange(song));
        }
    });
    Object.entries(getTombstones()).forEach(([id, t]) => {
        if (t.deletedAt > (state.pushed[id] ?? -1)) {
            pending.push({ id, deleted: true, title: t.title || '', updatedAt: t.deletedAt });
        }
    });
    return pending;
}

// ---------------------------------------------------------------------------
// What to do with songs pulled from the server
// ---------------------------------------------------------------------------

// Merges songs from the server into localStorage. Never loses a song: when
// the same title holds different songs, both are kept and the older one is
// renamed "<title> (conflicted copy)". Returns what happened.
export function applyPulled(pulled, state, defaults) {
    const index = {
        byId: new Map(),
        byTitle: new Map(),
    };
    listSongs().forEach(s => { index.byTitle.set(s.title, s); index.byId.set(s.id, s.title); });

    const touched = new Set();
    const result = { added: 0, updated: 0, removed: 0, conflicts: 0, titles: touched };

    const put = (title, data) => {
        saveSong(title, data, { touch: false });
        index.byTitle.set(title, { title, ...data });
        index.byId.set(data.id, title);
        touched.add(title);
    };
    const drop = title => {
        const s = index.byTitle.get(title);
        forgetTitle(title);
        index.byTitle.delete(title);
        if (s) index.byId.delete(s.id);
        touched.add(title);
    };
    const uniqueTitle = base => {
        if (!index.byTitle.has(base)) return base;
        for (let n = 2; ; n++) {
            if (!index.byTitle.has(`${base} ${n}`)) return `${base} ${n}`;
        }
    };

    for (const p of pulled) {
        const localTitle = index.byId.get(p.id);
        const local = localTitle !== undefined ? index.byTitle.get(localTitle) : undefined;

        // --- deletion from another device
        if (p.deleted) {
            if (local) {
                if ((local.updatedAt || 0) > p.updatedAt) continue;   // edited since: keep, it will be pushed back
                drop(localTitle);
                result.removed++;
            } else {
                // Another device's copy of a default has a different id; match by title
                const byTitle = p.title && index.byTitle.get(p.title);
                if (byTitle && isUntouchedDefault(byTitle, defaults)) {
                    drop(p.title);
                    result.removed++;
                }
            }
            state.pushed[p.id] = p.updatedAt;
            continue;
        }

        const data = { id: p.id, artist: p.artist || '', lyrics: p.lyrics, set: p.set || 1, updatedAt: p.updatedAt };
        if (Number.isFinite(p.order)) data.order = p.order;

        // --- same song already here
        if (local) {
            if (p.updatedAt > (local.updatedAt || 0)) {
                const clash = p.title !== localTitle ? index.byTitle.get(p.title) : null;
                if (clash && clash.id !== p.id) {
                    // renamed onto a title another song holds: keep both
                    const copy = uniqueTitle(`${p.title} (conflicted copy)`);
                    const { title: _t, ...clashData } = clash;
                    drop(p.title);
                    saveSong(copy, clashData);
                    index.byTitle.set(copy, { title: copy, ...clashData });
                    index.byId.set(clashData.id, copy);
                    touched.add(copy);
                    result.conflicts++;
                }
                if (p.title !== localTitle) drop(localTitle);
                put(p.title, data);
                result.updated++;
                state.pushed[p.id] = p.updatedAt;
            } else if (p.updatedAt === (local.updatedAt || 0)) {
                state.pushed[p.id] = p.updatedAt;   // already in step (our own echo)
            }
            // local newer: leave it; it is still pending and will be pushed
            continue;
        }

        // --- a song we haven't seen
        const other = index.byTitle.get(p.title);
        if (!other) {
            put(p.title, data);
            result.added++;
        } else if (isUntouchedDefault(other, defaults)) {
            drop(p.title);                       // the account's version replaces the stock default
            put(p.title, data);
            result.added++;
        } else if ((other.artist || '') === data.artist && other.lyrics === data.lyrics) {
            put(p.title, data);                  // same song made on two devices: link them
            result.updated++;
        } else if ((other.updatedAt || 0) >= p.updatedAt) {
            const copy = uniqueTitle(`${p.title} (conflicted copy)`);
            put(copy, data);                     // local is newer: it keeps the title
            result.conflicts++;
            result.added++;
        } else {
            const copy = uniqueTitle(`${p.title} (conflicted copy)`);
            const { title: _t, ...otherData } = other;
            forgetTitle(p.title);                // the account's is newer: it takes the title
            index.byTitle.delete(p.title);
            saveSong(copy, otherData);
            index.byTitle.set(copy, { title: copy, ...otherData });
            index.byId.set(otherData.id, copy);
            touched.add(copy);
            put(p.title, data);
            result.conflicts++;
            result.added++;
        }
        state.pushed[p.id] = p.updatedAt;
    }
    return result;
}

// ---------------------------------------------------------------------------
// Talking to the server
// ---------------------------------------------------------------------------

async function apiPost(path, body, token) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(getApiBase() + path, {
            method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal,
        });
        let json = null;
        try { json = await res.json(); } catch (e) { /* no body */ }
        return { ok: res.ok, status: res.status, json };
    } finally {
        clearTimeout(timer);
    }
}

let running = false;
let queued = false;
let suppress = false;     // true while sync itself writes songs

function isEditingNow() {
    return typeof window !== 'undefined' && typeof window.isEditingSong === 'function' && window.isEditingSong();
}

// Pushes pending changes and pulls new ones. Safe to call at any time.
// Resolves to { status: 'ok' | 'offline' | 'signed-out' | 'busy' | 'paused' | 'error', ... }
export async function syncNow() {
    if (!isSignedIn()) return { status: 'signed-out' };
    if (running) { queued = true; return { status: 'busy' }; }
    if (isEditingNow()) return { status: 'paused' };

    running = true;
    setStatus('syncing');
    const summary = { pushed: 0, added: 0, updated: 0, removed: 0, conflicts: 0 };
    try {
        const state = loadState();
        const token = localStorage.getItem(TOKEN_KEY);

        suppress = true;
        try { await stampUntimedSongs(); } finally { suppress = false; }

        let defaults = null;
        for (let round = 0; round < MAX_ROUNDS; round++) {
            const pendingBefore = collectPending(state);
            const batch = pendingBefore.slice(0, BATCH_SIZE);
            const sent = new Map(batch.map(c => [c.id, c.updatedAt]));

            const res = await apiPost('/api/sync', { cursor: state.cursor, changes: batch }, token);
            if (res.status === 401) {
                localStorage.removeItem(TOKEN_KEY);
                setStatus('signed-out', 'Your login expired. Sign in again to keep syncing.');
                return { status: 'signed-out', reason: 'expired' };
            }
            if (!res.ok || !res.json) {
                const message = (res.json && res.json.error) || `server error (${res.status})`;
                setStatus('error', message);
                return { status: 'error', message };
            }

            (res.json.results || []).forEach(r => {
                if (!sent.has(r.id)) return;
                // applied, unchanged and stale all mean the server has settled this song
                state.pushed[r.id] = sent.get(r.id);
                if (r.status === 'rejected') state.rejected[r.id] = r.reason || 'rejected';
                else delete state.rejected[r.id];
            });
            summary.pushed += sent.size;

            if (!defaults && (res.json.songs || []).length > 0) {
                try { defaults = await loadDefaults(); } catch (e) { defaults = {}; }
            }
            suppress = true;
            let applied;
            try {
                applied = applyPulled(res.json.songs || [], state, defaults);
            } finally {
                suppress = false;
            }
            summary.added += applied.added;
            summary.updated += applied.updated;
            summary.removed += applied.removed;
            summary.conflicts += applied.conflicts;
            if (applied.titles.size > 0) emit(SONGS_APPLIED_EVENT, { titles: [...applied.titles] });

            state.cursor = res.json.cursor;
            state.lastSyncAt = Date.now();
            saveState(state);

            // Done, or the server isn't acknowledging what we send: don't hammer it
            if (collectPending(state).length === 0 || collectPending(state).length >= pendingBefore.length) break;
        }
        setStatus('ok');
        return { status: 'ok', ...summary };
    } catch (error) {
        // fetch rejects when offline, the server is down, or the request timed out
        setStatus('offline', 'Offline. Changes will sync when you reconnect.');
        return { status: 'offline', message: String(error && error.message || error) };
    } finally {
        running = false;
        if (queued) {
            queued = false;
            setTimeout(syncNow, 0);
        }
    }
}

// ---------------------------------------------------------------------------
// Sign in / out
// ---------------------------------------------------------------------------

// Removes every song, deletion record and sync bookkeeping from this device
// (settings like the theme stay). Used when a different account signs in.
export function wipeLocalSongs() {
    listSongs().forEach(song => localStorage.removeItem(song.title));
    [TOMBSTONES_KEY, STATE_KEY, ACCOUNT_KEY].forEach(key => localStorage.removeItem(key));
}

// Signs in and runs a first sync. If this device holds another account's
// songs it stops with { status: 'account-mismatch', previous } and changes
// nothing; call again with { replaceLocal: true } once the user agrees.
export async function signIn(username, password, { replaceLocal = false } = {}) {
    let res;
    try {
        res = await apiPost('/api/login', { username, password });
    } catch (error) {
        return { status: 'offline' };
    }
    if (res.status === 429) return { status: 'error', message: 'Too many attempts. Try again in a few minutes.' };
    if (!res.ok || !res.json || !res.json.token) {
        return { status: 'error', message: 'Wrong username or password.' };
    }

    const account = res.json.username;
    const previous = getAccount();
    if (previous && previous !== account && !replaceLocal) {
        // Don't keep this login: nothing about the device changes
        apiPost('/api/logout', {}, res.json.token).catch(() => {});
        return { status: 'account-mismatch', previous, account };
    }
    if (previous && previous !== account) wipeLocalSongs();

    localStorage.setItem(TOKEN_KEY, res.json.token);
    localStorage.setItem(USERNAME_KEY, account);
    localStorage.setItem(ACCOUNT_KEY, account);
    const synced = await syncNow();
    return { status: 'signed-in', account, sync: synced };
}

// Signs out of the server. Songs stay on the device.
export async function signOut() {
    const token = localStorage.getItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USERNAME_KEY);
    if (token) {
        try { await apiPost('/api/logout', {}, token); } catch (e) { /* offline: token expires server-side only when revoked, but it is gone from this device */ }
    }
    setStatus('signed-out');
}

export function getStatus() {
    const state = loadState();
    return {
        signedIn: isSignedIn(),
        username: getUsername(),
        account: getAccount(),
        lastSyncAt: state.lastSyncAt,
        pending: isSignedIn() ? collectPending(state).length : 0,
        rejected: Object.keys(state.rejected || {}).length,
    };
}

// ---------------------------------------------------------------------------
// Automatic syncing: after edits, on reconnect, and when the tab returns
// ---------------------------------------------------------------------------

let autoTimer = null;
let autoStarted = false;

function scheduleSync() {
    if (!isSignedIn()) return;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(syncNow, AUTO_SYNC_DELAY_MS);
}

export function startAutoSync() {
    if (autoStarted || typeof window === 'undefined') return;
    autoStarted = true;
    window.addEventListener(SONGS_CHANGED_EVENT, () => { if (!suppress) scheduleSync(); });
    window.addEventListener('online', () => syncNow());
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') syncNow();
    });
    if (isSignedIn()) syncNow();
}

if (typeof window !== 'undefined') {
    window.lyrisetSync = { syncNow, signIn, signOut, getStatus, startAutoSync };
}
