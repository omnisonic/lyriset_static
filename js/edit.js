// edit.js — in-place song editing
//
// The pencil button switches the page into edit mode: the title and artist
// become text fields where they sit, and the lyrics area is covered by a
// textarea holding the song's raw stored text. The rendered lyrics can't be
// edited directly because they are a processed view (clean mode, chord
// layouts, split long lines, hidden notes), so the editor works on the
// stored text instead.

const editState = {
    active: false,
    saving: false,
    originalTitle: '',
    original: null, // { title, artist, lyrics, set } as loaded, for dirty checks
    els: null
};

function isEditing() {
    return editState.active;
}

function getEditValues() {
    const { title, artist, set, lyrics } = editState.els;
    return {
        title: title.value,
        artist: artist.value,
        set: parseInt(set.value) || 1,
        lyrics: lyrics.value
    };
}

function isEditDirty() {
    if (!editState.active || !editState.original) return false;
    const now = getEditValues();
    const o = editState.original;
    return now.title !== o.title || now.artist !== o.artist ||
        now.set !== o.set || now.lyrics !== o.lyrics;
}

function setOptionsHtml(selected) {
    let html = '';
    for (let n = 1; n <= 10; n++) {
        const name = typeof getSetName === 'function' ? getSetName(n) : `Set ${n}`;
        const opt = document.createElement('option');
        opt.value = String(n);
        opt.textContent = name;
        if (n === selected) opt.selected = true;
        html += opt.outerHTML;
    }
    return html;
}

function buildEditor(songData, title) {
    const titleContainer = document.querySelector('.title-container');
    const lyricsMain = document.querySelector('.lyrics-main');
    if (!titleContainer || !lyricsMain) return null;

    const header = document.createElement('div');
    header.className = 'inline-edit-header';
    header.id = 'inlineEditHeader';
    header.innerHTML = `
        <input type="text" class="form-control inline-edit-title" id="inlineEditTitle"
            placeholder="Song title" aria-label="Song title" autocomplete="off">
        <input type="text" class="form-control inline-edit-artist" id="inlineEditArtist"
            placeholder="Artist" aria-label="Artist" autocomplete="off">
        <div class="inline-edit-actions">
            <select class="form-select form-select-sm inline-edit-set" id="inlineEditSet" aria-label="Set">
                ${setOptionsHtml(songData.set || 1)}
            </select>
            <button type="button" class="btn btn-sm inline-edit-cancel" id="inlineEditCancel" title="Cancel (Esc)">
                <i class="bi bi-x-lg"></i> Cancel
            </button>
            <button type="button" class="btn btn-sm inline-edit-save" id="inlineEditSave" title="Save (Ctrl/Cmd+S)">
                <i class="bi bi-check-lg"></i> Save
            </button>
        </div>`;
    titleContainer.appendChild(header);

    const lyrics = document.createElement('textarea');
    lyrics.className = 'inline-lyrics-editor';
    lyrics.id = 'inlineLyricsEditor';
    lyrics.setAttribute('aria-label', 'Lyrics');
    lyrics.spellcheck = false;
    lyricsMain.appendChild(lyrics);

    const els = {
        header,
        title: header.querySelector('#inlineEditTitle'),
        artist: header.querySelector('#inlineEditArtist'),
        set: header.querySelector('#inlineEditSet'),
        lyrics
    };

    els.title.value = title;
    els.artist.value = songData.artist || '';
    els.lyrics.value = songData.lyrics || '';

    header.querySelector('#inlineEditCancel').addEventListener('click', cancelEdit);
    header.querySelector('#inlineEditSave').addEventListener('click', saveEdit);

    // Enter in the title/artist fields saves, like submitting a form
    [els.title, els.artist].forEach(input => {
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                e.preventDefault();
                saveEdit();
            }
        });
    });

    return els;
}

function enterEditMode() {
    if (editState.active) return;

    const currentSong = document.getElementById('songTitle').textContent;
    if (!currentSong || currentSong === 'Select a Song') {
        alert('Please select a song to edit.');
        return;
    }

    let songData;
    try {
        songData = JSON.parse(localStorage.getItem(currentSong));
    } catch (e) {
        songData = null;
    }
    if (!songData) {
        alert('Song data not found.');
        return;
    }

    if (typeof stopAutoScroll === 'function') stopAutoScroll();

    const els = buildEditor(songData, currentSong);
    if (!els) return;

    editState.active = true;
    editState.originalTitle = currentSong;
    editState.els = els;
    editState.original = getEditValues();

    document.body.classList.add('song-editing');
    updateEditButton(true);
    closeNavbarIfOpen();

    els.lyrics.focus();
    els.lyrics.setSelectionRange(0, 0);
    els.lyrics.scrollTop = 0;
}

function exitEditMode() {
    if (!editState.active) return;
    const { header, lyrics } = editState.els;
    header.remove();
    lyrics.remove();
    editState.active = false;
    editState.original = null;
    editState.els = null;
    editState.originalTitle = '';
    document.body.classList.remove('song-editing');
    updateEditButton(false);
}

function cancelEdit() {
    if (!editState.active) return;
    if (isEditDirty() && !confirm('Discard your changes?')) return;
    exitEditMode();
}

function saveEdit() {
    if (!editState.active || editState.saving) return;
    const values = getEditValues();

    if (!values.title.trim()) {
        alert('Please enter a song title.');
        editState.els.title.focus();
        return;
    }
    if (!values.lyrics.trim()) {
        alert('Please enter some lyrics.');
        editState.els.lyrics.focus();
        return;
    }

    if (!isEditDirty()) {
        exitEditMode();
        return;
    }

    editState.saving = true;
    try {
        const saved = window.saveSongEntry({
            song: values.title,
            artist: values.artist,
            rawLyrics: values.lyrics,
            targetSet: values.set,
            originalTitle: editState.originalTitle,
            formType: 'edit'
        });
        // On failure (e.g. title clash) saveSongEntry has alerted and we
        // stay in edit mode so nothing typed is lost.
        if (saved) exitEditMode();
    } catch (error) {
        console.error('❌ Error saving song:', error);
        alert('Error saving song: ' + error.message);
    } finally {
        editState.saving = false;
    }
}

function toggleEditMode() {
    if (editState.active) {
        cancelEdit();
    } else {
        enterEditMode();
    }
}

/**
 * Called by autoFitLyrics before it renders a song. Returns false to block
 * switching away from the song being edited when the user wants to keep
 * their unsaved changes.
 */
function leaveEditModeFor(song) {
    if (!editState.active) return true;
    if (editState.saving) {
        // Saving re-renders the song; show the lyrics again first so
        // auto-fit can measure them.
        exitEditMode();
        return true;
    }
    if (song === editState.originalTitle) return true; // same song re-render
    if (isEditDirty() && !confirm(`Discard your changes to "${editState.originalTitle}"?`)) {
        return false;
    }
    exitEditMode();
    return true;
}

function updateEditButton(editing) {
    const btn = document.getElementById('editSongButton');
    if (!btn) return;
    btn.classList.toggle('active', editing);
    btn.setAttribute('title', editing ? 'Cancel Editing' : 'Edit Song');
}

function closeNavbarIfOpen() {
    const collapse = document.querySelector('.navbar-collapse.show');
    if (collapse && typeof bootstrap !== 'undefined' && bootstrap.Collapse) {
        bootstrap.Collapse.getOrCreateInstance(collapse).hide();
    }
}

// Ctrl/Cmd+S saves, Esc cancels while editing
document.addEventListener('keydown', function (e) {
    if (!editState.active) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveEdit();
    } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelEdit();
    }
});

// Warn before closing/reloading the page with unsaved edits
window.addEventListener('beforeunload', function (e) {
    if (isEditDirty()) {
        e.preventDefault();
        e.returnValue = '';
    }
});

if (typeof window !== 'undefined') {
    window.toggleEditMode = toggleEditMode;
    window.enterEditMode = enterEditMode;
    window.exitEditMode = exitEditMode;
    window.leaveEditModeFor = leaveEditModeFor;
    window.isEditingSong = isEditing;
    // Kept for anything still calling the old name
    window.openEditModal = enterEditMode;
}
