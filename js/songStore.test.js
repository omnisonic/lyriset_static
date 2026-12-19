// songStore.test.js — the single write path for songs, and tombstones
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  saveSong,
  deleteSong,
  forgetTitle,
  readSong,
  getTombstones,
  isReservedKey,
  TOMBSTONES_KEY,
} from './song_store.js';
import { deleteSongByTitle, persistSetOrder, moveSongToSet } from './reorder_songs.js';

const UUID_RE = /^[0-9a-f-]{36}$/;
const read = title => JSON.parse(localStorage.getItem(title));

describe('song_store', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('saveSong', () => {
    it('assigns an id and stamps updatedAt', () => {
      const saved = saveSong('A', { artist: '', lyrics: 'a', set: 1 });

      expect(saved.id).toMatch(UUID_RE);
      expect(saved.updatedAt).toBe(Date.now());
      expect(read('A')).toEqual(saved);
    });

    it('keeps a given id', () => {
      saveSong('A', { id: 'my-id', lyrics: 'a', set: 1 });
      expect(read('A').id).toBe('my-id');
    });

    it('restamps updatedAt on every save', () => {
      saveSong('A', { id: 'x', lyrics: 'a', set: 1 });
      vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
      saveSong('A', { id: 'x', lyrics: 'b', set: 1 });

      expect(read('A').updatedAt).toBe(Date.now());
    });

    it('stamps an edit newer than the version it replaces, even if this clock is behind', () => {
      saveSong('A', { id: 'x', lyrics: 'a', set: 1, updatedAt: Date.now() + 3_600_000 }, { touch: false });

      const edited = saveSong('A', { id: 'x', lyrics: 'b', set: 1 });

      expect(edited.updatedAt).toBe(Date.now() + 3_600_000 + 1);
    });

    it('stamps a renamed song newer than its old version when given the old updatedAt', () => {
      const edited = saveSong('New Name', { id: 'x', lyrics: 'a', set: 1, updatedAt: 5_000_000_000_000 });

      expect(edited.updatedAt).toBe(5_000_000_000_001);
    });

    it('does not stamp updatedAt when touch is false', () => {
      saveSong('A', { lyrics: 'a', set: 1 }, { touch: false });
      expect(read('A').updatedAt).toBeUndefined();
    });

    it('revives a song that was deleted', () => {
      saveSong('A', { id: 'x', lyrics: 'a', set: 1 });
      deleteSong('A');
      expect(getTombstones().x).toBeDefined();

      saveSong('A', { id: 'x', lyrics: 'a', set: 1 });

      expect(getTombstones().x).toBeUndefined();
    });

    it('records the song it overwrites as deleted when the ids differ', () => {
      saveSong('A', { id: 'old', lyrics: 'a', set: 1 });

      saveSong('A', { id: 'new', lyrics: 'b', set: 1 });

      expect(getTombstones().old).toMatchObject({ title: 'A' });
      expect(getTombstones().new).toBeUndefined();
    });

    it('does not record a deletion when it overwrites the same song', () => {
      saveSong('A', { id: 'x', lyrics: 'a', set: 1 });
      saveSong('A', { id: 'x', lyrics: 'b', set: 1 });

      expect(localStorage.getItem(TOMBSTONES_KEY)).toBeNull();
    });
  });

  describe('deleteSong', () => {
    it('removes the song and records a tombstone', () => {
      saveSong('A', { id: 'x', lyrics: 'a', set: 1 });

      expect(deleteSong('A')).toBe(true);

      expect(localStorage.getItem('A')).toBeNull();
      expect(getTombstones().x).toMatchObject({ title: 'A' });
      expect(getTombstones().x.deletedAt).toBeGreaterThan(0);
    });

    it('stamps a delete newer than the song it deletes, even in the same millisecond', () => {
      const saved = saveSong('A', { id: 'x', lyrics: 'a', set: 1 });
      deleteSong('A');
      expect(getTombstones().x.deletedAt).toBe(saved.updatedAt + 1);
    });

    it('stamps a delete newer than the song even if this clock is behind', () => {
      saveSong('A', { id: 'x', lyrics: 'a', set: 1, updatedAt: Date.now() + 3_600_000 }, { touch: false });
      deleteSong('A');
      expect(getTombstones().x.deletedAt).toBe(Date.now() + 3_600_000 + 1);
    });

    it('returns false and records nothing for a missing song', () => {
      expect(deleteSong('Nope')).toBe(false);
      expect(localStorage.getItem(TOMBSTONES_KEY)).toBeNull();
    });

    it('refuses reserved keys and non-song values', () => {
      localStorage.setItem('theme-preference', 'dark');
      localStorage.setItem('set-names', JSON.stringify({ 1: 'Opener' }));

      expect(deleteSong('theme-preference')).toBe(false);
      expect(deleteSong('set-names')).toBe(false);
      expect(localStorage.getItem('theme-preference')).toBe('dark');
      expect(localStorage.getItem('set-names')).not.toBeNull();
    });

    it('accumulates tombstones for several deletions', () => {
      saveSong('A', { id: 'a', lyrics: 'a', set: 1 });
      saveSong('B', { id: 'b', lyrics: 'b', set: 1 });

      deleteSong('A');
      deleteSong('B');

      expect(Object.keys(getTombstones()).sort()).toEqual(['a', 'b']);
    });
  });

  describe('forgetTitle', () => {
    it('removes an entry without recording a deletion', () => {
      saveSong('Old', { id: 'x', lyrics: 'a', set: 1 });

      forgetTitle('Old');

      expect(localStorage.getItem('Old')).toBeNull();
      expect(localStorage.getItem(TOMBSTONES_KEY)).toBeNull();
    });

    it('will not remove a reserved key', () => {
      localStorage.setItem('theme-preference', 'dark');
      forgetTitle('theme-preference');
      expect(localStorage.getItem('theme-preference')).toBe('dark');
    });
  });

  describe('getTombstones', () => {
    it('returns an empty object when missing or corrupt', () => {
      expect(getTombstones()).toEqual({});
      localStorage.setItem(TOMBSTONES_KEY, '{not json');
      expect(getTombstones()).toEqual({});
      localStorage.setItem(TOMBSTONES_KEY, '[1,2]');
      expect(getTombstones()).toEqual({});
    });
  });

  describe('readSong / isReservedKey', () => {
    it('reads only real songs', () => {
      saveSong('A', { id: 'x', lyrics: 'a', set: 1 });
      localStorage.setItem('plain', 'hello');

      expect(readSong('A').lyrics).toBe('a');
      expect(readSong('plain')).toBeNull();
      expect(readSong('missing')).toBeNull();
    });

    it('treats the tombstone list as reserved, so it is never a song', () => {
      expect(isReservedKey(TOMBSTONES_KEY)).toBe(true);
    });
  });

  describe('other write paths go through the store', () => {
    it('Manage Songs delete records a tombstone and closes the order gap', () => {
      saveSong('A', { id: 'a', lyrics: 'a', set: 1, order: 0 });
      saveSong('B', { id: 'b', lyrics: 'b', set: 1, order: 1 });
      saveSong('C', { id: 'c', lyrics: 'c', set: 1, order: 2 });

      deleteSongByTitle('B');

      expect(getTombstones().b).toBeDefined();
      expect(read('C').order).toBe(1);
    });

    it('reordering stamps updatedAt only on songs whose order changed', () => {
      saveSong('A', { id: 'a', lyrics: 'a', set: 1, order: 0 });
      saveSong('B', { id: 'b', lyrics: 'b', set: 1, order: 1 });
      saveSong('C', { id: 'c', lyrics: 'c', set: 1, order: 2 });
      const before = Date.now();

      vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
      persistSetOrder(1, ['A', 'C', 'B']);

      expect(read('A').updatedAt).toBe(before);
      expect(read('B').updatedAt).toBe(Date.now());
      expect(read('C').updatedAt).toBe(Date.now());
    });

    it('moving a song to another set stamps it and keeps its id', () => {
      saveSong('A', { id: 'a', lyrics: 'a', set: 1, order: 0 });
      vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));

      moveSongToSet('A', 2);

      expect(read('A')).toMatchObject({ id: 'a', set: 2, updatedAt: Date.now() });
      expect(localStorage.getItem(TOMBSTONES_KEY)).toBeNull();
    });
  });
});
