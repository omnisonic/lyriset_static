// Stable song IDs.
//
// Songs are still stored under their title (the localStorage key), but each
// song object also carries an `id` that never changes, even when the song is
// renamed, edited, reordered or moved between sets. Sync needs this: with
// only the title as identity, a rename looks like "delete one song, create
// another".

import { isReservedKey } from './reorder_songs.js';

export function newSongId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    // Fallback for contexts without randomUUID (RFC 4122 version 4)
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
    window.newSongId = newSongId;
    window.ensureSongIds = ensureSongIds;
}
