// editInPlace.test.js — in-place edit mode (edit.js) wired to the real save logic in lyrics_app.js
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

function store(title, data) {
  localStorage.setItem(title, JSON.stringify(data));
}

function stored(title) {
  return JSON.parse(localStorage.getItem(title) || 'null');
}

function showSong(title) {
  document.getElementById('songTitle').textContent = title;
}

const $ = id => document.getElementById(id);

describe('In-place edit mode', () => {
  beforeAll(async () => {
    document.body.innerHTML = `
      <button id="editSongButton" title="Edit Song"></button>
      <div class="title-container">
        <div class="song-title">
          <h3 id="songTitle">Select a Song</h3>
          <p id="songArtist"></p>
        </div>
      </div>
      <div class="lyrics-main">
        <div class="lyrics-container"><div id="lyricsDisplay"></div></div>
      </div>
      <ul id="songDropdown"></ul>
      <button id="setDropdownButton">Set 1</button>
      <div id="lyricsModal"></div>
    `;

    window.loadDefaultSongs = vi.fn().mockResolvedValue(undefined);
    window.updateSongDropdown = vi.fn();
    window.currentSetNumber = 1;
    global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

    await import('./lyrics_app.js');
    await import('./edit.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
  });

  beforeEach(() => {
    localStorage.clear();
    window.currentSetNumber = 1;
    window.updateSongDropdown.mockClear();
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.spyOn(window, 'confirm').mockImplementation(() => true);
    store('Hallelujah', { artist: 'Leonard Cohen', lyrics: 'Now I heard there was a secret chord', set: 1, order: 0 });
    store('Jolene', { artist: 'Dolly Parton', lyrics: 'Jolene, Jolene', set: 1, order: 1 });
    showSong('Hallelujah');
  });

  afterEach(() => {
    window.exitEditMode();
    vi.restoreAllMocks();
  });

  it('shows editable fields filled with the stored song', () => {
    window.toggleEditMode();

    expect(document.body.classList.contains('song-editing')).toBe(true);
    expect($('inlineEditTitle').value).toBe('Hallelujah');
    expect($('inlineEditArtist').value).toBe('Leonard Cohen');
    expect($('inlineEditSet').value).toBe('1');
    expect($('inlineLyricsEditor').value).toBe('Now I heard there was a secret chord');
    expect($('editSongButton').classList.contains('active')).toBe(true);
  });

  it('does nothing useful when no song is selected', () => {
    showSong('Select a Song');
    window.toggleEditMode();
    expect($('inlineLyricsEditor')).toBeNull();
    expect(window.alert).toHaveBeenCalled();
  });

  it('saves edited lyrics and artist', () => {
    window.toggleEditMode();
    $('inlineEditArtist').value = 'Jeff Buckley';
    $('inlineLyricsEditor').value = 'Well I heard there was a secret chord';
    $('inlineEditSave').click();

    const saved = stored('Hallelujah');
    expect(saved.artist).toBe('Jeff Buckley');
    expect(saved.lyrics).toBe('Well I heard there was a secret chord');
    expect($('inlineLyricsEditor')).toBeNull();
    expect(document.body.classList.contains('song-editing')).toBe(false);
  });

  it('renames a song without asking to discard changes', () => {
    window.toggleEditMode();
    $('inlineEditTitle').value = 'Hallelujah (Live)';
    $('inlineEditSave').click();

    expect(localStorage.getItem('Hallelujah')).toBeNull();
    expect(stored('Hallelujah (Live)').artist).toBe('Leonard Cohen');
    expect(window.confirm).not.toHaveBeenCalled();
    expect($('inlineLyricsEditor')).toBeNull();
  });

  it('refuses to rename onto another existing song and stays in edit mode', () => {
    window.toggleEditMode();
    $('inlineEditTitle').value = 'Jolene';
    $('inlineLyricsEditor').value = 'changed';
    $('inlineEditSave').click();

    expect(window.alert).toHaveBeenCalled();
    expect(stored('Jolene').lyrics).toBe('Jolene, Jolene');
    expect(stored('Hallelujah').lyrics).toBe('Now I heard there was a secret chord');
    expect($('inlineLyricsEditor').value).toBe('changed');
  });

  it('moves the song to another set', () => {
    window.toggleEditMode();
    $('inlineEditSet').value = '3';
    $('inlineEditSave').click();

    expect(stored('Hallelujah').set).toBe(3);
    expect(window.updateSongDropdown).toHaveBeenCalledWith(3);
  });

  it('cancel discards changes after confirming', () => {
    window.toggleEditMode();
    $('inlineLyricsEditor').value = 'scribbles';
    $('inlineEditCancel').click();

    expect(window.confirm).toHaveBeenCalled();
    expect(stored('Hallelujah').lyrics).toBe('Now I heard there was a secret chord');
    expect($('inlineLyricsEditor')).toBeNull();
  });

  it('cancel keeps editing when the user declines to discard', () => {
    window.confirm.mockImplementation(() => false);
    window.toggleEditMode();
    $('inlineLyricsEditor').value = 'scribbles';
    $('inlineEditCancel').click();

    expect($('inlineLyricsEditor').value).toBe('scribbles');
  });

  it('cancel with no changes exits without asking', () => {
    window.toggleEditMode();
    $('inlineEditCancel').click();

    expect(window.confirm).not.toHaveBeenCalled();
    expect($('inlineLyricsEditor')).toBeNull();
  });

  it('blocks switching songs with unsaved changes when the user says no', () => {
    window.confirm.mockImplementation(() => false);
    window.toggleEditMode();
    $('inlineLyricsEditor').value = 'unsaved';

    window.autoFitLyrics('Jolene', 'Dolly Parton', 'Jolene, Jolene');

    expect($('songTitle').textContent).toBe('Hallelujah');
    expect($('inlineLyricsEditor').value).toBe('unsaved');
  });

  it('switching songs with no changes just leaves edit mode', () => {
    window.toggleEditMode();
    window.autoFitLyrics('Jolene', 'Dolly Parton', 'Jolene, Jolene');

    expect(window.confirm).not.toHaveBeenCalled();
    expect($('inlineLyricsEditor')).toBeNull();
    expect($('songTitle').textContent).toBe('Jolene');
  });

  it('Ctrl+S saves and Escape cancels', () => {
    window.toggleEditMode();
    $('inlineLyricsEditor').value = 'saved by keyboard';
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    expect(stored('Hallelujah').lyrics).toBe('saved by keyboard');

    window.toggleEditMode();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect($('inlineLyricsEditor')).toBeNull();
  });

  it('arrow keys typed in the editor do not change songs', () => {
    window.toggleEditMode();
    const editor = $('inlineLyricsEditor');
    const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    editor.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect($('songTitle').textContent).toBe('Hallelujah');
  });
});
