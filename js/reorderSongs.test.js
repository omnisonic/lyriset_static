// reorderSongs.test.js
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  isReservedKey,
  getSongsInSet,
  persistSetOrder,
  moveSongToSet,
  deleteSongByTitle,
  computeInsertionIndex,
} from './reorder_songs.js';

// Mock localStorage (same shape as navigation.test.js)
const mockLocalStorage = {
  storage: {},
  setItem(key, value) {
    this.storage[key] = value;
  },
  getItem(key) {
    return this.storage[key] || null;
  },
  removeItem(key) {
    delete this.storage[key];
  },
  clear() {
    this.storage = {};
  },
  get length() {
    return Object.keys(this.storage).length;
  },
  key(index) {
    const keys = Object.keys(this.storage);
    return keys[index] || null;
  }
};

describe('reorder_songs', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      value: mockLocalStorage,
      writable: true
    });
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('isReservedKey', () => {
    it('flags known reserved keys', () => {
      expect(isReservedKey('lastViewedSong')).toBe(true);
      expect(isReservedKey('theme-preference')).toBe(true);
      expect(isReservedKey('set-names')).toBe(true);
    });

    it('flags reserved prefixes', () => {
      expect(isReservedKey('lyrics-font-size')).toBe(true);
      expect(isReservedKey('lyrics-font-size-Some Song')).toBe(true);
      expect(isReservedKey('metronome-bpm-1')).toBe(true);
      expect(isReservedKey('lyrics-layout-Some Song')).toBe(true);
    });

    it('does not flag a real song title', () => {
      expect(isReservedKey('My Song')).toBe(false);
    });

    it('treats missing/empty key as reserved', () => {
      expect(isReservedKey('')).toBe(true);
      expect(isReservedKey(null)).toBe(true);
    });
  });

  describe('getSongsInSet', () => {
    it('sorts by order ascending when all songs have distinct order values', () => {
      window.localStorage.setItem('Song B', JSON.stringify({ artist: '', lyrics: 'b', set: 1, order: 1 }));
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1, order: 0 }));
      window.localStorage.setItem('Song C', JSON.stringify({ artist: '', lyrics: 'c', set: 1, order: 2 }));

      const titles = getSongsInSet(1).map(s => s.title);
      expect(titles).toEqual(['Song A', 'Song B', 'Song C']);
    });

    it('falls back to alphabetical when order is missing on all songs', () => {
      window.localStorage.setItem('Zeta', JSON.stringify({ artist: '', lyrics: 'z', set: 1 }));
      window.localStorage.setItem('Alpha', JSON.stringify({ artist: '', lyrics: 'a', set: 1 }));

      const titles = getSongsInSet(1).map(s => s.title);
      expect(titles).toEqual(['Alpha', 'Zeta']);
    });

    it('sorts songs with missing order after songs with a defined order', () => {
      window.localStorage.setItem('Unordered', JSON.stringify({ artist: '', lyrics: 'u', set: 1 }));
      window.localStorage.setItem('Ordered', JSON.stringify({ artist: '', lyrics: 'o', set: 1, order: 5 }));

      const titles = getSongsInSet(1).map(s => s.title);
      expect(titles).toEqual(['Ordered', 'Unordered']);
    });

    it('tiebreaks identical order values alphabetically', () => {
      window.localStorage.setItem('Zeta', JSON.stringify({ artist: '', lyrics: 'z', set: 1, order: 0 }));
      window.localStorage.setItem('Alpha', JSON.stringify({ artist: '', lyrics: 'a', set: 1, order: 0 }));

      const titles = getSongsInSet(1).map(s => s.title);
      expect(titles).toEqual(['Alpha', 'Zeta']);
    });

    it('filters out reserved keys', () => {
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1, order: 0 }));
      window.localStorage.setItem('lastViewedSong', 'Song A');
      window.localStorage.setItem('theme-preference', 'dark');
      window.localStorage.setItem('set-names', JSON.stringify({ 1: 'My Set' }));

      const titles = getSongsInSet(1).map(s => s.title);
      expect(titles).toEqual(['Song A']);
    });

    it('filters to only the requested set', () => {
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1 }));
      window.localStorage.setItem('Song B', JSON.stringify({ artist: '', lyrics: 'b', set: 2 }));

      expect(getSongsInSet(1).map(s => s.title)).toEqual(['Song A']);
      expect(getSongsInSet(2).map(s => s.title)).toEqual(['Song B']);
    });

    it('skips malformed JSON entries without throwing', () => {
      window.localStorage.setItem('Broken', 'not json');
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1 }));

      expect(() => getSongsInSet(1)).not.toThrow();
      expect(getSongsInSet(1).map(s => s.title)).toEqual(['Song A']);
    });
  });

  describe('persistSetOrder', () => {
    it('renumbers songs to match their position in the given array', () => {
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1, order: 5 }));
      window.localStorage.setItem('Song B', JSON.stringify({ artist: '', lyrics: 'b', set: 1, order: 9 }));

      persistSetOrder(1, ['Song B', 'Song A']);

      expect(JSON.parse(window.localStorage.getItem('Song B')).order).toBe(0);
      expect(JSON.parse(window.localStorage.getItem('Song A')).order).toBe(1);
    });

    it('leaves songs belonging to a different set untouched', () => {
      window.localStorage.setItem('Other Set Song', JSON.stringify({ artist: '', lyrics: 'x', set: 2, order: 3 }));

      persistSetOrder(1, ['Other Set Song']);

      expect(JSON.parse(window.localStorage.getItem('Other Set Song')).order).toBe(3);
    });

    it('is idempotent', () => {
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1 }));
      window.localStorage.setItem('Song B', JSON.stringify({ artist: '', lyrics: 'b', set: 1 }));

      persistSetOrder(1, ['Song A', 'Song B']);
      persistSetOrder(1, ['Song A', 'Song B']);

      expect(JSON.parse(window.localStorage.getItem('Song A')).order).toBe(0);
      expect(JSON.parse(window.localStorage.getItem('Song B')).order).toBe(1);
    });
  });

  describe('moveSongToSet', () => {
    it('changes the set field of the target song', () => {
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1, order: 0 }));

      moveSongToSet('Song A', 2);

      expect(JSON.parse(window.localStorage.getItem('Song A')).set).toBe(2);
    });

    it('assigns order 0 when the destination set is empty', () => {
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1, order: 0 }));

      moveSongToSet('Song A', 2);

      expect(JSON.parse(window.localStorage.getItem('Song A')).order).toBe(0);
    });

    it('appends after existing songs in a non-empty destination set', () => {
      window.localStorage.setItem('Existing 1', JSON.stringify({ artist: '', lyrics: 'e1', set: 2, order: 0 }));
      window.localStorage.setItem('Existing 2', JSON.stringify({ artist: '', lyrics: 'e2', set: 2, order: 1 }));
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1, order: 0 }));

      moveSongToSet('Song A', 2);

      expect(JSON.parse(window.localStorage.getItem('Song A')).order).toBe(2);
    });

    it('returns false and no-ops when destSet equals the current set', () => {
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1, order: 0 }));

      const result = moveSongToSet('Song A', 1);

      expect(result).toBe(false);
      expect(JSON.parse(window.localStorage.getItem('Song A')).order).toBe(0);
    });

    it('renumbers the remaining songs in the source set without gaps', () => {
      window.localStorage.setItem('Song A', JSON.stringify({ artist: '', lyrics: 'a', set: 1, order: 0 }));
      window.localStorage.setItem('Song B', JSON.stringify({ artist: '', lyrics: 'b', set: 1, order: 1 }));
      window.localStorage.setItem('Song C', JSON.stringify({ artist: '', lyrics: 'c', set: 1, order: 2 }));

      moveSongToSet('Song B', 2);

      const remaining = getSongsInSet(1).map(s => ({ title: s.title, order: s.order }));
      expect(remaining).toEqual([
        { title: 'Song A', order: 0 },
        { title: 'Song C', order: 1 },
      ]);
    });

    it('returns false for a title that does not exist', () => {
      expect(moveSongToSet('Nonexistent', 2)).toBe(false);
    });
  });

  describe('deleteSongByTitle', () => {
    const put = (title, set, order) =>
      window.localStorage.setItem(title, JSON.stringify({ artist: '', lyrics: title, set, order }));

    it('removes the song and returns true', () => {
      put('Song A', 1, 0);

      expect(deleteSongByTitle('Song A')).toBe(true);
      expect(window.localStorage.getItem('Song A')).toBeNull();
    });

    it('closes the gap in the set order', () => {
      put('A', 1, 0);
      put('B', 1, 1);
      put('C', 1, 2);

      deleteSongByTitle('B');

      expect(getSongsInSet(1).map(s => [s.title, s.order])).toEqual([['A', 0], ['C', 1]]);
    });

    it('leaves other sets untouched', () => {
      put('A', 1, 0);
      put('X', 2, 5);

      deleteSongByTitle('A');

      expect(JSON.parse(window.localStorage.getItem('X')).order).toBe(5);
    });

    it('returns false for a missing song or a reserved key', () => {
      window.localStorage.setItem('lastViewedSong', 'A');

      expect(deleteSongByTitle('Nope')).toBe(false);
      expect(deleteSongByTitle('lastViewedSong')).toBe(false);
      expect(window.localStorage.getItem('lastViewedSong')).toBe('A');
    });
  });

  describe('computeInsertionIndex', () => {
    const rect = (top, height = 40) => ({ top, height });

    it('returns the dragged index unchanged when pointer stays within its own row', () => {
      const rects = [rect(0), rect(40), rect(80)];
      expect(computeInsertionIndex(20, rects, 0)).toBe(0);
    });

    it('moves down past a sibling whose midpoint the pointer has crossed', () => {
      const rects = [rect(0), rect(40), rect(80)];
      // dragging row 0, pointer now well past row 1's midpoint (60)
      expect(computeInsertionIndex(65, rects, 0)).toBe(1);
    });

    it('moves up past a sibling whose midpoint the pointer has crossed', () => {
      const rects = [rect(0), rect(40), rect(80)];
      // dragging row 2, pointer now above row 1's midpoint (60)
      expect(computeInsertionIndex(55, rects, 2)).toBe(1);
    });

    it('does not move past multiple rows in one call beyond crossed midpoints', () => {
      const rects = [rect(0), rect(40), rect(80)];
      // dragging row 0 to the very bottom, past all midpoints
      expect(computeInsertionIndex(120, rects, 0)).toBe(2);
    });
  });
});
