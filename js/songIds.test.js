// songIds.test.js — stable song ids
import { describe, it, expect, beforeEach } from 'vitest';
import { newSongId } from './song_ids.js';
import { ensureSongIds } from './song_store.js';
import { persistSetOrder, moveSongToSet } from './reorder_songs.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const put = (title, extra = {}) =>
  localStorage.setItem(title, JSON.stringify({ artist: '', lyrics: title, set: 1, order: 0, ...extra }));
const read = title => JSON.parse(localStorage.getItem(title));

describe('newSongId', () => {
  it('returns a v4 UUID', () => {
    expect(newSongId()).toMatch(UUID_RE);
  });

  it('returns a different id each time', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newSongId()));
    expect(ids.size).toBe(200);
  });
});

describe('ensureSongIds', () => {
  beforeEach(() => localStorage.clear());

  it('gives songs without an id a new one', () => {
    put('A');
    put('B');

    expect(ensureSongIds()).toBe(2);
    expect(read('A').id).toMatch(UUID_RE);
    expect(read('B').id).toMatch(UUID_RE);
    expect(read('A').id).not.toBe(read('B').id);
  });

  it('keeps existing ids and rewrites nothing on a second run', () => {
    put('A');
    ensureSongIds();
    const idBefore = read('A').id;

    expect(ensureSongIds()).toBe(0);
    expect(read('A').id).toBe(idBefore);
  });

  it('keeps the rest of the song intact', () => {
    put('A', { artist: 'Someone', set: 3, order: 7 });

    ensureSongIds();

    expect(read('A')).toMatchObject({ artist: 'Someone', lyrics: 'A', set: 3, order: 7 });
  });

  it('replaces an id that two songs share, keeping one of them', () => {
    put('A', { id: 'same-id' });
    put('B', { id: 'same-id' });

    expect(ensureSongIds()).toBe(1);
    expect(read('A').id).not.toBe(read('B').id);
    expect([read('A').id, read('B').id]).toContain('same-id');
  });

  it('ignores settings and non-song entries', () => {
    localStorage.setItem('theme-preference', 'dark');
    localStorage.setItem('set-names', JSON.stringify({ 1: 'Opener' }));
    localStorage.setItem('defaults-seeded', '1');
    localStorage.setItem('plain-text', 'hello');
    put('A');

    expect(ensureSongIds()).toBe(1);
    expect(localStorage.getItem('theme-preference')).toBe('dark');
    expect(localStorage.getItem('set-names')).toBe(JSON.stringify({ 1: 'Opener' }));
    expect(localStorage.getItem('plain-text')).toBe('hello');
  });
});

describe('ids survive reordering and moving', () => {
  beforeEach(() => localStorage.clear());

  it('persistSetOrder keeps ids', () => {
    put('A', { id: 'id-a', order: 0 });
    put('B', { id: 'id-b', order: 1 });

    persistSetOrder(1, ['B', 'A']);

    expect(read('A').id).toBe('id-a');
    expect(read('B').id).toBe('id-b');
  });

  it('moveSongToSet keeps the id', () => {
    put('A', { id: 'id-a' });

    moveSongToSet('A', 2);

    expect(read('A').id).toBe('id-a');
    expect(read('A').set).toBe(2);
  });
});
