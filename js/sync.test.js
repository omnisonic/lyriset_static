// sync.test.js — the sync engine against an in-memory fake of the API
// (same rules as lyriset_api: last write wins, deletes keep no text).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { saveSong, deleteSong, listSongs, readSong, getTombstones } from './song_store.js';
import {
  syncNow, signIn, signOut, getStatus, isSignedIn, getAccount, collectPending, loadState,
} from './sync.js';

const DEFAULTS = {
  'Default One': { artist: 'Trad', lyrics: 'default one lyrics', set: 1 },
  'Default Two': { artist: 'Trad', lyrics: 'default two lyrics', set: 1 },
};
const USERS = { alice: 'pw-alice', bob: 'pw-bob' };

function makeServer() {
  const songsByUser = {};
  let rev = 0;
  const calls = [];
  const state = { down: false };

  const respond = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });

  const handler = async (url, opts = {}) => {
    if (state.down) throw new TypeError('Failed to fetch');
    if (url.includes('lyrics_data')) return respond(200, DEFAULTS);

    const path = new URL(url).pathname;
    const body = opts.body ? JSON.parse(opts.body) : {};
    const auth = (opts.headers || {}).Authorization || '';
    const user = auth.startsWith('Bearer tok-') ? auth.slice('Bearer tok-'.length) : null;
    calls.push({ path, body });

    if (path === '/api/login') {
      if (USERS[body.username] !== body.password) return respond(401, { error: 'invalid' });
      return respond(200, { token: `tok-${body.username}`, username: body.username });
    }
    if (path === '/api/logout') return respond(200, { ok: true });

    if (path === '/api/sync') {
      if (!user || !USERS[user]) return respond(401, { error: 'authentication required' });
      const mine = songsByUser[user] ||= new Map();
      const cursorBefore = rev;          // like the real server, our own writes echo back once
      const results = [];
      for (const c of body.changes) {
        if (!c.id || (!c.deleted && !c.title)) { results.push({ id: c.id, status: 'rejected', reason: 'invalid' }); continue; }
        const existing = mine.get(c.id);
        if (existing && c.updatedAt < existing.updatedAt) { results.push({ id: c.id, status: 'stale' }); continue; }
        rev++;
        mine.set(c.id, c.deleted
          ? { id: c.id, title: c.title || (existing && existing.title) || '', artist: '', lyrics: '', set: 1, order: null, updatedAt: c.updatedAt, deleted: true, rev }
          : { id: c.id, title: c.title, artist: c.artist, lyrics: c.lyrics, set: c.set, order: c.order, updatedAt: c.updatedAt, deleted: false, rev });
        results.push({ id: c.id, status: 'applied' });
      }
      const since = body.cursor === null ? 0 : Number(body.cursor);
      const songs = [...mine.values()].filter(s => s.rev > since).map(({ rev: _r, ...s }) => s);
      return respond(200, { cursor: String(cursorBefore), results, songs });
    }
    return respond(404, { error: 'not found' });
  };

  return { handler, songsByUser, calls, state, titles: user => [...(songsByUser[user] || new Map()).values()].filter(s => !s.deleted).map(s => s.title).sort() };
}

// Two "devices" share one jsdom localStorage by swapping its contents
const devices = {};
let currentDevice = null;
function useDevice(name) {
  if (currentDevice) devices[currentDevice] = { ...snapshot() };
  localStorage.clear();
  Object.entries(devices[name] || {}).forEach(([k, v]) => localStorage.setItem(k, v));
  currentDevice = name;
}
function snapshot() {
  const out = {};
  for (let i = 0; i < localStorage.length; i++) out[localStorage.key(i)] = localStorage.getItem(localStorage.key(i));
  return out;
}

const put = (title, extra = {}) =>
  saveSong(title, { artist: '', lyrics: `${title} lyrics`, set: 1, ...extra });
const titles = () => listSongs().map(s => s.title).sort();
const seedDefaults = () =>
  Object.entries(DEFAULTS).forEach(([t, d]) => saveSong(t, d, { touch: false }));

let server;
beforeEach(() => {
  Object.keys(devices).forEach(k => delete devices[k]);
  currentDevice = null;
  localStorage.clear();
  server = makeServer();
  global.fetch = vi.fn(server.handler);
  useDevice('A');
});

describe('first sign-in', () => {
  it('uploads the user\'s own songs but not untouched defaults', async () => {
    seedDefaults();
    // a song from before timestamps existed
    localStorage.setItem('Mine', JSON.stringify({ id: crypto.randomUUID(), artist: '', lyrics: 'mine', set: 1 }));

    const res = await signIn('alice', 'pw-alice');

    expect(res.status).toBe('signed-in');
    expect(server.titles('alice')).toEqual(['Mine']);
    expect(readSong('Mine').updatedAt).toBeGreaterThan(0);
    expect(titles()).toEqual(['Default One', 'Default Two', 'Mine']);
  });

  it('uploads a default the user has edited', async () => {
    seedDefaults();
    put('Default One', { id: readSong('Default One').id, lyrics: 'my own words' });

    await signIn('alice', 'pw-alice');

    expect(server.titles('alice')).toEqual(['Default One']);
  });

  it('does not leave anything pending afterwards', async () => {
    put('Song');
    await signIn('alice', 'pw-alice');

    expect(getStatus().pending).toBe(0);
    expect(collectPending(loadState())).toEqual([]);
  });

  it('wrong password: nothing is stored', async () => {
    put('Song');

    const res = await signIn('alice', 'nope');

    expect(res.status).toBe('error');
    expect(isSignedIn()).toBe(false);
    expect(getAccount()).toBe('');
  });
});

describe('two devices', () => {
  async function bothSignedIn() {
    await signIn('alice', 'pw-alice');
    useDevice('B');
    seedDefaults();
    await signIn('alice', 'pw-alice');
    useDevice('A');
  }

  it('a new device receives the account\'s songs', async () => {
    put('Song One');
    put('Song Two');
    await signIn('alice', 'pw-alice');

    useDevice('B');
    await signIn('alice', 'pw-alice');

    expect(titles()).toEqual(['Song One', 'Song Two']);
  });

  it('the account\'s edited default replaces the stock default on a new device', async () => {
    seedDefaults();
    saveSong('Default One', { ...readSong('Default One'), lyrics: 'edited on A' });
    await signIn('alice', 'pw-alice');

    useDevice('B');
    seedDefaults();
    await signIn('alice', 'pw-alice');

    expect(readSong('Default One').lyrics).toBe('edited on A');
    expect(titles()).toEqual(['Default One', 'Default Two']);
  });

  it('an edit on one device reaches the other', async () => {
    put('Song');
    await bothSignedIn();

    saveSong('Song', { ...readSong('Song'), lyrics: 'edited on A' });
    await syncNow();
    useDevice('B');
    await syncNow();

    expect(readSong('Song').lyrics).toBe('edited on A');
  });

  it('a rename keeps one song, not two', async () => {
    put('Old Name');
    await bothSignedIn();
    useDevice('B');
    await syncNow();
    const id = readSong('Old Name').id;

    useDevice('A');
    const song = readSong('Old Name');
    localStorage.removeItem('Old Name');
    saveSong('New Name', song);
    await syncNow();
    useDevice('B');
    await syncNow();

    expect(titles()).toEqual(['Default One', 'Default Two', 'New Name']);
    expect(readSong('New Name').id).toBe(id);
    expect(server.titles('alice')).toEqual(['New Name']);
  });

  it('a delete reaches the other device and the song does not come back', async () => {
    put('Doomed');
    put('Keeper');
    await bothSignedIn();
    useDevice('B');
    await syncNow();
    expect(titles()).toContain('Doomed');

    useDevice('A');
    deleteSong('Doomed');
    await syncNow();
    useDevice('B');
    await syncNow();
    await syncNow();

    expect(titles()).toEqual(['Default One', 'Default Two', 'Keeper']);
    expect(server.titles('alice')).toEqual(['Keeper']);
  });

  it('deleting a stock default on one device removes the untouched default on the other', async () => {
    seedDefaults();
    await bothSignedIn();

    deleteSong('Default One');
    await syncNow();
    useDevice('B');
    await syncNow();

    expect(titles()).toEqual(['Default Two']);
  });

  it('the newer of two edits wins', async () => {
    put('Song');
    await bothSignedIn();
    useDevice('B');
    await syncNow();

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    saveSong('Song', { ...readSong('Song'), lyrics: 'B edited later' });
    useDevice('A');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 5_000);
    saveSong('Song', { ...readSong('Song'), lyrics: 'A edited earlier' });
    vi.restoreAllMocks();
    await syncNow();           // A pushes the earlier edit
    useDevice('B');
    await syncNow();           // B pushes the later one and pulls
    useDevice('A');
    await syncNow();

    expect(readSong('Song').lyrics).toBe('B edited later');
    expect(server.songsByUser.alice.values().next().value.lyrics).toBe('B edited later');
  });

  it('replacing a song with a new one of the same title leaves just the new one everywhere', async () => {
    await signIn('alice', 'pw-alice');
    put('Same Title', { lyrics: 'written on A' });
    await syncNow();

    useDevice('B');
    await signIn('alice', 'pw-alice');       // pulls A's song
    deleteSong('Same Title');                 // done within the same millisecond as the pull
    put('Same Title', { lyrics: 'written on B' });
    await syncNow();
    useDevice('A');
    await syncNow();
    useDevice('B');
    await syncNow();

    for (const dev of ['A', 'B']) {
      useDevice(dev);
      expect(listSongs().map(s => s.lyrics)).toEqual(['written on B']);
    }
    expect(server.titles('alice')).toEqual(['Same Title']);
  });

  it('a delete still wins when this device\'s clock is behind the one that wrote the song', async () => {
    const realNow = Date.now();
    useDevice('A');
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 3_600_000);   // A's clock is an hour fast
    put('Song');
    await signIn('alice', 'pw-alice');

    useDevice('B');
    vi.spyOn(Date, 'now').mockReturnValue(realNow);               // B's is correct
    await signIn('alice', 'pw-alice');
    deleteSong('Song');
    await syncNow();
    useDevice('A');
    await syncNow();
    vi.restoreAllMocks();

    expect(server.titles('alice')).toEqual([]);
    expect(titles()).toEqual([]);
  });

  it('an edit still wins when this device\'s clock is behind', async () => {
    const realNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 3_600_000);
    put('Song');
    await signIn('alice', 'pw-alice');
    useDevice('B');
    vi.spyOn(Date, 'now').mockReturnValue(realNow);
    await signIn('alice', 'pw-alice');

    saveSong('Song', { ...readSong('Song'), lyrics: 'B edited with a slow clock' });
    await syncNow();
    useDevice('A');
    await syncNow();
    vi.restoreAllMocks();

    expect(readSong('Song').lyrics).toBe('B edited with a slow clock');
  });

  it('independent songs that collide on title end up as a conflicted copy, losing nothing', async () => {
    useDevice('A');
    put('Clash', { lyrics: 'from A' });
    useDevice('B');
    put('Clash', { lyrics: 'from B' });

    useDevice('A');
    await signIn('alice', 'pw-alice');
    useDevice('B');
    await signIn('alice', 'pw-alice');
    useDevice('A');
    await syncNow();

    for (const dev of ['A', 'B']) {
      useDevice(dev);
      await syncNow();
      const found = listSongs().map(s => `${s.title}|${s.lyrics}`).sort();
      expect(found.length).toBe(2);
      expect(found.some(f => f.endsWith('|from A'))).toBe(true);
      expect(found.some(f => f.endsWith('|from B'))).toBe(true);
      expect(found.some(f => f.startsWith('Clash (conflicted copy)'))).toBe(true);
    }
  });

  it('identical songs made independently are linked, not duplicated', async () => {
    put('Twin', { lyrics: 'same words' });
    await signIn('alice', 'pw-alice');
    useDevice('B');
    put('Twin', { lyrics: 'same words' });

    await signIn('alice', 'pw-alice');
    await syncNow();

    expect(titles()).toEqual(['Twin']);
  });

  it('a song edited after another device deleted it is kept', async () => {
    put('Song');
    await bothSignedIn();
    useDevice('B');
    await syncNow();

    useDevice('A');
    deleteSong('Song');
    await syncNow();
    useDevice('B');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    saveSong('Song', { ...readSong('Song'), lyrics: 'edited after delete' });
    vi.restoreAllMocks();
    await syncNow();
    useDevice('A');
    await syncNow();

    expect(readSong('Song').lyrics).toBe('edited after delete');
  });

  it('syncing again with nothing changed sends nothing and changes nothing', async () => {
    put('Song');
    await signIn('alice', 'pw-alice');
    const before = JSON.stringify(snapshot());

    await syncNow();

    const last = server.calls[server.calls.length - 1];
    expect(last.body.changes).toEqual([]);
    expect(JSON.parse(JSON.stringify(snapshot())).Song).toBe(JSON.parse(before).Song);
  });

  it('sends large libraries in batches of 200', async () => {
    for (let i = 0; i < 450; i++) put(`Song ${String(i).padStart(3, '0')}`);

    await signIn('alice', 'pw-alice');

    const syncCalls = server.calls.filter(c => c.path === '/api/sync');
    expect(syncCalls.map(c => c.body.changes.length)).toEqual([200, 200, 50]);
    expect(server.titles('alice').length).toBe(450);
  });
});

describe('accounts', () => {
  it('refuses to mix another account\'s songs, changing nothing', async () => {
    put('Alice song');
    await signIn('alice', 'pw-alice');
    await signOut();

    const res = await signIn('bob', 'pw-bob');

    expect(res).toMatchObject({ status: 'account-mismatch', previous: 'alice', account: 'bob' });
    expect(isSignedIn()).toBe(false);
    expect(getAccount()).toBe('alice');
    expect(titles()).toEqual(['Alice song']);
    expect(server.titles('bob')).toEqual([]);
  });

  it('replaces local songs with the new account\'s when the user agrees', async () => {
    put('Alice song');
    await signIn('alice', 'pw-alice');
    await signOut();
    useDevice('B');
    put('Bob song');
    await signIn('bob', 'pw-bob');
    useDevice('A');

    const res = await signIn('bob', 'pw-bob', { replaceLocal: true });

    expect(res.status).toBe('signed-in');
    expect(titles()).toEqual(['Bob song']);
    expect(getAccount()).toBe('bob');
    expect(server.titles('alice')).toEqual(['Alice song']);   // alice's cloud copy untouched
  });

  it('signing back in as the same account keeps everything', async () => {
    put('Song');
    await signIn('alice', 'pw-alice');
    await signOut();

    const res = await signIn('alice', 'pw-alice');

    expect(res.status).toBe('signed-in');
    expect(titles()).toEqual(['Song']);
  });

  it('signing out keeps the songs and removes the token', async () => {
    put('Song');
    await signIn('alice', 'pw-alice');

    await signOut();

    expect(isSignedIn()).toBe(false);
    expect(titles()).toEqual(['Song']);
    expect(localStorage.getItem('sync-token')).toBeNull();
  });

  it('the sign-in token is never part of the song list or tombstones', async () => {
    put('Song');
    await signIn('alice', 'pw-alice');

    expect(localStorage.getItem('sync-token')).toBe('tok-alice');
    expect(titles()).toEqual(['Song']);
    expect(Object.keys(getTombstones())).toEqual([]);
  });
});

describe('failures', () => {
  it('offline: keeps everything and pushes later', async () => {
    await signIn('alice', 'pw-alice');
    put('Written offline');
    server.state.down = true;

    const res = await syncNow();

    expect(res.status).toBe('offline');
    expect(titles()).toEqual(['Written offline']);
    expect(getStatus().pending).toBe(1);

    server.state.down = false;
    await syncNow();
    expect(server.titles('alice')).toEqual(['Written offline']);
    expect(getStatus().pending).toBe(0);
  });

  it('an expired login signs out but keeps the songs and pending edits', async () => {
    await signIn('alice', 'pw-alice');
    put('Song');
    localStorage.setItem('sync-token', 'tok-expired');

    const res = await syncNow();

    expect(res).toMatchObject({ status: 'signed-out', reason: 'expired' });
    expect(isSignedIn()).toBe(false);
    expect(titles()).toEqual(['Song']);
    expect(getAccount()).toBe('alice');
  });

  it('a server error leaves local data alone', async () => {
    await signIn('alice', 'pw-alice');
    put('Song');
    global.fetch = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }));

    const res = await syncNow();

    expect(res.status).toBe('error');
    expect(titles()).toEqual(['Song']);
  });

  it('counts songs the server rejects, without retrying them forever', async () => {
    await signIn('alice', 'pw-alice');
    put('Bad');
    global.fetch = vi.fn(async (url, opts) => {
      if (url.endsWith('/api/sync')) {
        const body = JSON.parse(opts.body);
        return { ok: true, status: 200, json: async () => ({
          cursor: '0', songs: [],
          results: body.changes.map(c => ({ id: c.id, status: 'rejected', reason: 'invalid' })),
        }) };
      }
      return server.handler(url, opts);
    });

    await syncNow();

    expect(getStatus().rejected).toBe(1);
    expect(getStatus().pending).toBe(0);
  });

  it('stops after one request if the server never acknowledges the songs', async () => {
    await signIn('alice', 'pw-alice');
    put('Song');
    server.calls.length = 0;
    global.fetch = vi.fn(async (url, opts) => {
      if (url.endsWith('/api/sync')) {
        server.calls.push({ path: '/api/sync' });
        return { ok: true, status: 200, json: async () => ({ cursor: '0', results: [], songs: [] }) };
      }
      return server.handler(url, opts);
    });

    await syncNow();

    expect(server.calls.length).toBe(1);
    expect(titles()).toEqual(['Song']);
  });

  it('does nothing when signed out', async () => {
    put('Song');
    expect(await syncNow()).toEqual({ status: 'signed-out' });
    expect(server.calls).toEqual([]);
  });

  it('waits while a song is being edited', async () => {
    await signIn('alice', 'pw-alice');
    window.isEditingSong = () => true;

    const res = await syncNow();

    delete window.isEditingSong;
    expect(res.status).toBe('paused');
  });
});
