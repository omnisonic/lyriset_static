// syncAuto.test.js — automatic syncing after edits (own file: it registers
// window listeners that last for the whole test file)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { saveSong } from './song_store.js';
import { startAutoSync } from './sync.js';

describe('automatic sync', () => {
  let syncCalls;

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    syncCalls = [];
    global.fetch = vi.fn(async (url, opts) => {
      if (url.endsWith('/api/sync')) {
        const body = JSON.parse(opts.body);
        syncCalls.push(body);
        const results = body.changes.map(c => ({ id: c.id, status: 'applied' }));
        return { ok: true, status: 200, json: async () => ({ cursor: 'c', results, songs: [] }) };
      }
      return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('syncs a few seconds after a song is saved, once, however many saves', async () => {
    localStorage.setItem('sync-token', 'tok');
    startAutoSync();
    await vi.advanceTimersByTimeAsync(0);
    syncCalls.length = 0;               // ignore the sync on startup

    saveSong('A', { lyrics: 'a', set: 1 });
    saveSong('B', { lyrics: 'b', set: 1 });
    saveSong('C', { lyrics: 'c', set: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(syncCalls.length).toBe(0);   // still waiting

    await vi.advanceTimersByTimeAsync(2000);
    expect(syncCalls.length).toBe(1);
    expect(syncCalls[0].changes.map(c => c.title).sort()).toEqual(['A', 'B', 'C']);
  });

  it('does nothing when signed out', async () => {
    localStorage.removeItem('sync-token');

    saveSong('A', { lyrics: 'a', set: 1 });
    await vi.advanceTimersByTimeAsync(5000);

    expect(syncCalls.length).toBe(0);
  });

  it('syncs when the device comes back online', async () => {
    localStorage.setItem('sync-token', 'tok');

    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);

    expect(syncCalls.length).toBe(1);
  });
});
