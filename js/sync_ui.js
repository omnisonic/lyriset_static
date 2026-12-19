// sync_ui.js — the Sync modal and the cloud icon in the navbar.

import {
    signIn, signOut, syncNow, getStatus, startAutoSync, SYNC_STATUS_EVENT, SONGS_APPLIED_EVENT,
} from './sync.js';
import { readSong } from './song_store.js';

const ICONS = {
    idle: 'bi-cloud',
    syncing: 'bi-cloud-arrow-up',
    ok: 'bi-cloud-check',
    offline: 'bi-cloud-slash',
    error: 'bi-exclamation-triangle',
    'signed-out': 'bi-cloud',
};

const $ = id => document.getElementById(id);

function setMessage(text, isError = false) {
    const el = $('syncMessage');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('sync-error', !!isError);
}

function setIcon(state) {
    const icon = $('syncNavIcon');
    if (!icon) return;
    Object.values(ICONS).forEach(c => icon.classList.remove(c));
    icon.classList.add(ICONS[state] || ICONS.idle);
    icon.classList.toggle('sync-busy', state === 'syncing');
}

function describeLastSync(ts) {
    if (!ts) return 'Not synced yet.';
    return `Last synced ${new Date(ts).toLocaleString()}.`;
}

function render() {
    const status = getStatus();
    $('syncSignedOut').hidden = status.signedIn;
    $('syncSignedIn').hidden = !status.signedIn;
    if (!status.signedIn) return;

    $('syncUser').textContent = status.username;
    $('syncLastSync').textContent = describeLastSync(status.lastSyncAt);
    const bits = [];
    if (status.pending) bits.push(`${status.pending} change${status.pending === 1 ? '' : 's'} waiting to upload.`);
    if (status.rejected) bits.push(`${status.rejected} song${status.rejected === 1 ? '' : 's'} couldn't be synced.`);
    $('syncPending').textContent = bits.join(' ');
}

function summarize(result) {
    if (!result || result.status !== 'ok') return '';
    const parts = [];
    if (result.added) parts.push(`${result.added} added`);
    if (result.updated) parts.push(`${result.updated} updated`);
    if (result.removed) parts.push(`${result.removed} removed`);
    if (result.pushed) parts.push(`${result.pushed} uploaded`);
    let text = parts.length ? `Synced: ${parts.join(', ')}.` : 'Everything is up to date.';
    if (result.conflicts) {
        text += ` ${result.conflicts} song${result.conflicts === 1 ? ' was' : 's were'} edited in two places; both versions are kept (look for "conflicted copy").`;
    }
    return text;
}

// After sync changes songs, bring the list and the song on screen up to date
function refreshAfterApply(titles) {
    if (typeof window.updateSongDropdown === 'function') {
        window.updateSongDropdown(window.currentSetNumber, true);
    }
    const shown = $('songTitle') && $('songTitle').textContent;
    if (!shown || shown === 'Select a Song' || typeof window.displayLyrics !== 'function') return;
    const song = readSong(shown);
    if (!song) {
        window.displayLyrics('Select a Song', '', '');
    } else if (titles.includes(shown) && typeof window.autoFitLyrics === 'function') {
        window.autoFitLyrics(shown, song.artist, song.lyrics);
    }
}

async function handleSignIn(event) {
    event.preventDefault();
    const username = $('syncUsername').value.trim();
    const password = $('syncPassword').value;
    const button = $('syncLoginButton');
    button.disabled = true;
    setMessage('Signing in…');
    try {
        let result = await signIn(username, password);
        if (result.status === 'account-mismatch') {
            const ok = confirm(
                `This device holds songs from the account "${result.previous}".\n\n` +
                `Signing in as "${result.account}" replaces them on this device. ` +
                `Songs already synced to "${result.previous}" stay safe in that account, ` +
                `but anything never synced is lost. Export a backup first if you're unsure.\n\n` +
                `Replace this device's songs?`
            );
            if (!ok) {
                setMessage('Cancelled. Nothing was changed.');
                return;
            }
            result = await signIn(username, password, { replaceLocal: true });
        }
        if (result.status === 'signed-in') {
            $('syncPassword').value = '';
            render();
            setMessage(summarize(result.sync) || 'Signed in.');
        } else if (result.status === 'offline') {
            setMessage("Can't reach the sync server. Check your connection and try again.", true);
        } else {
            setMessage(result.message || 'Could not sign in.', true);
        }
    } finally {
        button.disabled = false;
    }
}

async function handleSyncNow() {
    const button = $('syncNowButton');
    button.disabled = true;
    setMessage('Syncing…');
    try {
        const result = await syncNow();
        render();
        if (result.status === 'ok') setMessage(summarize(result));
        else if (result.status === 'offline') setMessage("Offline. Your changes are saved and will sync when you reconnect.", true);
        else if (result.status === 'paused') setMessage('Finish editing the song first, then sync.', true);
        else if (result.status === 'signed-out') { render(); setMessage('Your login expired. Please sign in again.', true); }
        else if (result.status === 'error') setMessage(result.message || 'Sync failed.', true);
    } finally {
        button.disabled = false;
    }
}

async function handleSignOut() {
    await signOut();
    render();
    setMessage('Signed out. Your songs are still on this device.');
}

function init() {
    if (!$('syncModal')) return;

    $('syncLoginForm').addEventListener('submit', handleSignIn);
    $('syncNowButton').addEventListener('click', handleSyncNow);
    $('syncSignOutButton').addEventListener('click', handleSignOut);
    $('syncModal').addEventListener('show.bs.modal', () => { setMessage(''); render(); });

    window.addEventListener(SYNC_STATUS_EVENT, e => {
        const { state, message } = e.detail;
        setIcon(state);
        if (state === 'signed-out' && message) setMessage(message, true);
        if (state === 'ok' || state === 'offline' || state === 'error') render();
    });
    window.addEventListener(SONGS_APPLIED_EVENT, e => refreshAfterApply(e.detail.titles));

    setIcon(getStatus().signedIn ? 'ok' : 'idle');

    // Start once the default songs have been handled, so sync never races seeding
    const ready = typeof window.loadDefaultSongs === 'function'
        ? window.loadDefaultSongs() : Promise.resolve();
    Promise.resolve(ready).finally(startAutoSync);
}

// Wait for DOMContentLoaded (the main app's own startup listener is registered
// first, so it runs first and the default-songs load is already under way).
if (document.readyState === 'complete') {
    init();
} else {
    document.addEventListener('DOMContentLoaded', init);
}
