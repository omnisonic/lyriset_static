// defaultSongs.test.js — default songs are seeded once, never wiped
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const DEFAULTS = {
  'Default One': { artist: 'A', lyrics: 'one', set: 1 },
  'Default Two': { artist: 'B', lyrics: 'two' }
};

const song = (lyrics, set = 1) => JSON.stringify({ artist: '', lyrics, set });

describe('loadDefaultSongs', () => {
  beforeAll(async () => {
    document.body.innerHTML = '<ul id="songDropdown"></ul>';
    await import('./lyrics_storage.js');
  });

  beforeEach(() => {
    localStorage.clear();
    window.updateSongDropdown = vi.fn();
    window.currentSetNumber = 1;
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(JSON.stringify(DEFAULTS))
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('seeds the defaults on a first visit and sets the flag', async () => {
    await window.loadDefaultSongs();

    expect(JSON.parse(localStorage.getItem('Default One')).lyrics).toBe('one');
    expect(JSON.parse(localStorage.getItem('Default Two')).set).toBe(1);
    expect(localStorage.getItem('defaults-seeded')).toBe('1');
    expect(window.updateSongDropdown).toHaveBeenCalled();
  });

  it('gives seeded default songs ids', async () => {
    await window.loadDefaultSongs();

    expect(JSON.parse(localStorage.getItem('Default One')).id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(localStorage.getItem('Default Two')).id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('adds ids to an existing user\'s songs without changing them', async () => {
    localStorage.setItem('My Song', song('mine'));

    await window.loadDefaultSongs();

    const saved = JSON.parse(localStorage.getItem('My Song'));
    expect(saved.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(saved.lyrics).toBe('mine');
  });

  it('does not wipe settings when seeding', async () => {
    localStorage.setItem('theme-preference', 'dark');
    localStorage.setItem('set-names', JSON.stringify({ 1: 'Opener' }));

    await window.loadDefaultSongs();

    expect(localStorage.getItem('theme-preference')).toBe('dark');
    expect(localStorage.getItem('set-names')).toBe(JSON.stringify({ 1: 'Opener' }));
  });

  it('keeps an existing user with only a few songs, without adding defaults', async () => {
    localStorage.setItem('My Song', song('mine'));
    localStorage.setItem('theme-preference', 'dark');

    await window.loadDefaultSongs();

    expect(JSON.parse(localStorage.getItem('My Song')).lyrics).toBe('mine');
    expect(localStorage.getItem('Default One')).toBeNull();
    expect(localStorage.getItem('defaults-seeded')).toBe('1');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('never reloads defaults after the user deletes songs', async () => {
    await window.loadDefaultSongs();
    localStorage.removeItem('Default One');
    localStorage.removeItem('Default Two');
    localStorage.setItem('Only Mine', song('mine'));

    await window.loadDefaultSongs();

    expect(localStorage.getItem('Default One')).toBeNull();
    expect(JSON.parse(localStorage.getItem('Only Mine')).lyrics).toBe('mine');
  });

  it('does not restore defaults even if every song was deleted', async () => {
    await window.loadDefaultSongs();
    localStorage.removeItem('Default One');
    localStorage.removeItem('Default Two');

    await window.loadDefaultSongs();

    expect(localStorage.getItem('Default One')).toBeNull();
    expect(localStorage.getItem('Default Two')).toBeNull();
  });

  it('retries on the next load if the fetch fails, without setting the flag', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500 });

    await window.loadDefaultSongs();

    expect(localStorage.getItem('defaults-seeded')).toBeNull();
    expect(localStorage.getItem('Default One')).toBeNull();
  });

  it('two callers at once seed only once, so ids stay stable', async () => {
    await Promise.all([window.loadDefaultSongs(), window.loadDefaultSongs()]);

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const id = JSON.parse(localStorage.getItem('Default One')).id;
    await window.loadDefaultSongs();
    expect(JSON.parse(localStorage.getItem('Default One')).id).toBe(id);
    expect(localStorage.getItem('deleted-songs')).toBeNull();
  });

  it('seeds defaults without an updatedAt, so they read as untouched', async () => {
    await window.loadDefaultSongs();

    expect(JSON.parse(localStorage.getItem('Default One')).updatedAt).toBeUndefined();
  });
});

describe('importSongData', () => {
  const fileOf = obj => new File([JSON.stringify(obj)], 'songs.lyriset');

  beforeEach(() => {
    localStorage.clear();
    window.updateSongDropdown = vi.fn();
  });

  it('keeps updatedAt from the file and stamps songs that have none', async () => {
    await window.importSongData(fileOf({
      'Has Time': { artist: '', lyrics: 'a', set: 1, updatedAt: 1000 },
      'No Time': { artist: '', lyrics: 'b', set: 1 }
    }));

    expect(JSON.parse(localStorage.getItem('Has Time')).updatedAt).toBe(1000);
    expect(JSON.parse(localStorage.getItem('No Time')).updatedAt).toBeGreaterThan(1000);
  });

  it('gives imported songs ids', async () => {
    await window.importSongData(fileOf({ 'Song': { artist: '', lyrics: 'a', set: 1 } }));

    expect(JSON.parse(localStorage.getItem('Song')).id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('never imports a sign-in token or sync bookkeeping from a file', async () => {
    await window.importSongData(fileOf({
      'Song': { artist: '', lyrics: 'a', set: 1 },
      'sync-token': 'stolen-token',
      'sync-account': 'someone-else',
      'sync-state': { cursor: 'x', pushed: {} }
    }));

    expect(localStorage.getItem('sync-token')).toBeNull();
    expect(localStorage.getItem('sync-account')).toBeNull();
    expect(localStorage.getItem('sync-state')).toBeNull();
  });

  it('never imports the device-local tombstone list or seeded flag', async () => {
    await window.importSongData(fileOf({
      'Song': { artist: '', lyrics: 'a', set: 1 },
      'deleted-songs': { 'some-id': { title: 'X', deletedAt: 1 } },
      'defaults-seeded': '1'
    }));

    expect(localStorage.getItem('deleted-songs')).toBeNull();
    expect(localStorage.getItem('defaults-seeded')).toBeNull();
  });
});
