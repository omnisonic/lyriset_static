// Reorder songs within a set, and move songs between sets.
//
// Data model addition: each song object in localStorage gains an `order`
// field (dense per-set integer, 0-based). Songs without an `order` (not yet
// touched by this feature) fall back to alphabetical sorting, so existing
// sets keep behaving exactly as before until the user reorders/moves them.

const RESERVED_KEYS = new Set(['lastViewedSong', 'theme-preference', 'set-names', 'defaults-seeded']);
const RESERVED_PREFIXES = ['lyrics-font-size', 'metronome-bpm-', 'lyrics-layout-'];

export function isReservedKey(key) {
    if (!key) return true;
    if (RESERVED_KEYS.has(key)) return true;
    return RESERVED_PREFIXES.some(prefix => key.startsWith(prefix));
}

// Single source of truth for "songs in set N, in display order".
export function getSongsInSet(setNumber) {
    const songs = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (isReservedKey(key)) continue;
        try {
            const raw = localStorage.getItem(key);
            if (!raw) continue;
            const data = JSON.parse(raw);
            if (data && typeof data.lyrics === 'string' && data.set === setNumber) {
                songs.push({ title: key, ...data });
            }
        } catch (e) {
            // Skip malformed entries
        }
    }

    return songs.sort((a, b) => {
        const aOrder = Number.isFinite(a.order) ? a.order : Infinity;
        const bOrder = Number.isFinite(b.order) ? b.order : Infinity;
        if (aOrder !== bOrder) return aOrder - bOrder;
        return a.title.localeCompare(b.title);
    });
}

// Renumbers every song in orderedTitles to match its position (0..n-1).
// Songs whose stored `set` doesn't match setNumber are left untouched.
export function persistSetOrder(setNumber, orderedTitles) {
    orderedTitles.forEach((title, index) => {
        const raw = localStorage.getItem(title);
        if (!raw) return;
        try {
            const data = JSON.parse(raw);
            if (data.set !== setNumber) return;
            data.order = index;
            localStorage.setItem(title, JSON.stringify(data));
        } catch (e) {
            // Skip malformed entries
        }
    });
}

// Moves a song to a different set, appending it to the end of the
// destination set's order, and closes the gap left in the source set.
// Returns true if the move happened, false if it was a no-op.
export function moveSongToSet(title, destSet) {
    const raw = localStorage.getItem(title);
    if (!raw) return false;

    let data;
    try {
        data = JSON.parse(raw);
    } catch (e) {
        return false;
    }

    const sourceSet = data.set;
    if (sourceSet === destSet) return false;

    const destSongs = getSongsInSet(destSet);
    const maxOrder = destSongs.reduce(
        (max, s) => Math.max(max, Number.isFinite(s.order) ? s.order : -1),
        -1
    );

    data.set = destSet;
    data.order = maxOrder + 1;
    localStorage.setItem(title, JSON.stringify(data));

    if (Number.isFinite(sourceSet)) {
        const remaining = getSongsInSet(sourceSet).map(s => s.title);
        persistSetOrder(sourceSet, remaining);
    }

    return true;
}

// Deletes a song and closes the gap it leaves in its set's order.
// Returns true if a song was removed.
export function deleteSongByTitle(title) {
    if (isReservedKey(title)) return false;
    const raw = localStorage.getItem(title);
    if (!raw) return false;

    let sourceSet;
    try {
        sourceSet = JSON.parse(raw).set;
    } catch (e) {
        return false;
    }

    localStorage.removeItem(title);

    if (Number.isFinite(sourceSet)) {
        const remaining = getSongsInSet(sourceSet).map(s => s.title);
        persistSetOrder(sourceSet, remaining);
    }
    return true;
}

// Pure geometry helper for drag reordering: given the dragged pointer's Y
// position and the current sibling rects (DOMRect-like objects with top/
// height), returns the index the dragged row should move to.
export function computeInsertionIndex(pointerY, siblingRects, draggedIndex) {
    let newIndex = draggedIndex;
    siblingRects.forEach((rect, i) => {
        if (i === draggedIndex) return;
        const midY = rect.top + rect.height / 2;
        if (pointerY > midY && i > newIndex) newIndex = i;
        if (pointerY < midY && i < newIndex) newIndex = i;
    });
    return newIndex;
}

// ---------------------------------------------------------------------
// DOM wiring
// ---------------------------------------------------------------------

function getSetNamesLocal() {
    try {
        return JSON.parse(localStorage.getItem('set-names')) || {};
    } catch (e) {
        return {};
    }
}

function getSetNameLocal(setNumber) {
    const names = getSetNamesLocal();
    return names[setNumber] || `Set ${setNumber}`;
}

let currentModalSet = 1;
let dragState = null;

function renderManageSongsList(setNumber) {
    currentModalSet = setNumber;
    const list = document.getElementById('manageSongsList');
    if (!list) return;
    list.innerHTML = '';

    const songs = getSongsInSet(setNumber);
    songs.forEach(song => {
        const li = document.createElement('li');
        li.className = 'list-group-item manage-song-row';
        li.dataset.songTitle = song.title;

        const handle = document.createElement('span');
        handle.className = 'drag-handle';
        handle.tabIndex = 0;
        handle.setAttribute('role', 'button');
        handle.setAttribute('aria-label', 'Drag to reorder');
        handle.innerHTML = '<i class="bi bi-grip-vertical"></i>';

        const titleSpan = document.createElement('span');
        titleSpan.className = 'manage-song-title flex-grow-1';
        titleSpan.textContent = song.title + (song.artist ? ` — ${song.artist}` : '');

        const select = document.createElement('select');
        select.className = 'form-select form-select-sm move-to-set-select';
        select.setAttribute('aria-label', 'Move to set');
        select.style.width = 'auto';

        const placeholderOption = document.createElement('option');
        placeholderOption.value = '';
        placeholderOption.textContent = 'Move to…';
        select.appendChild(placeholderOption);

        for (let i = 1; i <= 10; i++) {
            if (i === setNumber) continue;
            const option = document.createElement('option');
            option.value = String(i);
            option.textContent = getSetNameLocal(i);
            select.appendChild(option);
        }

        select.addEventListener('change', function() {
            if (!select.value) return;
            const destSet = parseInt(select.value, 10);
            moveSongToSet(song.title, destSet);
            renderManageSongsList(currentModalSet);
            if (currentModalSet === window.currentSetNumber || destSet === window.currentSetNumber) {
                if (typeof window.updateSongDropdown === 'function') {
                    window.updateSongDropdown(window.currentSetNumber, true);
                }
            }
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'btn btn-sm manage-delete-btn';
        deleteBtn.title = 'Delete song';
        deleteBtn.setAttribute('aria-label', `Delete ${song.title}`);
        deleteBtn.innerHTML = '<i class="bi bi-trash"></i>';
        deleteBtn.addEventListener('click', function() {
            if (!confirm(`Are you sure you want to delete "${song.title}"?`)) return;
            deleteSongFromManager(song.title, setNumber);
        });

        handle.addEventListener('pointerdown', e => onHandlePointerDown(e, li, list));

        li.appendChild(handle);
        li.appendChild(titleSpan);
        li.appendChild(select);
        li.appendChild(deleteBtn);
        list.appendChild(li);
    });
}

function deleteSongFromManager(title, setNumber) {
    const titleEl = document.getElementById('songTitle');
    const wasDisplayed = !!titleEl && titleEl.textContent === title;

    if (wasDisplayed && typeof window.exitEditMode === 'function') window.exitEditMode();
    if (!deleteSongByTitle(title)) return;

    renderManageSongsList(setNumber);

    if (setNumber === window.currentSetNumber && typeof window.updateSongDropdown === 'function') {
        window.updateSongDropdown(window.currentSetNumber, true);
    }

    // The song on screen is gone: show another from the current set, if any
    if (wasDisplayed && typeof window.displayLyrics === 'function') {
        window.displayLyrics('Select a Song', '', '');
        const next = getSongsInSet(window.currentSetNumber)[0];
        if (next && typeof window.autoFitLyrics === 'function') {
            window.autoFitLyrics(next.title, next.artist, next.lyrics);
        }
    }
}

function onHandlePointerDown(e, rowEl, listEl) {
    e.preventDefault();
    dragState = {
        rowEl,
        listEl,
        startClientY: e.clientY,
        currentIndex: Array.from(listEl.querySelectorAll('.manage-song-row')).indexOf(rowEl),
    };
    rowEl.classList.add('dragging');
    document.addEventListener('pointermove', onHandlePointerMove);
    document.addEventListener('pointerup', onHandlePointerUp, { once: true });
}

function onHandlePointerMove(e) {
    if (!dragState) return;
    const deltaY = e.clientY - dragState.startClientY;
    dragState.rowEl.style.transform = `translateY(${deltaY}px)`;

    const siblings = Array.from(dragState.listEl.querySelectorAll('.manage-song-row'));
    const rects = siblings.map(el => el.getBoundingClientRect());
    const draggedIndex = siblings.indexOf(dragState.rowEl);
    const newIndex = computeInsertionIndex(e.clientY, rects, draggedIndex);

    if (newIndex !== draggedIndex) {
        const referenceRow = siblings[newIndex];
        if (newIndex > draggedIndex) {
            referenceRow.after(dragState.rowEl);
        } else {
            referenceRow.before(dragState.rowEl);
        }
        dragState.rowEl.style.transform = '';
        dragState.startClientY = e.clientY;
    }
}

function onHandlePointerUp() {
    if (!dragState) return;
    document.removeEventListener('pointermove', onHandlePointerMove);
    dragState.rowEl.classList.remove('dragging');
    dragState.rowEl.style.transform = '';

    const finalTitles = Array.from(dragState.listEl.querySelectorAll('.manage-song-row'))
        .map(row => row.dataset.songTitle);
    persistSetOrder(currentModalSet, finalTitles);

    if (currentModalSet === window.currentSetNumber && typeof window.updateSongDropdown === 'function') {
        window.updateSongDropdown(window.currentSetNumber, true);
    }

    dragState = null;
}

function populateManageSetSelect() {
    const select = document.getElementById('manageSetSelect');
    if (!select) return;
    select.innerHTML = '';
    for (let i = 1; i <= 10; i++) {
        const option = document.createElement('option');
        option.value = String(i);
        option.textContent = getSetNameLocal(i);
        select.appendChild(option);
    }
}

function initManageSongsModal() {
    const modalEl = document.getElementById('manageSongsModal');
    const setSelect = document.getElementById('manageSetSelect');
    if (!modalEl || !setSelect) return;

    modalEl.addEventListener('shown.bs.modal', function() {
        populateManageSetSelect();
        setSelect.value = String(window.currentSetNumber || 1);
        renderManageSongsList(parseInt(setSelect.value, 10));
    });

    setSelect.addEventListener('change', function() {
        renderManageSongsList(parseInt(setSelect.value, 10));
    });
}

if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', initManageSongsModal);
}

// Expose for classic scripts / inline handlers, matching the rest of the app.
window.getSongsInSet = getSongsInSet;
window.persistSetOrder = persistSetOrder;
window.moveSongToSet = moveSongToSet;
window.deleteSongByTitle = deleteSongByTitle;
window.renderManageSongsList = renderManageSongsList;
