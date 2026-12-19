// song_store.js — the one place that writes songs to localStorage.
//
// Every change to a song goes through here, so sync can rely on two things:
//   - each song has a stable `id` and an `updatedAt` time (ms), and
//   - deleting a song leaves a tombstone ({ id: { title, deletedAt } }), so
//     other devices learn the song was deleted instead of bringing it back.
//
// Songs are still stored one per key, under their title. Reads can use
// localStorage directly (see getSongsInSet in reorder_songs.js); writes and
// deletes must come through this module.

import { newSongId } from './song_ids.js';

export const TOMBSTONES_KEY = 'deleted-songs';
export const DEFAULT_SONGS_URL = '../data/lyrics_data_2026-01-05.lyriset';
export const SONGS_CHANGED_EVENT = 'lyriset:songs-changed';

const RESERVED_KEYS = new Set([
    'lastViewedSong', 'theme-preference', 'set-names', 'defaults-seeded', TOMBSTONES_KEY
]);
// 'sync-' holds the sign-in token and sync bookkeeping: never songs, never exported
const RESERVED_PREFIXES = ['lyrics-font-size', 'metronome-bpm-', 'lyrics-layout-', 'sync-'];

export function isReservedKey(key) {
    if (!key) return true;
    if (RESERVED_KEYS.has(key)) return true;
    return RESERVED_PREFIXES.some(prefix => key.startsWith(prefix));
}

// Lets other modules (sync) know a song was saved or deleted.
function notifyChanged() {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new Event(SONGS_CHANGED_EVENT));
    }
}

// Every stored song in every set, as { title, ...songFields }.
export function listSongs() {
    const songs = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (isReservedKey(key)) continue;
        const data = readSong(key);
        if (data) songs.push({ title: key, ...data });
    }
    return songs;
}

// The stored song under `title`, or null if there is none (or it is not a song).
export function readSong(title) {
    if (isReservedKey(title)) return null;
    try {
        const data = JSON.parse(localStorage.getItem(title));
        return data && typeof data.lyrics === 'string' ? data : null;
    } catch (e) {
        return null;
    }
}

// { [songId]: { title, deletedAt } } for songs deleted on this device.
export function getTombstones() {
    try {
        const parsed = JSON.parse(localStorage.getItem(TOMBSTONES_KEY));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (e) {
        return {};
    }
}

function writeTombstones(tombstones) {
    if (Object.keys(tombstones).length === 0) {
        localStorage.removeItem(TOMBSTONES_KEY);
    } else {
        localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(tombstones));
    }
}

function addTombstone(id, title, deletedAt = Date.now()) {
    const tombstones = getTombstones();
    tombstones[id] = { title, deletedAt };
    writeTombstones(tombstones);
}

// A change made here must count as newer than the version it started from,
// even if this device's clock runs behind the one that wrote that version
// (or the edit lands in the same millisecond). Otherwise sync would treat
// the edit or delete as older than what the server already has.
function newerThan(previousTime) {
    return Math.max(Date.now(), (Number(previousTime) || 0) + 1);
}

// Saves a song under `title`. Assigns an id if it has none and stamps
// `updatedAt` unless touch is false (used for default songs, which are not
// the user's own changes). Saving a song revives it if it was deleted, and
// if it replaces a different song stored under the same title, that song is
// recorded as deleted. Returns the saved object.
export function saveSong(title, data, { touch = true } = {}) {
    const out = { ...data };
    if (!out.id) out.id = newSongId();

    const previous = readSong(title);
    if (touch) {
        const sameSong = previous && previous.id === out.id;
        out.updatedAt = newerThan(Math.max(Number(data.updatedAt) || 0, sameSong ? Number(previous.updatedAt) || 0 : 0));
    }

    if (previous && previous.id && previous.id !== out.id) {
        addTombstone(previous.id, title);
    }

    localStorage.setItem(title, JSON.stringify(out));

    const tombstones = getTombstones();
    if (tombstones[out.id]) {
        delete tombstones[out.id];
        writeTombstones(tombstones);
    }
    notifyChanged();
    return out;
}

// Deletes a song and records the deletion. Returns true if a song was removed.
export function deleteSong(title) {
    const song = readSong(title);
    if (!song) return false;
    localStorage.removeItem(title);
    if (song.id) addTombstone(song.id, title, newerThan(song.updatedAt));
    notifyChanged();
    return true;
}

// Removes the old entry of a song that is being renamed. This is not a
// deletion: the song lives on under its new title with the same id.
export function forgetTitle(title) {
    if (isReservedKey(title)) return;
    localStorage.removeItem(title);
}

// Gives every song an id, and replaces an id that is already used by
// another song (e.g. after importing a file twice under different titles).
// Safe to run on every load: songs that already have a unique id are not
// rewritten. Returns the number of songs that were changed.
export function ensureSongIds() {
    const seen = new Set();
    const updates = [];

    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (isReservedKey(key)) continue;
        let data;
        try {
            data = JSON.parse(localStorage.getItem(key));
        } catch (e) {
            continue;
        }
        if (!data || typeof data.lyrics !== 'string') continue;

        if (typeof data.id === 'string' && data.id && !seen.has(data.id)) {
            seen.add(data.id);
        } else {
            updates.push({ key, data });
        }
    }

    // Write after scanning so localStorage isn't modified while iterating it
    updates.forEach(({ key, data }) => {
        let id;
        do { id = newSongId(); } while (seen.has(id));
        seen.add(id);
        data.id = id;
        localStorage.setItem(key, JSON.stringify(data));
    });

    return updates.length;
}

if (typeof window !== 'undefined') {
    window.ensureSongIds = ensureSongIds;
}
